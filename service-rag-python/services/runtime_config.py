"""Live-applied Platform Owner runtime configuration manager for the Python RAG service."""

from __future__ import annotations

import asyncio
import logging
import os
from typing import Any, Callable, Dict, Optional

from psycopg2 import pool as pg_pool
from psycopg2.extras import RealDictCursor

from core.config import (
    ALLOW_TRUST_REMOTE_CODE_MODELS,
    EMBEDDING_DEVICE,
    ENABLE_INGESTION_WORKER,
    INGESTION_MAX_CONCURRENT,
    MAX_CHUNKS_PER_DOCUMENT,
    MAX_LOCAL_GPU_CONCURRENT,
    MAX_OCR_PAGES,
    MAX_QUEUE_SIZE,
    QUEUE_TIMEOUT_SECONDS,
)
from core.db import get_db_connection, run_db
from core.queue_manager import QueryQueueManager, queue_manager
from schemas.contracts import RuntimeConfigPatch, RuntimeConfigState
from services.adapters.embeddings.router import EmbeddingRouter
from services.adapters.rerankers.cross_encoder import CrossEncoderReranker
from services.ingestion_worker import (
    DEFAULT_MAX_CHUNKS_CEILING,
    DEFAULT_MAX_OCR_PAGES_CEILING,
    IngestionWorker,
)

logger = logging.getLogger(__name__)

_ALLOWED_DEVICES = frozenset({"cpu", "auto", "cuda", "mps"})
_OVERRIDE_FIELDS = (
    "embedding_device",
    "allow_trust_remote_code_models",
    "hf_hub_offline",
    "transformers_offline",
    "enable_ingestion_worker",
    "ingestion_max_concurrent",
    "default_max_chunks_per_document",
    "max_chunks_per_document_ceiling",
    "default_max_ocr_pages",
    "max_ocr_pages_ceiling",
    "max_local_gpu_concurrent",
    "max_queue_size",
    "queue_timeout_seconds",
)


def _env_bool(name: str, default: bool) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    return raw.strip().lower() in ("1", "true", "yes", "on")


def _default_cuda_probe() -> bool:
    try:
        import torch

        return bool(torch.cuda.is_available())
    except Exception:
        return False


def capture_env_defaults() -> Dict[str, Any]:
    """Capture baseline process environment defaults so Reset to Env Defaults is exact."""
    raw_device = (os.getenv("EMBEDDING_DEVICE") or EMBEDDING_DEVICE or "cpu").strip().lower()
    if raw_device not in _ALLOWED_DEVICES:
        raw_device = "cpu"
    return {
        "embedding_device": raw_device,
        "allow_trust_remote_code_models": _env_bool(
            "ALLOW_TRUST_REMOTE_CODE_MODELS", ALLOW_TRUST_REMOTE_CODE_MODELS
        ),
        "hf_hub_offline": _env_bool("HF_HUB_OFFLINE", False),
        "transformers_offline": _env_bool("TRANSFORMERS_OFFLINE", False),
        "enable_ingestion_worker": _env_bool("ENABLE_INGESTION_WORKER", ENABLE_INGESTION_WORKER),
        "ingestion_max_concurrent": max(
            1, min(8, int(os.getenv("INGESTION_MAX_CONCURRENT", str(INGESTION_MAX_CONCURRENT))))
        ),
        "default_max_chunks_per_document": max(
            1, int(os.getenv("MAX_CHUNKS_PER_DOCUMENT", str(MAX_CHUNKS_PER_DOCUMENT)))
        ),
        "max_chunks_per_document_ceiling": DEFAULT_MAX_CHUNKS_CEILING,
        "default_max_ocr_pages": max(0, int(os.getenv("MAX_OCR_PAGES", str(MAX_OCR_PAGES)))),
        "max_ocr_pages_ceiling": DEFAULT_MAX_OCR_PAGES_CEILING,
        "max_local_gpu_concurrent": max(
            1,
            int(
                os.getenv(
                    "MAX_LOCAL_GPU_CONCURRENT",
                    os.getenv("MAX_CONCURRENT_QUERIES", str(MAX_LOCAL_GPU_CONCURRENT)),
                )
            ),
        ),
        "max_queue_size": max(1, int(os.getenv("MAX_QUEUE_SIZE", str(MAX_QUEUE_SIZE)))),
        "queue_timeout_seconds": max(
            10, int(float(os.getenv("QUEUE_TIMEOUT_SECONDS", str(QUEUE_TIMEOUT_SECONDS))))
        ),
    }


class RuntimeConfigManager:
    """Manages persisted runtime overrides and hot-applies changes without restarting."""

    def __init__(
        self,
        *,
        connection_pool: Optional[pg_pool.ThreadedConnectionPool] = None,
        queue_mgr: Optional[QueryQueueManager] = None,
        cuda_available_fn: Optional[Callable[[], bool]] = None,
        env_defaults: Optional[Dict[str, Any]] = None,
    ) -> None:
        self._pool = connection_pool
        self._queue_mgr = queue_mgr or queue_manager
        self._cuda_available_fn = cuda_available_fn or _default_cuda_probe
        self._env_defaults: Dict[str, Any] = dict(env_defaults or capture_env_defaults())
        self._overrides: Dict[str, Any] = {}
        self._apply_lock = asyncio.Lock()

    @property
    def env_defaults(self) -> Dict[str, Any]:
        return dict(self._env_defaults)

    def _effective_values(self) -> Dict[str, Any]:
        merged = dict(self._env_defaults)
        for key, value in self._overrides.items():
            if value is not None:
                merged[key] = value
        # Clamp defaults to ceilings cleanly.
        chunks_ceil = int(merged["max_chunks_per_document_ceiling"])
        merged["default_max_chunks_per_document"] = max(
            1, min(chunks_ceil, int(merged["default_max_chunks_per_document"]))
        )
        ocr_ceil = int(merged["max_ocr_pages_ceiling"])
        merged["default_max_ocr_pages"] = max(
            0, min(ocr_ceil, int(merged["default_max_ocr_pages"]))
        )
        return merged

    def _resolve_device(self, configured_device: str, cuda_available: bool) -> str:
        if configured_device == "auto":
            return "cuda" if cuda_available else "cpu"
        return configured_device

    def load_overrides_from_db_sync(self) -> Dict[str, Any]:
        """Load persisted singleton row from ``public.platform_runtime_settings``."""
        try:
            with get_db_connection(self._pool) as conn:
                with conn.cursor(cursor_factory=RealDictCursor) as cur:
                    cur.execute(
                        """
                        SELECT embedding_device,
                               allow_trust_remote_code_models,
                               hf_hub_offline,
                               transformers_offline,
                               enable_ingestion_worker,
                               ingestion_max_concurrent,
                               default_max_chunks_per_document,
                               max_chunks_per_document_ceiling,
                               default_max_ocr_pages,
                               max_ocr_pages_ceiling,
                               max_local_gpu_concurrent,
                               max_queue_size,
                               queue_timeout_seconds
                        FROM public.platform_runtime_settings
                        WHERE id = 'default'
                        LIMIT 1
                        """
                    )
                    row = cur.fetchone()
                conn.commit()
            if not row:
                return {}
            return {k: row[k] for k in _OVERRIDE_FIELDS if k in row and row[k] is not None}
        except Exception as exc:
            logger.warning("Could not load platform_runtime_settings from DB: %s", exc)
            return {}

    def build_state(self, app: Any = None) -> RuntimeConfigState:
        """Assemble the typed ``RuntimeConfigState`` snapshot."""
        eff = self._effective_values()
        cuda_ok = bool(self._cuda_available_fn())
        resolved_device = self._resolve_device(str(eff["embedding_device"]), cuda_ok)
        state_obj = getattr(app, "state", None) if app else None
        worker = getattr(state_obj, "ingestion_worker", None)
        compute_mgr = getattr(state_obj, "embedding_compute_manager", None)
        compute_status = compute_mgr.get_status_snapshot() if compute_mgr is not None else None

        return RuntimeConfigState(
            embedding_device=eff["embedding_device"],
            resolved_embedding_device=resolved_device,
            cuda_available=cuda_ok,
            allow_trust_remote_code_models=bool(eff["allow_trust_remote_code_models"]),
            hf_hub_offline=bool(eff["hf_hub_offline"]),
            transformers_offline=bool(eff["transformers_offline"]),
            enable_ingestion_worker=bool(eff["enable_ingestion_worker"]),
            ingestion_worker_running=bool(worker and worker.is_running),
            active_ingestion_jobs=int(worker.active_job_count) if worker else 0,
            ingestion_max_concurrent=int(eff["ingestion_max_concurrent"]),
            default_max_chunks_per_document=int(eff["default_max_chunks_per_document"]),
            max_chunks_per_document_ceiling=int(eff["max_chunks_per_document_ceiling"]),
            default_max_ocr_pages=int(eff["default_max_ocr_pages"]),
            max_ocr_pages_ceiling=int(eff["max_ocr_pages_ceiling"]),
            max_local_gpu_concurrent=int(eff["max_local_gpu_concurrent"]),
            max_queue_size=int(eff["max_queue_size"]),
            queue_timeout_seconds=int(eff["queue_timeout_seconds"]),
            embedding_compute_mode=compute_status.mode if compute_status else "local_only",
            default_embedding_compute_target_id=(
                compute_status.default_target_id if compute_status else None
            ),
            embedding_compute_fallback_policy=(
                compute_status.fallback_policy if compute_status else "fail_closed"
            ),
            embedding_compute_active_targets=(
                compute_status.enabled_targets_count if compute_status else 0
            ),
            embedding_compute_routes_count=(
                compute_status.routes_count if compute_status else 0
            ),
            env_defaults=dict(self._env_defaults),
            applied_overrides=dict(self._overrides),
        )

    async def apply_patch(
        self,
        patch: RuntimeConfigPatch,
        *,
        app: Any = None,
        validate_cuda: bool = True,
    ) -> RuntimeConfigState:
        """Validate and hot-apply a ``RuntimeConfigPatch`` to live process singletons."""
        async with self._apply_lock:
            candidate_overrides = {} if patch.reset_to_env_defaults else dict(self._overrides)
            if not patch.reset_to_env_defaults:
                for field_name in _OVERRIDE_FIELDS:
                    val = getattr(patch, field_name)
                    if val is not None:
                        candidate_overrides[field_name] = val

            # Preview effective config before mutating anything.
            preview = dict(self._env_defaults)
            preview.update({k: v for k, v in candidate_overrides.items() if v is not None})

            cuda_ok = bool(self._cuda_available_fn())
            if validate_cuda and preview["embedding_device"] == "cuda" and not cuda_ok:
                raise ValueError(
                    "Cannot switch EMBEDDING_DEVICE to 'cuda': no CUDA GPU is available on this host."
                )

            if (
                int(preview["default_max_chunks_per_document"])
                > int(preview["max_chunks_per_document_ceiling"])
            ):
                raise ValueError(
                    "default_max_chunks_per_document cannot exceed max_chunks_per_document_ceiling."
                )
            if int(preview["default_max_ocr_pages"]) > int(preview["max_ocr_pages_ceiling"]):
                raise ValueError(
                    "default_max_ocr_pages cannot exceed max_ocr_pages_ceiling."
                )

            previous_eff = self._effective_values()
            self._overrides = candidate_overrides
            eff = self._effective_values()

            resolved_device = self._resolve_device(str(eff["embedding_device"]), cuda_ok)
            prev_resolved = self._resolve_device(str(previous_eff["embedding_device"]), cuda_ok)

            # Sync process env vars read by adapters and utilities.
            os.environ["EMBEDDING_DEVICE"] = str(eff["embedding_device"])
            os.environ["ALLOW_TRUST_REMOTE_CODE_MODELS"] = (
                "true" if eff["allow_trust_remote_code_models"] else "false"
            )
            os.environ["HF_HUB_OFFLINE"] = "1" if eff["hf_hub_offline"] else "0"
            os.environ["TRANSFORMERS_OFFLINE"] = "1" if eff["transformers_offline"] else "0"
            os.environ["ENABLE_INGESTION_WORKER"] = (
                "true" if eff["enable_ingestion_worker"] else "false"
            )
            os.environ["INGESTION_MAX_CONCURRENT"] = str(int(eff["ingestion_max_concurrent"]))
            os.environ["MAX_CHUNKS_PER_DOCUMENT"] = str(
                int(eff["default_max_chunks_per_document"])
            )
            os.environ["MAX_OCR_PAGES"] = str(int(eff["default_max_ocr_pages"]))
            os.environ["MAX_LOCAL_GPU_CONCURRENT"] = str(int(eff["max_local_gpu_concurrent"]))
            os.environ["MAX_CONCURRENT_QUERIES"] = str(int(eff["max_local_gpu_concurrent"]))
            os.environ["MAX_QUEUE_SIZE"] = str(int(eff["max_queue_size"]))
            os.environ["QUEUE_TIMEOUT_SECONDS"] = str(int(eff["queue_timeout_seconds"]))

            # 1. Hot-apply local embedder and cross-encoder device/cache/remote-code rules.
            state_obj = getattr(app, "state", None) if app is not None else None
            embedder = getattr(state_obj, "embedder", None)
            if isinstance(embedder, EmbeddingRouter):
                clear_embedder = (
                    resolved_device != prev_resolved
                    or bool(eff["allow_trust_remote_code_models"])
                    != bool(previous_eff["allow_trust_remote_code_models"])
                )
                await embedder.update_runtime_settings(
                    device=resolved_device,
                    allow_remote_code=bool(eff["allow_trust_remote_code_models"]),
                    clear_local_cache=clear_embedder,
                )

            reranker_reg = getattr(state_obj, "reranker_registry", None)
            if reranker_reg is not None and resolved_device != prev_resolved:
                try:
                    ce = reranker_reg.get("cross-encoder")
                    if isinstance(ce, CrossEncoderReranker):
                        await ce.update_runtime_settings(device=resolved_device, clear_cache=True)
                except Exception:
                    pass

            # 2. Hot-apply shared local GPU queue limits and promote waiters immediately.
            await self._queue_mgr.update_limits(
                max_concurrent=int(eff["max_local_gpu_concurrent"]),
                max_queue_size=int(eff["max_queue_size"]),
                queue_timeout=float(eff["queue_timeout_seconds"]),
            )

            # 3. Hot-apply ingestion worker enable/disable and limits.
            if state_obj is not None:
                await self._reconcile_ingestion_worker(state_obj, eff)

            logger.info(
                "Applied runtime config (device=%s->%s, offline=%s/%s, worker=%s[%d], gpu_queue=%d/%d/%ds)",
                eff["embedding_device"],
                resolved_device,
                eff["hf_hub_offline"],
                eff["transformers_offline"],
                eff["enable_ingestion_worker"],
                eff["ingestion_max_concurrent"],
                eff["max_local_gpu_concurrent"],
                eff["max_queue_size"],
                eff["queue_timeout_seconds"],
            )
            return self.build_state(app=app)

    async def _reconcile_ingestion_worker(self, state_obj: Any, eff: Dict[str, Any]) -> None:
        worker: Optional[IngestionWorker] = getattr(state_obj, "ingestion_worker", None)
        should_run = bool(eff["enable_ingestion_worker"])

        if should_run:
            if worker is None:
                worker = IngestionWorker(
                    vector_store=getattr(state_obj, "vector_store", None),
                    embedder=getattr(state_obj, "embedder", None),
                    embedding_registry=getattr(state_obj, "embedding_catalog", None),
                    reranker_registry=getattr(state_obj, "reranker_registry", None),
                    llm_factory=getattr(state_obj, "llm_factory", None),
                    max_concurrent=int(eff["ingestion_max_concurrent"]),
                    max_chunks_per_document=int(eff["default_max_chunks_per_document"]),
                    max_ocr_pages=int(eff["default_max_ocr_pages"]),
                    max_chunks_ceiling=int(eff["max_chunks_per_document_ceiling"]),
                    max_ocr_pages_ceiling=int(eff["max_ocr_pages_ceiling"]),
                )
                state_obj.ingestion_worker = worker
            else:
                worker.update_runtime_limits(
                    max_concurrent=int(eff["ingestion_max_concurrent"]),
                    default_max_chunks=int(eff["default_max_chunks_per_document"]),
                    max_chunks_ceiling=int(eff["max_chunks_per_document_ceiling"]),
                    default_max_ocr_pages=int(eff["default_max_ocr_pages"]),
                    max_ocr_pages_ceiling=int(eff["max_ocr_pages_ceiling"]),
                )
            if not worker.is_running:
                await worker.start()
        else:
            if worker is not None:
                if worker.is_running:
                    await worker.stop()
                worker.update_runtime_limits(
                    max_concurrent=int(eff["ingestion_max_concurrent"]),
                    default_max_chunks=int(eff["default_max_chunks_per_document"]),
                    max_chunks_ceiling=int(eff["max_chunks_per_document_ceiling"]),
                    default_max_ocr_pages=int(eff["default_max_ocr_pages"]),
                    max_ocr_pages_ceiling=int(eff["max_ocr_pages_ceiling"]),
                )

    async def load_and_apply_startup(self, app: Any) -> RuntimeConfigState:
        """Load persisted DB overrides during FastAPI lifespan startup and apply them."""
        compute_mgr = getattr(getattr(app, "state", None), "embedding_compute_manager", None)
        if compute_mgr is not None:
            await compute_mgr.reload()

        db_overrides = await run_db(self.load_overrides_from_db_sync)
        # If DB specifies cuda on a CPU host, gracefully fall back to auto instead of crashing boot.
        if db_overrides.get("embedding_device") == "cuda" and not self._cuda_available_fn():
            logger.warning(
                "Persisted EMBEDDING_DEVICE='cuda' is unavailable on this host; falling back to 'cpu'."
            )
            db_overrides["embedding_device"] = "cpu"
        patch = RuntimeConfigPatch(**db_overrides)
        return await self.apply_patch(patch, app=app, validate_cuda=False)
