"""Durable bounded asyncio ingestion worker backed by PostgreSQL ``ingestion_jobs``.

Hexagonal & DIP-compliant:
- Depends only on abstract ports (``BaseVectorStore``, ``BaseEmbedder``,
  ``ParserRegistry``, ``ChunkerRegistry``) injected at construction.
- Claims jobs atomically with ``FOR UPDATE SKIP LOCKED``, maintains a 5-minute
  lease heartbeat every 60s, recovers expired leases after crashes, and retries
  transient failures up to ``max_attempts`` (default 3).
- Runs in-process inside FastAPI's ``lifespan`` when ``ENABLE_INGESTION_WORKER=true``
  in single-node v1, OR as a standalone container via ``python -m services.ingestion_worker``.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
import inspect
import itertools
import json
import logging
import os
import random
import signal
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Awaitable, Callable, Dict, List, Optional, Sequence
from urllib.parse import quote

import httpx
from psycopg2 import pool as pg_pool
from psycopg2.extras import RealDictCursor, execute_values

from core.config import (
    EMBED_CLOUD_MAX_CONCURRENT,
    INGESTION_MAX_CONCURRENT,
    INGESTION_UPSERT_WINDOW_SIZE,
    MAX_CHUNKS_PER_DOCUMENT,
    MAX_OCR_PAGES,
    SUPABASE_SERVICE_ROLE_KEY,
    SUPABASE_URL,
)
from core.db import close_db_pool, get_db_connection, run_db
from core.queue_manager import queue_manager
from core.runtime_executors import LocalCpuInferenceGate, local_cpu_inference_gate, run_cpu
from schemas.contracts import (
    DocumentChunk,
    DocumentQualityMetrics,
    EmbeddingModelSpec,
    ExtractedSegment,
    KbChunkingConfig,
    KbProcessingConfig,
    NormalizedDocument,
)
from services.adapters.chunkers import (
    ContextualChunkEnricher,
    attach_content_hashes,
    build_default_chunker_registry,
)
from services.adapters.embeddings.registry import (
    EmbeddingCatalogRegistry,
    build_custom_embedding_spec,
    default_embedding_catalog_registry,
)
from services.adapters.embeddings.router import PROVIDER_MAX_BATCH, EmbeddingRouter
from services.adapters.llm_providers.factory import (
    LLMProviderFactory,
    default_llm_provider_factory,
)
from services.adapters.parsers import build_default_parser_registry
from services.adapters.pgvector_store import PgVectorStore
from services.adapters.preprocessors import (
    DocumentPreprocessingPipeline,
    build_default_preprocessing_pipeline,
)
from services.adapters.rerankers import default_reranker_registry
from services.config_resolver import (
    resolve_effective_kb_row,
    resolve_profile_ingestion_config,
)
from services.crypto import decrypt_secret
from services.evaluation.runner import EvalRunExecutor
from services.memory import is_valid_uuid
from services.ports.chunker import ChunkingContext, ChunkerRegistry
from services.ports.embedder import BaseEmbedder
from services.ports.llm import BaseLLMProvider, LLMConnectionConfig
from services.ports.parser import (
    DocumentParsingCancelledError,
    ParserRegistry,
    UnsupportedDocumentFormatError,
)
from services.ports.reranker import RerankerRegistry
from services.ports.vector_store import BaseVectorStore
from services.segment_store import (
    BaseSegmentStore,
    SupabaseSegmentStore,
    build_segments_storage_path,
)
from services.webhook_notifier import detect_eval_regression, emit_workspace_webhook_event

logger = logging.getLogger(__name__)

StorageDownloader = Callable[[str], Awaitable[bytes]]

DEFAULT_LEASE_SECONDS = 300
DEFAULT_HEARTBEAT_INTERVAL_SECONDS = 60.0
DEFAULT_POLL_INTERVAL_SECONDS = 2.0
EXPIRED_SWEEP_INTERVAL_SECONDS = 30.0
LOCAL_EMBED_BATCH_SIZE = 16
EMBED_BATCH_SIZE = 32
_STORAGE_TRANSIENT_STATUSES = frozenset({429, 502, 503, 504})
_DOC_META_COLUMNS = """
    id, workspace_id, kb_id, profile_id, filename, mime_type, file_size_bytes,
    storage_path, content_sha256, status, progress, chunk_count,
    token_count, segments_storage_path, detected_language, quality_metrics,
    metadata, created_at, updated_at
"""


def get_ingestion_job_sync(
    job_id: str,
    connection_pool: Optional[pg_pool.ThreadedConnectionPool] = None,
) -> Optional[Dict[str, Any]]:
    """Fetch a single ingestion_jobs row without instantiating a full IngestionWorker."""
    sql = """
        SELECT id, workspace_id, kb_id, document_id, job_type, payload,
               status, attempts, max_attempts, locked_until, last_error,
               created_at, updated_at
        FROM public.ingestion_jobs
        WHERE id = %s::uuid
        LIMIT 1
    """
    with get_db_connection(connection_pool) as conn:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(sql, (job_id,))
            row = cur.fetchone()
        conn.commit()
    return dict(row) if row else None
_INTERNAL_DOC_META_KEYS = frozenset(
    {
        "warnings",
        "segment_count",
        "segments_preview",
        "embedding_model_id",
        "embedding_dim",
        "index_version",
        "chunking_strategy",
        "ocr_engine",
        "ocr_confidence",
        "ocr_page_count",
        "ocr_source",
        "doc_title",
        "keywords",
        "sections",
        "detected_language",
        "fts_language",
        "quality_metrics",
        "segments_storage_path",
    }
)
_IMAGE_EXTENSIONS = frozenset({".png", ".jpg", ".jpeg"})
_REPARSE_MODES = frozenset({"none", "ocr_only", "all"})
DEFAULT_MAX_CHUNKS_CEILING = 100_000
DEFAULT_MAX_OCR_PAGES_CEILING = 500


def _extract_ocr_summary(normalized: NormalizedDocument) -> Dict[str, Any]:
    """Summarize segment-level OCR metadata for persistence on ``kb_documents.metadata``."""
    ocr_segments = [
        seg for seg in normalized.segments if seg.metadata.get("ocr_extracted") is True
    ]
    if not ocr_segments:
        return {}

    engines = [
        str(seg.metadata["ocr_engine"]).strip()
        for seg in ocr_segments
        if seg.metadata.get("ocr_engine")
    ]
    confidences = [
        float(seg.metadata["ocr_confidence"])
        for seg in ocr_segments
        if isinstance(seg.metadata.get("ocr_confidence"), (int, float))
    ]
    summary: Dict[str, Any] = {"ocr_page_count": len(ocr_segments)}
    if engines:
        summary["ocr_engine"] = engines[0]
    if confidences:
        summary["ocr_confidence"] = round(sum(confidences) / len(confidences), 4)
    return summary


def _should_reparse_document(
    doc_row: Dict[str, Any],
    reparse_mode: str,
    *,
    has_ocr_chunks: bool = False,
) -> bool:
    """Decide whether ``_handle_reindex_kb`` must re-download and re-parse a document."""
    mode = (reparse_mode or "none").strip().lower()
    if mode == "all":
        return True
    if mode != "ocr_only":
        return False

    ext = Path(str(doc_row.get("filename") or "")).suffix.lower()
    if ext in _IMAGE_EXTENSIONS:
        return True
    if ext != ".pdf":
        return False

    meta = doc_row.get("metadata") or {}
    existing_engine = str(meta.get("ocr_engine") or "").strip().lower()
    ocr_page_count = int(meta.get("ocr_page_count") or 0)
    if has_ocr_chunks or ocr_page_count > 0:
        return True
    if not existing_engine or existing_engine == "tesseract":
        return True
    return False


def _resolve_processing_config(kb_row: Dict[str, Any]) -> KbProcessingConfig:
    raw = kb_row.get("processing_config")
    if isinstance(raw, KbProcessingConfig):
        return raw
    if not isinstance(raw, dict):
        return KbProcessingConfig()
    try:
        return KbProcessingConfig.model_validate(raw)
    except Exception as exc:
        logger.warning("Invalid kb.processing_config fallback to defaults: %s", exc)
        return KbProcessingConfig()


def _resolve_chunking_config(raw: Any) -> KbChunkingConfig:
    if isinstance(raw, KbChunkingConfig):
        return raw
    if not isinstance(raw, dict):
        return KbChunkingConfig()
    try:
        return KbChunkingConfig.model_validate(raw)
    except Exception as exc:
        logger.warning("Invalid kb.chunking_config fallback to defaults: %s", exc)
        return KbChunkingConfig()


def _apply_staged_chunk_ids(
    chunks: List[DocumentChunk],
    *,
    document_id: str,
    index_version: int,
    revision_tag: str,
) -> List[DocumentChunk]:
    """Assign unique staged ``chunk_id``s while preserving parent-child links."""
    id_map: Dict[str, str] = {}
    prefix = f"{document_id}_v{index_version}_r{revision_tag}"
    for chunk in chunks:
        id_map[chunk.chunk_id] = f"{prefix}_c{chunk.chunk_index}"

    staged: List[DocumentChunk] = []
    for chunk in chunks:
        new_id = id_map[chunk.chunk_id]
        new_parent_id = (
            id_map.get(chunk.parent_chunk_id, chunk.parent_chunk_id)
            if chunk.parent_chunk_id
            else None
        )
        meta = dict(chunk.metadata)
        if new_parent_id is not None and "parent_chunk_id" in meta:
            meta["parent_chunk_id"] = new_parent_id
        staged.append(
            chunk.model_copy(
                update={
                    "chunk_id": new_id,
                    "parent_chunk_id": new_parent_id,
                    "metadata": meta,
                }
            )
        )
    return staged


def _invoke_parser(
    parser: Any,
    file_bytes: bytes,
    filename: str,
    *,
    document_id: str,
    workspace_id: str,
    kb_id: str,
    mime_type: Optional[str],
    max_ocr_pages: Optional[int] = None,
    extract_tables: Optional[bool] = None,
    tabular_mode: Optional[str] = None,
    ocr_mode: Optional[str] = None,
    skip_blank_pages: Optional[bool] = None,
    cancel_event: Optional[threading.Event] = None,
) -> NormalizedDocument:
    """Call ``parser.parse`` passing supported optional Phase 6/8 processing flags."""
    kwargs: Dict[str, Any] = {
        "document_id": document_id,
        "workspace_id": workspace_id,
        "kb_id": kb_id,
        "mime_type": mime_type,
    }
    optional_flags = {
        "max_ocr_pages": max_ocr_pages,
        "extract_tables": extract_tables,
        "tabular_mode": tabular_mode,
        "ocr_mode": ocr_mode,
        "skip_blank_pages": skip_blank_pages,
        "cancel_event": cancel_event,
    }
    try:
        sig_params = inspect.signature(parser.parse).parameters
        for key, value in optional_flags.items():
            if value is not None and key in sig_params:
                kwargs[key] = value
    except (TypeError, ValueError):
        pass
    return parser.parse(file_bytes, filename, **kwargs)


class PermanentIngestionError(RuntimeError):
    """Error that should NOT be retried (e.g. unreadable/empty file or unsupported format)."""


class IngestionCancelledError(DocumentParsingCancelledError):
    """Raised when an active ingestion or re-index job is cancelled mid-flight."""


def _raise_if_cancelled(cancel_event: Optional[threading.Event], detail: str) -> None:
    if cancel_event is not None and cancel_event.is_set():
        raise IngestionCancelledError(detail)


@dataclass
class _ActiveJobEntry:
    job_id: str
    workspace_id: str
    kb_id: str
    document_id: Optional[str]
    job_type: str
    cancel_event: threading.Event = field(default_factory=threading.Event)
    task: Optional[asyncio.Task[None]] = None


_CANCEL_TOMBSTONE_TTL_SECONDS = 15.0


def _sanitize_error_message(exc: Exception) -> str:
    msg = str(exc).strip() or exc.__class__.__name__
    # Never leak bearer keys or long stack traces into user-visible DB fields
    if len(msg) > 500:
        msg = msg[:497] + "..."
    return msg


class SupabaseStorageDownloader:
    """Downloads private documents from Supabase Storage using the Service Role key."""

    def __init__(
        self,
        *,
        supabase_url: Optional[str] = None,
        service_role_key: Optional[str] = None,
        bucket: str = "documents",
        http_client: Optional[httpx.AsyncClient] = None,
    ) -> None:
        self._base_url = (supabase_url or os.getenv("SUPABASE_URL") or SUPABASE_URL).rstrip("/")
        self._service_key = (
            service_role_key
            or os.getenv("SUPABASE_SERVICE_ROLE_KEY")
            or SUPABASE_SERVICE_ROLE_KEY
        ).strip()
        self._bucket = bucket
        self._owns_client = http_client is None
        self._http = http_client or httpx.AsyncClient(
            timeout=httpx.Timeout(connect=10.0, read=60.0, write=30.0, pool=10.0),
            limits=httpx.Limits(
                max_connections=20,
                max_keepalive_connections=10,
                keepalive_expiry=30.0,
            ),
            follow_redirects=False,
        )

    async def aclose(self) -> None:
        if self._owns_client:
            await self._http.aclose()

    async def download(self, storage_path: str) -> bytes:
        if not self._service_key:
            raise RuntimeError(
                "SUPABASE_SERVICE_ROLE_KEY is required to download from the private documents bucket."
            )
        clean_path = storage_path.lstrip("/")
        encoded_path = "/".join(quote(seg, safe="") for seg in clean_path.split("/"))
        url = f"{self._base_url}/storage/v1/object/authenticated/{self._bucket}/{encoded_path}"
        headers = {
            "Authorization": f"Bearer {self._service_key}",
            "apikey": self._service_key,
        }
        last_resp: Optional[httpx.Response] = None
        for attempt in range(3):
            try:
                resp = await self._http.get(url, headers=headers)
            except (httpx.ConnectError, httpx.RemoteProtocolError):
                if attempt < 2:
                    await asyncio.sleep(0.35 * (2**attempt) + random.uniform(0.0, 0.15))
                    continue
                raise

            last_resp = resp
            if resp.status_code == 404:
                raise PermanentIngestionError(
                    f"Document object '{storage_path}' was not found in private storage."
                )
            if resp.status_code in _STORAGE_TRANSIENT_STATUSES and attempt < 2:
                await asyncio.sleep(0.35 * (2**attempt) + random.uniform(0.0, 0.15))
                continue
            resp.raise_for_status()
            return resp.content

        assert last_resp is not None
        last_resp.raise_for_status()
        return last_resp.content


class IngestionWorker:
    """Bounded in-process or standalone asyncio worker for ``public.ingestion_jobs``."""

    def __init__(
        self,
        *,
        vector_store: Optional[BaseVectorStore] = None,
        embedder: Optional[BaseEmbedder] = None,
        parser_registry: Optional[ParserRegistry] = None,
        chunker_registry: Optional[ChunkerRegistry] = None,
        embedding_registry: Optional[EmbeddingCatalogRegistry] = None,
        storage_downloader: Optional[StorageDownloader] = None,
        segment_store: Optional[BaseSegmentStore] = None,
        preprocessing_pipeline: Optional[DocumentPreprocessingPipeline] = None,
        llm_factory: Optional[LLMProviderFactory] = None,
        reranker_registry: Optional[RerankerRegistry] = None,
        contextual_enricher: Optional[ContextualChunkEnricher] = None,
        upsert_window_size: Optional[int] = None,
        embed_cloud_max_concurrent: Optional[int] = None,
        connection_pool: Optional[pg_pool.ThreadedConnectionPool] = None,
        max_concurrent: Optional[int] = None,
        lease_seconds: int = DEFAULT_LEASE_SECONDS,
        heartbeat_interval_seconds: float = DEFAULT_HEARTBEAT_INTERVAL_SECONDS,
        poll_interval_seconds: float = DEFAULT_POLL_INTERVAL_SECONDS,
        max_chunks_per_document: Optional[int] = None,
        max_ocr_pages: Optional[int] = None,
        max_chunks_ceiling: int = DEFAULT_MAX_CHUNKS_CEILING,
        max_ocr_pages_ceiling: int = DEFAULT_MAX_OCR_PAGES_CEILING,
        cpu_gate: Optional[LocalCpuInferenceGate] = None,
    ) -> None:
        self._pool = connection_pool
        self._vector_store: BaseVectorStore = vector_store or PgVectorStore(
            connection_pool=connection_pool
        )
        self._owns_embedder = embedder is None
        self._embedder: BaseEmbedder = embedder or EmbeddingRouter()
        self._parser_registry: ParserRegistry = (
            parser_registry or build_default_parser_registry()
        )
        self._chunker_registry: ChunkerRegistry = (
            chunker_registry or build_default_chunker_registry()
        )
        self._embedding_registry: EmbeddingCatalogRegistry = (
            embedding_registry
            or (
                EmbeddingCatalogRegistry(connection_pool=connection_pool)
                if connection_pool is not None
                else default_embedding_catalog_registry
            )
        )

        self._default_downloader: Optional[SupabaseStorageDownloader] = None
        if storage_downloader is not None:
            self._storage_downloader: StorageDownloader = storage_downloader
        else:
            self._default_downloader = SupabaseStorageDownloader()
            self._storage_downloader = self._default_downloader.download

        self._owns_segment_store = segment_store is None
        self._segment_store: BaseSegmentStore = segment_store or SupabaseSegmentStore()
        self._preprocessing_pipeline: DocumentPreprocessingPipeline = (
            preprocessing_pipeline or build_default_preprocessing_pipeline()
        )
        self._llm_factory: LLMProviderFactory = (
            llm_factory or default_llm_provider_factory
        )
        self._reranker_registry: RerankerRegistry = (
            reranker_registry or default_reranker_registry
        )
        self._contextual_enricher: ContextualChunkEnricher = (
            contextual_enricher or ContextualChunkEnricher()
        )
        self._upsert_window_size = max(
            1,
            int(
                upsert_window_size
                if upsert_window_size is not None
                else INGESTION_UPSERT_WINDOW_SIZE
            ),
        )
        self._embed_cloud_max_concurrent = max(
            1,
            min(
                6,
                int(
                    embed_cloud_max_concurrent
                    if embed_cloud_max_concurrent is not None
                    else EMBED_CLOUD_MAX_CONCURRENT
                ),
            ),
        )

        self._max_concurrent = max(
            1,
            max_concurrent
            if max_concurrent is not None
            else int(os.getenv("INGESTION_MAX_CONCURRENT", str(INGESTION_MAX_CONCURRENT))),
        )
        self._lease_seconds = max(10, int(lease_seconds))
        self._heartbeat_interval = max(1.0, float(heartbeat_interval_seconds))
        self._poll_interval = max(0.1, float(poll_interval_seconds))
        self._max_chunks_per_doc = max(
            1,
            max_chunks_per_document
            if max_chunks_per_document is not None
            else int(os.getenv("MAX_CHUNKS_PER_DOCUMENT", str(MAX_CHUNKS_PER_DOCUMENT))),
        )
        self._max_ocr_pages = max(
            0,
            max_ocr_pages
            if max_ocr_pages is not None
            else int(os.getenv("MAX_OCR_PAGES", str(MAX_OCR_PAGES))),
        )
        self._max_chunks_ceiling = max(self._max_chunks_per_doc, int(max_chunks_ceiling))
        self._max_ocr_pages_ceiling = max(self._max_ocr_pages, int(max_ocr_pages_ceiling))
        self._cpu_gate = cpu_gate or local_cpu_inference_gate

        self._slot_freed_event = asyncio.Event()
        self._slot_freed_event.set()
        self._stop_event = asyncio.Event()
        self._wakeup_event = asyncio.Event()
        self._loop_task: Optional[asyncio.Task[None]] = None
        self._active_tasks: set[asyncio.Task[None]] = set()
        self._active_jobs: Dict[str, _ActiveJobEntry] = {}
        self._cancelled_tombstones: Dict[str, float] = {}
        self._started = False

    @property
    def is_running(self) -> bool:
        return self._started and self._loop_task is not None and not self._loop_task.done()

    @property
    def active_job_count(self) -> int:
        return len(self._active_tasks)

    @property
    def max_concurrent(self) -> int:
        return self._max_concurrent

    @property
    def default_max_chunks_per_document(self) -> int:
        return self._max_chunks_per_doc

    @property
    def default_max_ocr_pages(self) -> int:
        return self._max_ocr_pages

    def update_runtime_limits(
        self,
        *,
        max_concurrent: Optional[int] = None,
        default_max_chunks: Optional[int] = None,
        max_chunks_ceiling: Optional[int] = None,
        default_max_ocr_pages: Optional[int] = None,
        max_ocr_pages_ceiling: Optional[int] = None,
    ) -> None:
        """Hot-apply concurrency and default ingestion guardrails without restarting."""
        if max_concurrent is not None:
            self._max_concurrent = max(1, min(8, int(max_concurrent)))
            if len(self._active_tasks) < self._max_concurrent:
                self._slot_freed_event.set()
            self._wakeup_event.set()
        if max_chunks_ceiling is not None:
            self._max_chunks_ceiling = max(1, int(max_chunks_ceiling))
        if default_max_chunks is not None:
            self._max_chunks_per_doc = max(
                1, min(self._max_chunks_ceiling, int(default_max_chunks))
            )
        if max_ocr_pages_ceiling is not None:
            self._max_ocr_pages_ceiling = max(0, int(max_ocr_pages_ceiling))
        if default_max_ocr_pages is not None:
            self._max_ocr_pages = max(
                0, min(self._max_ocr_pages_ceiling, int(default_max_ocr_pages))
            )

    def _resolve_kb_guardrails(self, kb_row: Dict[str, Any]) -> tuple[int, int]:
        """Resolve per-KB max_chunks_per_document and max_ocr_pages clamped to platform ceilings."""
        ingestion_cfg = kb_row.get("ingestion_config")
        if not isinstance(ingestion_cfg, dict):
            ingestion_cfg = {}

        raw_chunks = ingestion_cfg.get("max_chunks_per_document")
        if raw_chunks is None:
            effective_chunks = self._max_chunks_per_doc
        else:
            effective_chunks = max(1, min(self._max_chunks_ceiling, int(raw_chunks)))

        raw_ocr = ingestion_cfg.get("max_ocr_pages")
        if raw_ocr is None:
            effective_ocr = self._max_ocr_pages
        else:
            effective_ocr = max(0, min(self._max_ocr_pages_ceiling, int(raw_ocr)))

        return effective_chunks, effective_ocr

    def nudge(self) -> None:
        """Immediately wake the polling loop (called after new job enqueue)."""
        self._wakeup_event.set()

    def _prune_tombstones(self, now: Optional[float] = None) -> None:
        current = now if now is not None else time.monotonic()
        expired = [k for k, exp in self._cancelled_tombstones.items() if exp <= current]
        for key in expired:
            self._cancelled_tombstones.pop(key, None)

    def _record_tombstones(
        self,
        *,
        workspace_id: str,
        kb_id: Optional[str],
        doc_ids: set[str],
        job_ids: set[str],
        cancel_workspace: bool,
    ) -> None:
        now = time.monotonic()
        self._prune_tombstones(now)
        expires_at = now + _CANCEL_TOMBSTONE_TTL_SECONDS
        if cancel_workspace:
            self._cancelled_tombstones[f"ws:{workspace_id}|all"] = expires_at
        if kb_id and not doc_ids and not job_ids:
            self._cancelled_tombstones[f"ws:{workspace_id}|kb:{kb_id}"] = expires_at
        for doc_id in doc_ids:
            self._cancelled_tombstones[f"ws:{workspace_id}|doc:{doc_id}"] = expires_at
        for job_id in job_ids:
            self._cancelled_tombstones[f"ws:{workspace_id}|job:{job_id}"] = expires_at

    def _is_job_tombstoned(self, job: Dict[str, Any]) -> bool:
        self._prune_tombstones()
        ws_id = str(job.get("workspace_id") or "").strip()
        if not ws_id:
            return False
        job_id = str(job.get("id") or "").strip()
        kb_id = str(job.get("kb_id") or "").strip()
        doc_id = str(
            job.get("document_id") or (job.get("payload") or {}).get("document_id") or ""
        ).strip()
        keys = [f"ws:{ws_id}|all", f"ws:{ws_id}|job:{job_id}"]
        if kb_id:
            keys.append(f"ws:{ws_id}|kb:{kb_id}")
        if doc_id:
            keys.append(f"ws:{ws_id}|doc:{doc_id}")
        return any(k in self._cancelled_tombstones for k in keys)

    def cancel_jobs(
        self,
        *,
        workspace_id: str,
        kb_id: Optional[str] = None,
        document_ids: Optional[Sequence[str]] = None,
        job_ids: Optional[Sequence[str]] = None,
        cancel_workspace: bool = False,
    ) -> List[str]:
        """Cooperatively cancel matching active ingestion/reindex tasks and free slots."""
        ws_id = str(workspace_id or "").strip()
        if not ws_id:
            return []

        target_kb = str(kb_id).strip() if kb_id else None
        doc_set = {str(d).strip() for d in (document_ids or []) if str(d).strip()}
        job_set = {str(j).strip() for j in (job_ids or []) if str(j).strip()}

        if not cancel_workspace and not target_kb and not doc_set and not job_set:
            return []

        self._record_tombstones(
            workspace_id=ws_id,
            kb_id=target_kb,
            doc_ids=doc_set,
            job_ids=job_set,
            cancel_workspace=cancel_workspace,
        )

        cancelled_ids: List[str] = []
        kb_scope_only = bool(target_kb) and not doc_set and not job_set

        for entry in list(self._active_jobs.values()):
            if entry.workspace_id != ws_id:
                continue
            matched = (
                cancel_workspace
                or entry.job_id in job_set
                or (entry.document_id is not None and entry.document_id in doc_set)
                or (kb_scope_only and entry.kb_id == target_kb)
            )
            if not matched:
                continue
            entry.cancel_event.set()
            if entry.task is not None and not entry.task.done():
                entry.task.cancel()
            cancelled_ids.append(entry.job_id)

        if cancelled_ids:
            logger.info(
                "Requested cooperative cancellation for %d active ingestion job(s) in workspace %s",
                len(cancelled_ids),
                ws_id,
            )
            self._wakeup_event.set()
        return cancelled_ids

    async def start(self) -> None:
        if self._started:
            return
        self._stop_event.clear()
        self._wakeup_event.clear()
        self._started = True
        self._loop_task = asyncio.create_task(self._poll_loop(), name="ingestion-worker-loop")
        logger.info(
            "Started bounded IngestionWorker (max_concurrent=%d, lease=%ds)",
            self._max_concurrent,
            self._lease_seconds,
        )

    async def stop(self, *, drain_timeout: float = 15.0) -> None:
        if not self._started:
            return
        self._started = False
        self._stop_event.set()
        self._wakeup_event.set()

        if self._loop_task is not None:
            try:
                await asyncio.wait_for(self._loop_task, timeout=5.0)
            except asyncio.TimeoutError:
                self._loop_task.cancel()
                try:
                    await self._loop_task
                except asyncio.CancelledError:
                    pass
            self._loop_task = None

        if self._active_tasks:
            done, pending = await asyncio.wait(
                list(self._active_tasks), timeout=drain_timeout
            )
            for task in pending:
                task.cancel()
            if pending:
                await asyncio.gather(*pending, return_exceptions=True)
            self._active_tasks.clear()

        if self._default_downloader is not None:
            await self._default_downloader.aclose()
        if self._owns_segment_store and isinstance(self._segment_store, SupabaseSegmentStore):
            await self._segment_store.aclose()
        if self._owns_embedder and isinstance(self._embedder, EmbeddingRouter):
            await self._embedder.aclose()
        logger.info("Stopped IngestionWorker cleanly.")

    async def _poll_loop(self) -> None:
        last_expired_sweep = 0.0
        while not self._stop_event.is_set():
            try:
                now = time.monotonic()
                if now - last_expired_sweep >= EXPIRED_SWEEP_INTERVAL_SECONDS:
                    await run_db(self._fail_exhausted_expired_jobs_sync)
                    last_expired_sweep = now

                # Wait until active task count is below the live max_concurrent bound.
                while len(self._active_tasks) >= self._max_concurrent and not self._stop_event.is_set():
                    self._slot_freed_event.clear()
                    try:
                        await asyncio.wait_for(
                            self._slot_freed_event.wait(), timeout=self._poll_interval
                        )
                    except asyncio.TimeoutError:
                        pass

                if self._stop_event.is_set():
                    break

                job = await run_db(self._claim_next_job_sync)
                if job is None:
                    self._wakeup_event.clear()
                    try:
                        await asyncio.wait_for(
                            self._wakeup_event.wait(), timeout=self._poll_interval
                        )
                    except asyncio.TimeoutError:
                        pass
                    continue

                if self._is_job_tombstoned(job):
                    logger.info(
                        "Skipping newly claimed job %s because a matching delete/cancel occurred.",
                        job.get("id"),
                    )
                    continue

                job_id = str(job["id"])
                doc_id_raw = job.get("document_id") or (job.get("payload") or {}).get("document_id")
                entry = _ActiveJobEntry(
                    job_id=job_id,
                    workspace_id=str(job["workspace_id"]),
                    kb_id=str(job["kb_id"]),
                    document_id=str(doc_id_raw).strip() if doc_id_raw else None,
                    job_type=str(job.get("job_type") or ""),
                )
                task = asyncio.create_task(
                    self._run_claimed_job(job, cancel_event=entry.cancel_event),
                    name=f"ingestion-job-{job_id}",
                )
                entry.task = task
                self._active_jobs[job_id] = entry
                self._active_tasks.add(task)
                task.add_done_callback(self._on_job_task_done)
            except asyncio.CancelledError:
                break
            except Exception as exc:
                logger.exception("IngestionWorker poll loop error: %s", exc)
                try:
                    await asyncio.wait_for(self._stop_event.wait(), timeout=self._poll_interval)
                except asyncio.TimeoutError:
                    pass

    def _on_job_task_done(self, task: asyncio.Task[None]) -> None:
        self._active_tasks.discard(task)
        stale_ids = [jid for jid, entry in self._active_jobs.items() if entry.task is task]
        for jid in stale_ids:
            self._active_jobs.pop(jid, None)
        if len(self._active_tasks) < self._max_concurrent:
            self._slot_freed_event.set()
            self._wakeup_event.set()
        if not task.cancelled():
            exc = task.exception()
            if exc is not None:
                logger.error("Unhandled exception in ingestion job task: %s", exc)

    async def process_one_job(self) -> Optional[Dict[str, Any]]:
        """Claim and process a single queued/expired job synchronously (ideal for tests/CLI)."""
        await run_db(self._fail_exhausted_expired_jobs_sync)
        job = await run_db(self._claim_next_job_sync)
        if job is None:
            return None
        await self._execute_job(job)
        return await run_db(self.get_job_sync, str(job["id"]))

    async def _run_claimed_job(
        self,
        job: Dict[str, Any],
        *,
        cancel_event: Optional[threading.Event] = None,
    ) -> None:
        job_id = str(job["id"])
        try:
            await self._execute_job(job, cancel_event=cancel_event)
        finally:
            self._active_jobs.pop(job_id, None)

    # PostgreSQL Queue Claiming, Heartbeat & Status Persistence

    def get_job_sync(self, job_id: str) -> Optional[Dict[str, Any]]:
        return get_ingestion_job_sync(job_id, connection_pool=self._pool)

    def _fail_exhausted_expired_jobs_sync(self) -> int:
        """Fail jobs whose lease expired after already exhausting ``max_attempts``."""
        select_sql = """
            UPDATE public.ingestion_jobs
            SET status = 'failed',
                locked_until = NULL,
                last_error = COALESCE(
                    last_error,
                    'Worker crashed or lease expired after maximum retry attempts.'
                ),
                updated_at = NOW()
            WHERE status = 'running'
              AND locked_until < NOW()
              AND attempts >= max_attempts
            RETURNING id, workspace_id, kb_id, document_id, job_type, payload, last_error
        """
        with get_db_connection(self._pool) as conn:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute(select_sql)
                expired = [dict(r) for r in cur.fetchall()]
                for job in expired:
                    err = str(job.get("last_error") or "Ingestion failed after max attempts.")
                    if job["job_type"] == "ingest_document" and job.get("document_id"):
                        cur.execute(
                            """
                            UPDATE public.kb_documents
                            SET status = 'error',
                                error_message = %s,
                                updated_at = NOW()
                            WHERE id = %s::uuid
                              AND status IN ('queued', 'extracting', 'chunking', 'embedding')
                            """,
                            (err, str(job["document_id"])),
                        )
                    elif job["job_type"] == "reindex_kb":
                        target_ver = int((job.get("payload") or {}).get("target_version") or 0)
                        if target_ver >= 1:
                            cur.execute(
                                """
                                DELETE FROM public.document_chunks
                                WHERE workspace_id = %s::uuid
                                  AND kb_id = %s::uuid
                                  AND index_version = %s::int
                                """,
                                (str(job["workspace_id"]), str(job["kb_id"]), target_ver),
                            )
                        cur.execute(
                            """
                            UPDATE public.knowledge_bases
                            SET status = 'ready',
                                reindex_progress = 100,
                                last_reindex_error = %s,
                                updated_at = NOW()
                            WHERE id = %s::uuid
                            """,
                            (err, str(job["kb_id"])),
                        )
                    elif job["job_type"] == "run_eval":
                        eval_run_id = str((job.get("payload") or {}).get("eval_run_id") or "").strip()
                        if is_valid_uuid(eval_run_id):
                            cur.execute(
                                """
                                UPDATE public.eval_runs
                                SET status = CASE WHEN status = 'cancelled' THEN 'cancelled' ELSE 'failed' END,
                                    error_message = COALESCE(error_message, %s),
                                    completed_at = COALESCE(completed_at, NOW()),
                                    updated_at = NOW()
                                WHERE id = %s::uuid
                                  AND status IN ('queued', 'running')
                                """,
                                (err, eval_run_id),
                            )
            conn.commit()
        return len(expired)

    def _claim_next_job_sync(self) -> Optional[Dict[str, Any]]:
        sql = """
            WITH candidates AS (
                (
                    SELECT id, workspace_id, created_at
                    FROM public.ingestion_jobs
                    WHERE status = 'queued'
                      AND attempts < max_attempts
                    ORDER BY created_at ASC
                    LIMIT 32
                )
                UNION ALL
                (
                    SELECT id, workspace_id, created_at
                    FROM public.ingestion_jobs
                    WHERE status = 'running'
                      AND locked_until < NOW()
                      AND attempts < max_attempts
                    ORDER BY locked_until ASC, created_at ASC
                    LIMIT 16
                )
            ),
            running_counts AS (
                SELECT workspace_id, COUNT(*) AS active_count
                FROM public.ingestion_jobs
                WHERE status = 'running'
                  AND (locked_until IS NULL OR locked_until >= NOW())
                GROUP BY workspace_id
            ),
            next_job AS (
                SELECT j.id
                FROM public.ingestion_jobs j
                JOIN candidates c ON c.id = j.id
                LEFT JOIN running_counts rc ON rc.workspace_id = j.workspace_id
                LEFT JOIN public.workspace_runtime_settings wrs ON wrs.workspace_id = j.workspace_id
                WHERE wrs.max_concurrent_ingestion_jobs IS NULL
                   OR COALESCE(rc.active_count, 0) < wrs.max_concurrent_ingestion_jobs
                ORDER BY COALESCE(rc.active_count, 0) ASC, j.created_at ASC
                FOR UPDATE OF j SKIP LOCKED
                LIMIT 1
            )
            UPDATE public.ingestion_jobs j
            SET status = 'running',
                attempts = j.attempts + 1,
                locked_until = NOW() + make_interval(secs => %s),
                updated_at = NOW()
            FROM next_job
            WHERE j.id = next_job.id
            RETURNING j.*
        """
        with get_db_connection(self._pool) as conn:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute(sql, (self._lease_seconds,))
                row = cur.fetchone()
            conn.commit()
        return dict(row) if row else None

    def _renew_lease_sync(self, job_id: str) -> bool:
        sql = """
            UPDATE public.ingestion_jobs
            SET locked_until = NOW() + make_interval(secs => %s),
                updated_at = NOW()
            WHERE id = %s::uuid
              AND status = 'running'
        """
        with get_db_connection(self._pool) as conn:
            with conn.cursor() as cur:
                cur.execute(sql, (self._lease_seconds, job_id))
                rowcount = getattr(cur, "rowcount", 1)
            conn.commit()
        return rowcount is None or rowcount > 0

    def _mark_job_cancelled_sync(self, job: Dict[str, Any]) -> Optional[int]:
        """Persist cancelled status and rollback KB/doc/eval state only if this worker transitioned the job."""
        job_id = str(job["id"])
        job_type = str(job.get("job_type") or "")
        payload = dict(job.get("payload") or {})
        target_version_raw = payload.get("target_version")
        target_version: Optional[int] = None
        if target_version_raw is not None:
            try:
                parsed = int(target_version_raw)
                if parsed >= 1:
                    target_version = parsed
            except (TypeError, ValueError):
                target_version = None

        version_to_delete: Optional[int] = None
        with get_db_connection(self._pool) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE public.ingestion_jobs
                    SET status = 'cancelled',
                        locked_until = NULL,
                        last_error = COALESCE(last_error, 'Cancelled by user.'),
                        updated_at = NOW()
                    WHERE id = %s::uuid
                      AND status IN ('queued', 'running')
                    """,
                    (job_id,),
                )
                if getattr(cur, "rowcount", 0) <= 0:
                    conn.commit()
                    return None

                if job_type == "ingest_document" and job.get("document_id"):
                    cur.execute(
                        """
                        UPDATE public.kb_documents
                        SET status = 'error',
                            error_message = COALESCE(error_message, 'Ingestion cancelled by user.'),
                            updated_at = NOW()
                        WHERE id = %s::uuid
                          AND status IN ('queued', 'extracting', 'chunking', 'embedding')
                        """,
                        (str(job["document_id"]),),
                    )
                elif job_type == "reindex_kb" and job.get("kb_id"):
                    cur.execute(
                        """
                        UPDATE public.knowledge_bases
                        SET status = 'ready',
                            reindex_progress = 100,
                            last_reindex_error = COALESCE(last_reindex_error, 'Re-index cancelled by user.'),
                            updated_at = NOW()
                        WHERE id = %s::uuid
                          AND status = 'reindexing'
                        RETURNING active_index_version
                        """,
                        (str(job["kb_id"]),),
                    )
                    kb_row = cur.fetchone() if hasattr(cur, "fetchone") else None
                    if kb_row is not None and target_version is not None:
                        if target_version > int(kb_row[0]):
                            version_to_delete = target_version
                    elif (
                        kb_row is None
                        and getattr(cur, "rowcount", 0) > 0
                        and target_version is not None
                    ):
                        version_to_delete = target_version
                elif job_type == "run_eval":
                    eval_run_id = str(payload.get("eval_run_id") or "").strip()
                    if is_valid_uuid(eval_run_id):
                        cur.execute(
                            """
                            UPDATE public.eval_runs
                            SET status = 'cancelled',
                                error_message = COALESCE(error_message, 'Cancelled by user.'),
                                completed_at = COALESCE(completed_at, NOW()),
                                updated_at = NOW()
                            WHERE id = %s::uuid
                              AND status IN ('queued', 'running')
                            """,
                            (eval_run_id,),
                        )
            conn.commit()
        return version_to_delete

    async def _finalize_cancelled_job(self, job: Dict[str, Any]) -> None:
        """Delete staged re-index chunks and record cancelled status without raising."""
        try:
            target_version = await run_db(self._mark_job_cancelled_sync, job)
            if (
                str(job.get("job_type") or "") == "reindex_kb"
                and target_version is not None
                and job.get("workspace_id")
                and job.get("kb_id")
            ):
                await self._vector_store.delete_index_version(
                    str(job["workspace_id"]),
                    str(job["kb_id"]),
                    target_version,
                )
        except Exception as exc:
            logger.warning("Failed to finalize cancelled job %s: %s", job.get("id"), exc)

    def _complete_job_sync(self, job_id: str) -> None:
        sql = """
            UPDATE public.ingestion_jobs
            SET status = 'completed',
                locked_until = NULL,
                last_error = NULL,
                updated_at = NOW()
            WHERE id = %s::uuid
              AND status = 'running'
        """
        with get_db_connection(self._pool) as conn:
            with conn.cursor() as cur:
                cur.execute(sql, (job_id,))
            conn.commit()

    def _requeue_or_fail_job_sync(
        self,
        job: Dict[str, Any],
        error_message: str,
        *,
        permanent: bool = False,
    ) -> str:
        attempts = int(job.get("attempts") or 1)
        max_attempts = int(job.get("max_attempts") or 3)
        should_fail = permanent or attempts >= max_attempts

        with get_db_connection(self._pool) as conn:
            with conn.cursor() as cur:
                if should_fail:
                    cur.execute(
                        """
                        UPDATE public.ingestion_jobs
                        SET status = 'failed',
                            locked_until = NULL,
                            last_error = %s,
                            updated_at = NOW()
                        WHERE id = %s::uuid
                        """,
                        (error_message, str(job["id"])),
                    )
                    if job["job_type"] == "ingest_document" and job.get("document_id"):
                        cur.execute(
                            """
                            UPDATE public.kb_documents
                            SET status = 'error',
                                error_message = %s,
                                updated_at = NOW()
                            WHERE id = %s::uuid
                              AND status IN ('queued', 'extracting', 'chunking', 'embedding')
                            """,
                            (error_message, str(job["document_id"])),
                        )
                    elif job["job_type"] == "reindex_kb":
                        target_ver = int((job.get("payload") or {}).get("target_version") or 0)
                        if target_ver >= 1:
                            cur.execute(
                                """
                                DELETE FROM public.document_chunks
                                WHERE workspace_id = %s::uuid
                                  AND kb_id = %s::uuid
                                  AND index_version = %s::int
                                """,
                                (str(job["workspace_id"]), str(job["kb_id"]), target_ver),
                            )
                        cur.execute(
                            """
                            UPDATE public.knowledge_bases
                            SET status = 'ready',
                                reindex_progress = 100,
                                last_reindex_error = %s,
                                updated_at = NOW()
                            WHERE id = %s::uuid
                            """,
                            (error_message, str(job["kb_id"])),
                        )
                    elif job["job_type"] == "run_eval":
                        eval_run_id = str((job.get("payload") or {}).get("eval_run_id") or "").strip()
                        if is_valid_uuid(eval_run_id):
                            cur.execute(
                                """
                                UPDATE public.eval_runs
                                SET status = CASE WHEN status = 'cancelled' THEN 'cancelled' ELSE 'failed' END,
                                    error_message = COALESCE(error_message, %s),
                                    completed_at = COALESCE(completed_at, NOW()),
                                    updated_at = NOW()
                                WHERE id = %s::uuid
                                  AND status IN ('queued', 'running')
                                """,
                                (error_message, eval_run_id),
                            )
                else:
                    cur.execute(
                        """
                        UPDATE public.ingestion_jobs
                        SET status = 'queued',
                            locked_until = NULL,
                            last_error = %s,
                            updated_at = NOW()
                        WHERE id = %s::uuid
                        """,
                        (error_message, str(job["id"])),
                    )
                    if job["job_type"] == "ingest_document" and job.get("document_id"):
                        cur.execute(
                            """
                            UPDATE public.kb_documents
                            SET status = 'queued',
                                progress = 0,
                                error_message = %s,
                                updated_at = NOW()
                            WHERE id = %s::uuid
                              AND status IN ('queued', 'extracting', 'chunking', 'embedding')
                            """,
                            (f"Retrying ({attempts}/{max_attempts}): {error_message}", str(job["document_id"])),
                        )
            conn.commit()
        return "failed" if should_fail else "queued"

    async def _heartbeat_loop(
        self,
        job_id: str,
        *,
        cancel_event: Optional[threading.Event] = None,
        job_task: Optional[asyncio.Task[None]] = None,
    ) -> None:
        while True:
            await asyncio.sleep(self._heartbeat_interval)
            try:
                renewed = await run_db(self._renew_lease_sync, job_id)
                if not renewed:
                    logger.info(
                        "Ingestion job %s row no longer active in DB; cancelling in-flight work.",
                        job_id,
                    )
                    if cancel_event is not None:
                        cancel_event.set()
                    if job_task is not None and not job_task.done():
                        job_task.cancel()
                    return
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.warning("Failed to renew lease for job %s: %s", job_id, exc)

    # Job Dispatch & Execution

    async def _execute_job(
        self,
        job: Dict[str, Any],
        *,
        cancel_event: Optional[threading.Event] = None,
    ) -> None:
        job_id = str(job["id"])
        active_cancel = cancel_event or threading.Event()
        current_task = asyncio.current_task()
        heartbeat = asyncio.create_task(
            self._heartbeat_loop(job_id, cancel_event=active_cancel, job_task=current_task)
        )
        try:
            _raise_if_cancelled(active_cancel, f"Job {job_id} cancelled before start.")
            job_type = str(job.get("job_type") or "")
            post_events: List[Dict[str, Any]] = []
            if job_type == "ingest_document":
                post_events = await self._handle_ingest_document(job, cancel_event=active_cancel) or []
            elif job_type == "reindex_kb":
                post_events = await self._handle_reindex_kb(job, cancel_event=active_cancel) or []
            elif job_type == "run_eval":
                post_events = await self._handle_run_eval(job) or []
            else:
                raise PermanentIngestionError(f"Unsupported ingestion job_type '{job_type}'.")
            _raise_if_cancelled(active_cancel, f"Job {job_id} cancelled before completion.")
            await run_db(self._complete_job_sync, job_id)
            for ev in post_events:
                await emit_workspace_webhook_event(**ev)
        except IngestionCancelledError as exc:
            logger.info("Stopped cancelled job %s: %s", job_id, exc)
            await self._finalize_cancelled_job(job)
        except asyncio.CancelledError:
            if active_cancel.is_set():
                logger.info("Cancelled in-flight job %s cleanly.", job_id)
                await self._finalize_cancelled_job(job)
                return
            raise
        except PermanentIngestionError as exc:
            if active_cancel.is_set():
                logger.info("Stopped cancelled job %s cleanly.", job_id)
                await self._finalize_cancelled_job(job)
                return
            sanitized = _sanitize_error_message(exc)
            logger.warning("Job %s permanently failed: %s", job_id, sanitized)
            final_state = await run_db(self._requeue_or_fail_job_sync, job, sanitized, permanent=True)
            if final_state == "failed" and str(job.get("job_type") or "") == "ingest_document":
                await emit_workspace_webhook_event(
                    workspace_id=str(job.get("workspace_id") or ""),
                    event_type="document.failed",
                    title="Document ingestion failed",
                    summary=f"Document ingestion failed: {sanitized}",
                    data={
                        "job_id": job_id,
                        "kb_id": str(job.get("kb_id") or ""),
                        "document_id": str(job.get("document_id") or ""),
                        "error": sanitized,
                    },
                )
        except Exception as exc:
            if active_cancel.is_set():
                logger.info("Stopped cancelled job %s after cooperative abort.", job_id)
                await self._finalize_cancelled_job(job)
                return
            sanitized = _sanitize_error_message(exc)
            logger.exception("Job %s failed on attempt %s: %s", job_id, job.get("attempts"), sanitized)
            final_state = await run_db(self._requeue_or_fail_job_sync, job, sanitized, permanent=False)
            if final_state == "failed" and str(job.get("job_type") or "") == "ingest_document":
                await emit_workspace_webhook_event(
                    workspace_id=str(job.get("workspace_id") or ""),
                    event_type="document.failed",
                    title="Document ingestion failed",
                    summary=f"Document ingestion failed after retries: {sanitized}",
                    data={
                        "job_id": job_id,
                        "kb_id": str(job.get("kb_id") or ""),
                        "document_id": str(job.get("document_id") or ""),
                        "error": sanitized,
                    },
                )
        finally:
            heartbeat.cancel()
            try:
                await heartbeat
            except asyncio.CancelledError:
                pass

    # Helper: Resolve Embedding Spec + Decrypted Connection Credentials

    def _load_embedding_context_sync(
        self,
        *,
        workspace_id: str,
        embedding_model_id: str,
        embedding_dim: int,
        embedding_connection_id: Optional[str],
    ) -> Dict[str, Any]:
        spec = self._embedding_registry.get_spec_sync(embedding_model_id)
        api_key: Optional[str] = None
        base_url: Optional[str] = None
        auth_header_name = "Authorization"
        auth_header_prefix = "Bearer "
        custom_headers: Dict[str, str] = {}

        conn_row: Optional[Dict[str, Any]] = None
        with get_db_connection(self._pool) as conn:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                if embedding_connection_id:
                    cur.execute(
                        """
                        SELECT *
                        FROM public.llm_connections
                        WHERE id = %s::uuid
                          AND workspace_id = %s::uuid
                        LIMIT 1
                        """,
                        (embedding_connection_id, workspace_id),
                    )
                    row = cur.fetchone()
                    if row:
                        conn_row = dict(row)
                elif spec.deployment_type == "cloud_api":
                    # Auto-resolve workspace's saved credential for this provider if present
                    cur.execute(
                        """
                        SELECT *
                        FROM public.llm_connections
                        WHERE workspace_id = %s::uuid
                          AND provider = %s
                          AND encrypted_api_key IS NOT NULL
                        ORDER BY (purpose = 'embedding') DESC, is_default DESC, created_at ASC
                        LIMIT 1
                        """,
                        (workspace_id, spec.provider),
                    )
                    row = cur.fetchone()
                    if row:
                        conn_row = dict(row)
            conn.commit()

        if conn_row is not None:
            if conn_row.get("encrypted_api_key"):
                api_key = decrypt_secret(str(conn_row["encrypted_api_key"]), workspace_id)
            if conn_row.get("base_url"):
                base_url = str(conn_row["base_url"])
            if conn_row.get("auth_header_name"):
                auth_header_name = str(conn_row["auth_header_name"])
            if conn_row.get("auth_header_prefix") is not None:
                auth_header_prefix = str(conn_row["auth_header_prefix"])
            if isinstance(conn_row.get("custom_headers"), dict):
                custom_headers = {
                    str(k): str(v) for k, v in conn_row["custom_headers"].items()
                }
            if spec.deployment_type == "custom_api":
                spec = build_custom_embedding_spec(
                    catalog_id=spec.id,
                    provider=str(conn_row.get("provider") or spec.provider),
                    model_name=str(conn_row.get("model_id") or spec.model_name),
                    dimensions=int(conn_row.get("embedding_dim") or embedding_dim),
                    max_tokens=spec.max_tokens,
                )

        return {
            "spec": spec,
            "target_dim": int(embedding_dim),
            "api_key": api_key,
            "base_url": base_url,
            "auth_header_name": auth_header_name,
            "auth_header_prefix": auth_header_prefix,
            "custom_headers": custom_headers,
        }

    def _update_document_progress_sync(
        self,
        document_id: str,
        *,
        status: str,
        progress: int,
        error_message: Optional[str] = None,
    ) -> None:
        sql = """
            UPDATE public.kb_documents
            SET status = %s,
                progress = %s,
                error_message = %s,
                updated_at = NOW()
            WHERE id = %s::uuid
              AND status IN ('queued', 'extracting', 'chunking', 'embedding')
        """
        with get_db_connection(self._pool) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    sql,
                    (status, max(0, min(100, int(progress))), error_message, document_id),
                )
            conn.commit()

    def _record_usage_event_sync(
        self,
        *,
        workspace_id: str,
        kb_id: str,
        provider: str,
        model_id: str,
        input_tokens: int,
        latency_ms: int,
    ) -> None:
        sql = """
            INSERT INTO public.usage_events (
                workspace_id,
                kb_id,
                event_type,
                provider,
                model_id,
                input_tokens,
                output_tokens,
                latency_ms
            )
            VALUES (%s::uuid, %s::uuid, 'ingest_embed', %s, %s, %s, 0, %s)
        """
        try:
            with get_db_connection(self._pool) as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        sql,
                        (
                            workspace_id,
                            kb_id,
                            provider,
                            model_id,
                            max(0, int(input_tokens)),
                            max(0, int(latency_ms)),
                        ),
                    )
                conn.commit()
        except Exception as exc:
            logger.warning("Failed to insert ingest_embed usage event: %s", exc)

    # Handler 1: ingest_document

    def _fetch_doc_and_kb_sync(
        self, workspace_id: str, kb_id: str, document_id: str
    ) -> tuple[Dict[str, Any], Dict[str, Any]]:
        with get_db_connection(self._pool) as conn:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute(
                    f"""
                    SELECT {_DOC_META_COLUMNS}
                    FROM public.kb_documents
                    WHERE id = %s::uuid
                      AND kb_id = %s::uuid
                      AND workspace_id = %s::uuid
                    LIMIT 1
                    """,
                    (document_id, kb_id, workspace_id),
                )
                doc_row = cur.fetchone()
                cur.execute(
                    """
                    SELECT *
                    FROM public.knowledge_bases
                    WHERE id = %s::uuid
                      AND workspace_id = %s::uuid
                    LIMIT 1
                    """,
                    (kb_id, workspace_id),
                )
                kb_row = cur.fetchone()
                cur.execute(
                    """
                    SELECT settings
                    FROM public.workspaces
                    WHERE id = %s::uuid
                    LIMIT 1
                    """,
                    (workspace_id,),
                )
                ws_row = cur.fetchone()
                profile_row = None
                if doc_row is not None and doc_row.get("profile_id"):
                    cur.execute(
                        """
                        SELECT id, slug, name, is_enabled, chunking_strategy, chunk_size,
                               chunk_overlap, chunking_config, processing_config
                        FROM public.kb_profiles
                        WHERE id = %s::uuid
                          AND kb_id = %s::uuid
                          AND workspace_id = %s::uuid
                        LIMIT 1
                        """,
                        (str(doc_row["profile_id"]), kb_id, workspace_id),
                    )
                    profile_row = cur.fetchone()
            conn.commit()

        if doc_row is None:
            raise PermanentIngestionError(f"Document '{document_id}' no longer exists.")
        if kb_row is None:
            raise PermanentIngestionError(f"Knowledge base '{kb_id}' no longer exists.")
        kb_dict = resolve_effective_kb_row(
            dict(kb_row),
            ws_row.get("settings") if isinstance(ws_row, dict) else None,
        )
        if profile_row:
            kb_dict["_resolved_profile"] = dict(profile_row)
        return dict(doc_row), kb_dict

    def _load_llm_provider_sync(
        self,
        *,
        workspace_id: str,
        connection_id: Optional[str],
    ) -> Optional[BaseLLMProvider]:
        conn_id = str(connection_id or "").strip()
        if not conn_id:
            return None
        try:
            with get_db_connection(self._pool) as conn:
                with conn.cursor(cursor_factory=RealDictCursor) as cur:
                    cur.execute(
                        """
                        SELECT *
                        FROM public.llm_connections
                        WHERE id = %s::uuid
                          AND workspace_id = %s::uuid
                          AND purpose = 'chat'
                        LIMIT 1
                        """,
                        (conn_id, workspace_id),
                    )
                    row = cur.fetchone()
                conn.commit()
        except Exception as exc:
            logger.warning("Failed to load LLM connection %s: %s", conn_id, exc)
            return None

        if row is None:
            return None

        api_key: Optional[str] = None
        if row.get("encrypted_api_key"):
            api_key = decrypt_secret(str(row["encrypted_api_key"]), workspace_id)

        custom_headers = (
            {str(k): str(v) for k, v in row["custom_headers"].items()}
            if isinstance(row.get("custom_headers"), dict)
            else {}
        )
        config = LLMConnectionConfig(
            id=str(row["id"]),
            workspace_id=workspace_id,
            provider=str(row["provider"]),
            model_id=str(row["model_id"]),
            base_url=str(row["base_url"]) if row.get("base_url") else None,
            api_key=api_key,
            auth_header_name=str(row.get("auth_header_name") or "Authorization"),
            auth_header_prefix=(
                str(row["auth_header_prefix"])
                if row.get("auth_header_prefix") is not None
                else "Bearer "
            ),
            custom_headers=custom_headers,
            request_adapter=dict(row.get("request_adapter") or {}),
            default_params=dict(row.get("default_params") or {}),
            context_window_tokens=int(row.get("context_window_tokens") or 8192),
        )
        return self._llm_factory.create(config)

    async def _resolve_chunking_llm_providers(
        self,
        *,
        workspace_id: str,
        kb_row: Dict[str, Any],
        strategy: str,
        chunking_config: KbChunkingConfig,
    ) -> tuple[Optional[BaseLLMProvider], Optional[BaseLLMProvider]]:
        default_conn_id = (
            str(kb_row["default_llm_connection_id"])
            if kb_row.get("default_llm_connection_id")
            else None
        )
        prop_conn_id = (
            (chunking_config.proposition_llm_connection_id or default_conn_id)
            if strategy == "proposition"
            else None
        )
        enrich_conn_id = (
            (chunking_config.contextual_enrichment.llm_connection_id or default_conn_id)
            if chunking_config.contextual_enrichment.enabled
            else None
        )

        cache: Dict[str, Optional[BaseLLMProvider]] = {}

        async def get_provider(cid: Optional[str]) -> Optional[BaseLLMProvider]:
            if not cid:
                return None
            if cid not in cache:
                cache[cid] = await run_db(
                    self._load_llm_provider_sync,
                    workspace_id=workspace_id,
                    connection_id=cid,
                )
            return cache[cid]

        prop_provider = await get_provider(prop_conn_id)
        enrich_provider = await get_provider(enrich_conn_id)
        return prop_provider, enrich_provider

    async def _embed_chunks_in_batches(
        self,
        chunks: List[DocumentChunk],
        embed_ctx: Dict[str, Any],
        *,
        workspace_id: Optional[str] = None,
        on_progress: Optional[Callable[[int, int], Awaitable[None]]] = None,
        cancel_event: Optional[threading.Event] = None,
    ) -> List[DocumentChunk]:
        if not chunks:
            return []
        spec: EmbeddingModelSpec = embed_ctx["spec"]
        target_dim: int = embed_ctx["target_dim"]
        total = len(chunks)
        policy = self._embedder.resolve_execution_policy(spec, workspace_id=workspace_id)

        if not policy.is_remote:
            batch_size = LOCAL_EMBED_BATCH_SIZE
            embedded: List[DocumentChunk] = []
            for start in range(0, total, batch_size):
                _raise_if_cancelled(cancel_event, "Embedding cancelled mid-batch.")
                batch = chunks[start : start + batch_size]
                vectors = await self._embedder.embed(
                    [c.embed_content or c.content for c in batch],
                    spec,
                    mode="passage",
                    workspace_id=workspace_id,
                    target_dim=target_dim,
                    api_key=embed_ctx["api_key"],
                    base_url=embed_ctx["base_url"],
                    auth_header_name=embed_ctx["auth_header_name"],
                    auth_header_prefix=embed_ctx["auth_header_prefix"],
                    custom_headers=embed_ctx["custom_headers"],
                )
                for chunk, vec in zip(batch, vectors):
                    embedded.append(chunk.model_copy(update={"embedding": vec}))
                if on_progress is not None:
                    await on_progress(len(embedded), total)
            return embedded

        if spec.deployment_type == "local":
            batch_size = max(1, policy.max_batch_size)
            max_concurrent = max(1, min(16, policy.max_concurrent_requests))
        else:
            batch_size = PROVIDER_MAX_BATCH.get(spec.provider, EMBED_BATCH_SIZE)
            max_concurrent = self._embed_cloud_max_concurrent

        batches = [chunks[start : start + batch_size] for start in range(0, total, batch_size)]
        sem = asyncio.Semaphore(max_concurrent)
        completed_count = 0

        async def run_cloud_batch(batch: List[DocumentChunk]) -> List[DocumentChunk]:
            nonlocal completed_count
            async with sem:
                _raise_if_cancelled(cancel_event, "Cloud embedding cancelled mid-batch.")
                vectors = await self._embedder.embed(
                    [c.embed_content or c.content for c in batch],
                    spec,
                    mode="passage",
                    workspace_id=workspace_id,
                    target_dim=target_dim,
                    api_key=embed_ctx["api_key"],
                    base_url=embed_ctx["base_url"],
                    auth_header_name=embed_ctx["auth_header_name"],
                    auth_header_prefix=embed_ctx["auth_header_prefix"],
                    custom_headers=embed_ctx["custom_headers"],
                )
            out = [chunk.model_copy(update={"embedding": vec}) for chunk, vec in zip(batch, vectors)]
            completed_count += len(out)
            if on_progress is not None:
                await on_progress(completed_count, total)
            return out

        nested = await asyncio.gather(*(run_cloud_batch(b) for b in batches))
        return [item for group in nested for item in group]

    async def _stream_embed_and_upsert(
        self,
        *,
        chunks: List[DocumentChunk],
        embed_ctx: Dict[str, Any],
        workspace_id: str,
        kb_id: str,
        embedding_model_id: str,
        embedding_dim: int,
        on_progress: Optional[Callable[[int, int], Awaitable[None]]] = None,
        cancel_event: Optional[threading.Event] = None,
    ) -> Dict[str, Any]:
        """I4 + I5: Stream chunks in bounded windows, reuse cached vectors, and upsert incrementally."""
        total = len(chunks)
        window_size = self._upsert_window_size
        reused_chunks = 0
        newly_embedded_chunks = 0
        parent_chunks_count = 0
        child_chunks_count = 0
        total_tokens = 0
        billable_tokens = 0
        keep_chunk_ids: List[str] = []
        embed_started = time.monotonic()
        processed_count = 0

        for start in range(0, total, window_size):
            _raise_if_cancelled(cancel_event, "Streaming embedding/upsert cancelled.")
            window = chunks[start : start + window_size]
            parent_rows: List[DocumentChunk] = []
            embeddable_rows: List[DocumentChunk] = []

            for chunk in window:
                total_tokens += chunk.token_count
                keep_chunk_ids.append(chunk.chunk_id)
                if chunk.chunk_role == "parent":
                    parent_chunks_count += 1
                    parent_rows.append(chunk.model_copy(update={"embedding": None}))
                else:
                    if chunk.chunk_role == "child":
                        child_chunks_count += 1
                    embeddable_rows.append(chunk)

            hashes = [c.content_hash for c in embeddable_rows if c.content_hash]
            cached_vectors: Dict[str, List[float]] = (
                await self._vector_store.lookup_embeddings_by_hashes(
                    workspace_id=workspace_id,
                    kb_id=kb_id,
                    embedding_model_id=embedding_model_id,
                    embedding_dim=embedding_dim,
                    content_hashes=hashes,
                )
                if hashes
                else {}
            )

            reused_rows: List[DocumentChunk] = []
            miss_rows: List[DocumentChunk] = []
            for chunk in embeddable_rows:
                cached = cached_vectors.get(chunk.content_hash or "") if chunk.content_hash else None
                if cached is not None:
                    reused_rows.append(chunk.model_copy(update={"embedding": cached}))
                    reused_chunks += 1
                else:
                    miss_rows.append(chunk)

            async def _on_batch_progress(batch_done: int, _batch_total: int) -> None:
                if on_progress is not None:
                    in_window = len(parent_rows) + len(reused_rows) + batch_done
                    await on_progress(min(total, processed_count + in_window), total)

            embedded_misses = (
                await self._embed_chunks_in_batches(
                    miss_rows,
                    embed_ctx,
                    workspace_id=workspace_id,
                    on_progress=_on_batch_progress if on_progress is not None else None,
                    cancel_event=cancel_event,
                )
                if miss_rows
                else []
            )
            newly_embedded_chunks += len(embedded_misses)
            billable_tokens += sum(c.token_count for c in embedded_misses)

            by_id: Dict[str, DocumentChunk] = {}
            for item in parent_rows:
                by_id[item.chunk_id] = item
            for item in reused_rows:
                by_id[item.chunk_id] = item
            for item in embedded_misses:
                by_id[item.chunk_id] = item

            ordered_window = [by_id[c.chunk_id] for c in window if c.chunk_id in by_id]
            _raise_if_cancelled(cancel_event, "Streaming upsert cancelled before DB write.")
            if ordered_window:
                await self._vector_store.upsert_chunks(ordered_window)

            processed_count += len(window)
            if on_progress is not None:
                await on_progress(processed_count, total)

        return {
            "total_chunks": total,
            "total_tokens": total_tokens,
            "billable_tokens": billable_tokens,
            "reused_chunks": reused_chunks,
            "newly_embedded_chunks": newly_embedded_chunks,
            "parent_chunks_count": parent_chunks_count,
            "child_chunks_count": child_chunks_count,
            "embed_latency_ms": int((time.monotonic() - embed_started) * 1000),
            "keep_chunk_ids": keep_chunk_ids,
        }

    async def _save_raw_segments_safely(
        self,
        *,
        workspace_id: str,
        kb_id: str,
        document_id: str,
        normalized: NormalizedDocument,
        fallback_path: Optional[str] = None,
    ) -> Optional[str]:
        if not normalized.segments:
            return fallback_path
        seg_path = build_segments_storage_path(workspace_id, kb_id, document_id)
        try:
            await self._segment_store.save_segments(
                seg_path,
                normalized.segments,
                warnings=normalized.warnings,
                metadata=normalized.metadata,
            )
            return seg_path
        except Exception as exc:
            logger.warning(
                "Failed to persist gzip segments for document %s: %s",
                document_id,
                exc,
            )
            return fallback_path

    @staticmethod
    def _cap_chunks_preserving_hierarchy(
        chunks: List[DocumentChunk],
        max_chunks: int,
    ) -> List[DocumentChunk]:
        if len(chunks) <= max_chunks:
            return chunks
        capped = list(chunks[:max_chunks])
        kept_child_parents = {
            c.parent_chunk_id for c in capped if c.chunk_role == "child" and c.parent_chunk_id
        }
        return [
            c
            for c in capped
            if c.chunk_role != "parent" or c.chunk_id in kept_child_parents
        ]

    async def _preprocess_and_chunk_document(
        self,
        *,
        normalized: NormalizedDocument,
        processing_config: KbProcessingConfig,
        chunker: Any,
        chunk_size: int,
        chunk_overlap: int,
        index_version: int,
        embedding_model_id: str,
        embedding_dim: int,
        effective_max_chunks: int,
        user_tags: Dict[str, Any],
        filename: str,
        chunking_config: Optional[KbChunkingConfig] = None,
        embed_ctx: Optional[Dict[str, Any]] = None,
        llm_provider: Optional[BaseLLMProvider] = None,
        enrich_llm_provider: Optional[BaseLLMProvider] = None,
        workspace_id: Optional[str] = None,
    ) -> tuple[NormalizedDocument, DocumentQualityMetrics, List[DocumentChunk], List[str]]:
        processed_doc, quality_metrics = await run_cpu(
            self._preprocessing_pipeline.process,
            normalized,
            processing_config,
        )
        alnum_chars = sum(
            1 for _ in itertools.islice((ch for ch in processed_doc.full_text if ch.isalnum()), 5)
        )
        if alnum_chars < 5:
            warn_suffix = f" ({'; '.join(processed_doc.warnings)})" if processed_doc.warnings else ""
            raise PermanentIngestionError(
                f"No readable text could be extracted from '{filename}'{warn_suffix}."
            )

        cfg = chunking_config or KbChunkingConfig()
        chunk_ctx = ChunkingContext(
            chunking_config=cfg,
            embedder=self._embedder if embed_ctx is not None else None,
            embedding_spec=embed_ctx["spec"] if embed_ctx is not None else None,
            target_dim=embed_ctx["target_dim"] if embed_ctx is not None else embedding_dim,
            embed_api_key=embed_ctx["api_key"] if embed_ctx is not None else None,
            embed_base_url=embed_ctx["base_url"] if embed_ctx is not None else None,
            embed_auth_header_name=(
                embed_ctx["auth_header_name"] if embed_ctx is not None else "Authorization"
            ),
            embed_auth_header_prefix=(
                embed_ctx["auth_header_prefix"] if embed_ctx is not None else "Bearer "
            ),
            embed_custom_headers=embed_ctx["custom_headers"] if embed_ctx is not None else None,
            llm_provider=llm_provider,
            cpu_gate=self._cpu_gate,
            workspace_id=workspace_id,
        )

        chunks = await chunker.achunk(
            processed_doc,
            chunk_size,
            chunk_overlap,
            index_version=index_version,
            embedding_model_id=embedding_model_id,
            embedding_dim=embedding_dim,
            context=chunk_ctx,
        )

        if cfg.contextual_enrichment.enabled and chunks:
            chunks = await self._contextual_enricher.enrich_chunks(
                processed_doc,
                chunks,
                config=cfg.contextual_enrichment,
                llm_provider=enrich_llm_provider,
                quality_metrics=quality_metrics,
            )

        chunks = await run_cpu(
            self._preprocessing_pipeline.filter_chunks,
            chunks,
            processing_config,
            quality_metrics,
        )
        if not chunks:
            raise PermanentIngestionError(
                f"Document '{filename}' produced zero indexable chunks."
            )

        warnings: List[str] = list(processed_doc.warnings)
        if len(chunks) > effective_max_chunks:
            original_count = len(chunks)
            chunks = self._cap_chunks_preserving_hierarchy(chunks, effective_max_chunks)
            warnings.append(
                f"Document produced {original_count:,} chunks and was capped at "
                f"MAX_CHUNKS_PER_DOCUMENT ({effective_max_chunks:,})."
            )

        fts_lang = quality_metrics.fts_language or "simple"
        prepared_chunks = [
            c.model_copy(
                update={
                    "metadata": {**user_tags, **c.metadata} if user_tags else c.metadata,
                    "fts_language": fts_lang,
                }
            )
            for c in chunks
        ]
        prepared_chunks = attach_content_hashes(
            prepared_chunks,
            embedding_model_id=embedding_model_id,
            embedding_dim=embedding_dim,
        )
        return processed_doc, quality_metrics, prepared_chunks, warnings

    async def _handle_ingest_document(
        self,
        job: Dict[str, Any],
        *,
        cancel_event: Optional[threading.Event] = None,
    ) -> None:
        started_at = time.monotonic()
        workspace_id = str(job["workspace_id"])
        kb_id = str(job["kb_id"])
        document_id = str(job.get("document_id") or (job.get("payload") or {}).get("document_id") or "")
        if not document_id:
            raise PermanentIngestionError("ingest_document job is missing document_id.")

        _raise_if_cancelled(cancel_event, f"Document '{document_id}' cancelled before fetch.")
        doc_row, kb_row = await run_db(
            self._fetch_doc_and_kb_sync, workspace_id, kb_id, document_id
        )

        filename = str(doc_row["filename"])
        storage_path = str(doc_row["storage_path"])
        mime_type = doc_row.get("mime_type")
        index_version = int(kb_row["active_index_version"])
        embedding_model_id = str(kb_row["embedding_model_id"])
        embedding_dim = int(kb_row["embedding_dim"])
        embedding_conn_id = (
            str(kb_row["embedding_connection_id"])
            if kb_row.get("embedding_connection_id")
            else None
        )
        profile_row = kb_row.get("_resolved_profile")
        (
            chunking_strategy,
            chunk_size,
            chunk_overlap,
            raw_chunking_cfg,
            raw_processing_cfg,
        ) = resolve_profile_ingestion_config(kb_row, profile_row)
        chunking_config = _resolve_chunking_config(raw_chunking_cfg)
        effective_max_chunks, effective_max_ocr_pages = self._resolve_kb_guardrails(kb_row)
        processing_config = _resolve_processing_config({"processing_config": raw_processing_cfg})

        # Stage 1: Extracting
        await run_db(
            self._update_document_progress_sync,
            document_id,
            status="extracting",
            progress=10,
        )

        try:
            parser = self._parser_registry.get_for_filename(filename)
        except UnsupportedDocumentFormatError as exc:
            raise PermanentIngestionError(str(exc)) from exc

        file_bytes = await self._storage_downloader(storage_path)
        _raise_if_cancelled(cancel_event, f"Document '{document_id}' cancelled after download.")
        await run_db(
            self._update_document_progress_sync,
            document_id,
            status="extracting",
            progress=25,
        )

        async with self._cpu_gate.acquire(priority="low"):
            _raise_if_cancelled(cancel_event, f"Document '{document_id}' cancelled before parse.")
            normalized: NormalizedDocument = await run_cpu(
                _invoke_parser,
                parser,
                file_bytes,
                filename,
                document_id=document_id,
                workspace_id=workspace_id,
                kb_id=kb_id,
                mime_type=mime_type,
                max_ocr_pages=effective_max_ocr_pages,
                extract_tables=processing_config.extract_tables,
                tabular_mode="markdown_table",
                ocr_mode=processing_config.ocr_mode,
                skip_blank_pages=processing_config.skip_blank_pages,
                cancel_event=cancel_event,
            )
        # Release raw download bytes immediately after parsing to reduce peak RSS
        file_bytes = b""
        _raise_if_cancelled(cancel_event, f"Document '{document_id}' cancelled after parse.")

        raw_alnum_chars = sum(
            1 for _ in itertools.islice((ch for ch in normalized.full_text if ch.isalnum()), 5)
        )
        if raw_alnum_chars < 5:
            warn_suffix = f" ({'; '.join(normalized.warnings)})" if normalized.warnings else ""
            raise PermanentIngestionError(
                f"No readable text could be extracted from '{filename}'{warn_suffix}."
            )

        # Persist raw parsed segments (before destructive preprocessing) for lossless re-indexing
        saved_segments_path = await self._save_raw_segments_safely(
            workspace_id=workspace_id,
            kb_id=kb_id,
            document_id=document_id,
            normalized=normalized,
        )

        # Stage 2: Preprocessing & Chunking
        _raise_if_cancelled(cancel_event, f"Document '{document_id}' cancelled before chunking.")
        await run_db(
            self._update_document_progress_sync,
            document_id,
            status="chunking",
            progress=40,
        )

        embed_ctx = await run_db(
            self._load_embedding_context_sync,
            workspace_id=workspace_id,
            embedding_model_id=embedding_model_id,
            embedding_dim=embedding_dim,
            embedding_connection_id=embedding_conn_id,
        )
        spec: EmbeddingModelSpec = embed_ctx["spec"]

        chunker = self._chunker_registry.get(chunking_strategy)
        prop_llm, enrich_llm = await self._resolve_chunking_llm_providers(
            workspace_id=workspace_id,
            kb_row=kb_row,
            strategy=chunking_strategy,
            chunking_config=chunking_config,
        )
        existing_doc_meta = dict(doc_row.get("metadata") or {})
        user_tags = {
            k: v for k, v in existing_doc_meta.items() if k not in _INTERNAL_DOC_META_KEYS
        }
        if isinstance(profile_row, dict):
            user_tags["profile_id"] = str(profile_row["id"])
            user_tags["profile_slug"] = str(profile_row["slug"])

        processed_doc, quality_metrics, chunks, warnings = await self._preprocess_and_chunk_document(
            normalized=normalized,
            processing_config=processing_config,
            chunker=chunker,
            chunk_size=chunk_size,
            chunk_overlap=chunk_overlap,
            index_version=index_version,
            embedding_model_id=embedding_model_id,
            embedding_dim=embedding_dim,
            effective_max_chunks=effective_max_chunks,
            user_tags=user_tags,
            filename=filename,
            chunking_config=chunking_config,
            embed_ctx=embed_ctx,
            llm_provider=prop_llm,
            enrich_llm_provider=enrich_llm,
            workspace_id=workspace_id,
        )
        if chunk_size > spec.max_tokens:
            warnings.append(
                f"KB chunk_size ({chunk_size} tokens) exceeds embedding model max_tokens ({spec.max_tokens}); "
                "long chunks may be truncated by the embedder."
            )

        # Stage 3: Streaming Embedding & Staged Upsert (I4 + I5)
        await run_db(
            self._update_document_progress_sync,
            document_id,
            status="embedding",
            progress=60,
        )

        last_reported_pct = 60
        last_reported_at = time.monotonic()

        async def report_embed_progress(done_count: int, total_count: int) -> None:
            nonlocal last_reported_pct, last_reported_at
            pct = min(92, 60 + int((done_count / max(1, total_count)) * 30))
            now = time.monotonic()
            if (
                done_count < total_count
                and pct - last_reported_pct < 5
                and (now - last_reported_at) < 2.0
            ):
                return
            last_reported_pct = pct
            last_reported_at = now
            await run_db(
                self._update_document_progress_sync,
                document_id,
                status="embedding",
                progress=pct,
            )

        revision_tag = uuid.uuid4().hex[:8]
        staged_chunks = _apply_staged_chunk_ids(
            chunks,
            document_id=document_id,
            index_version=index_version,
            revision_tag=revision_tag,
        )
        chunks = []

        stream_stats = await self._stream_embed_and_upsert(
            chunks=staged_chunks,
            embed_ctx=embed_ctx,
            workspace_id=workspace_id,
            kb_id=kb_id,
            embedding_model_id=embedding_model_id,
            embedding_dim=embedding_dim,
            on_progress=report_embed_progress,
            cancel_event=cancel_event,
        )
        staged_chunks = []
        _raise_if_cancelled(cancel_event, f"Document '{document_id}' cancelled before finalize.")

        # Stage 4: Clean stale pre-replacement chunks only after all windows commit
        await self._vector_store.delete_stale_document_chunks(
            workspace_id=workspace_id,
            kb_id=kb_id,
            document_id=document_id,
            index_version=index_version,
            keep_chunk_ids=stream_stats["keep_chunk_ids"],
        )

        total_chunks = int(stream_stats["total_chunks"])
        total_tokens = int(stream_stats["total_tokens"])
        billable_tokens = int(stream_stats["billable_tokens"])
        embed_latency_ms = int(stream_stats["embed_latency_ms"])
        quality_metrics.reused_chunks = int(stream_stats["reused_chunks"])
        quality_metrics.newly_embedded_chunks = int(stream_stats["newly_embedded_chunks"])
        quality_metrics.parent_chunks_count = int(stream_stats["parent_chunks_count"])
        quality_metrics.child_chunks_count = int(stream_stats["child_chunks_count"])

        ocr_summary = _extract_ocr_summary(processed_doc)
        updated_meta = {
            **user_tags,
            "warnings": warnings,
            "segment_count": len(processed_doc.segments),
            "embedding_model_id": embedding_model_id,
            "embedding_dim": embedding_dim,
            "index_version": index_version,
            "chunking_strategy": chunking_strategy,
            **ocr_summary,
        }
        if quality_metrics.doc_title:
            updated_meta["doc_title"] = quality_metrics.doc_title
        if quality_metrics.keywords:
            updated_meta["keywords"] = quality_metrics.keywords

        quality_metrics_json = json.dumps(quality_metrics.model_dump())

        job_id = str(job.get("id") or "").strip()

        def finalize_doc_sync() -> None:
            _raise_if_cancelled(cancel_event, f"Document '{document_id}' cancelled at finalize.")
            with get_db_connection(self._pool) as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        UPDATE public.kb_documents
                        SET status = 'ready',
                            progress = 100,
                            chunk_count = %s,
                            token_count = %s,
                            error_message = NULL,
                            extracted_text = %s,
                            segments_storage_path = %s,
                            detected_language = %s,
                            quality_metrics = %s::jsonb,
                            metadata = %s::jsonb,
                            updated_at = NOW()
                        WHERE id = %s::uuid
                        """,
                        (
                            total_chunks,
                            total_tokens,
                            processed_doc.full_text,
                            saved_segments_path,
                            quality_metrics.detected_language,
                            quality_metrics_json,
                            json.dumps(updated_meta),
                            document_id,
                        ),
                    )
                    if getattr(cur, "rowcount", 1) == 0:
                        conn.rollback()
                        raise IngestionCancelledError(
                            f"Document '{document_id}' was deleted before ingestion finished."
                        )
                    cur.execute(
                        """
                        DELETE FROM public.semantic_cache_entries
                        WHERE workspace_id = %s::uuid
                          AND kb_id = %s::uuid
                        """,
                        (workspace_id, kb_id),
                    )
                    if job_id:
                        cur.execute(
                            """
                            UPDATE public.ingestion_jobs
                            SET status = 'completed',
                                locked_until = NULL,
                                last_error = NULL,
                                updated_at = NOW()
                            WHERE id = %s::uuid
                              AND status = 'running'
                            """,
                            (job_id,),
                        )
                conn.commit()

        await run_db(finalize_doc_sync)
        if billable_tokens > 0:
            await run_db(
                self._record_usage_event_sync,
                workspace_id=workspace_id,
                kb_id=kb_id,
                provider=spec.provider,
                model_id=spec.model_name,
                input_tokens=billable_tokens,
                latency_ms=embed_latency_ms,
            )

        total_ms = int((time.monotonic() - started_at) * 1000)
        logger.info(
            "Ingested document %s (%s): %d chunks (%d reused, %d embedded), %d tokens, dim=%d in %dms",
            document_id,
            filename,
            total_chunks,
            quality_metrics.reused_chunks,
            quality_metrics.newly_embedded_chunks,
            total_tokens,
            embedding_dim,
            total_ms,
        )
        return [
            {
                "workspace_id": workspace_id,
                "event_type": "document.ready",
                "title": f"Document indexed: {filename}",
                "summary": f"{filename} indexed into {total_chunks} chunks ({total_tokens} tokens).",
                "data": {
                    "kb_id": kb_id,
                    "document_id": document_id,
                    "filename": filename,
                    "chunk_count": total_chunks,
                    "token_count": total_tokens,
                    "duration_ms": total_ms,
                },
            }
        ]

    # Handler 2: reindex_kb (zero-downtime index_version swap)

    async def _handle_reindex_kb(
        self,
        job: Dict[str, Any],
        *,
        cancel_event: Optional[threading.Event] = None,
    ) -> None:
        workspace_id = str(job["workspace_id"])
        kb_id = str(job["kb_id"])
        payload = dict(job.get("payload") or {})

        def load_kb_and_docs_sync() -> tuple[Dict[str, Any], List[Dict[str, Any]]]:
            with get_db_connection(self._pool) as conn:
                with conn.cursor(cursor_factory=RealDictCursor) as cur:
                    cur.execute(
                        """
                        SELECT * FROM public.knowledge_bases
                        WHERE id = %s::uuid AND workspace_id = %s::uuid
                        LIMIT 1
                        """,
                        (kb_id, workspace_id),
                    )
                    kb = cur.fetchone()
                    cur.execute(
                        """
                        SELECT settings FROM public.workspaces
                        WHERE id = %s::uuid
                        LIMIT 1
                        """,
                        (workspace_id,),
                    )
                    ws_row = cur.fetchone()
                    cur.execute(
                        """
                        SELECT id, profile_id, filename, mime_type, storage_path,
                               segments_storage_path, metadata
                        FROM public.kb_documents
                        WHERE kb_id = %s::uuid
                          AND workspace_id = %s::uuid
                          AND status = 'ready'
                        ORDER BY created_at ASC
                        """,
                        (kb_id, workspace_id),
                    )
                    docs = [dict(r) for r in cur.fetchall()]
                    cur.execute(
                        """
                        SELECT id, slug, name, is_enabled, chunking_strategy, chunk_size,
                               chunk_overlap, chunking_config, processing_config
                        FROM public.kb_profiles
                        WHERE kb_id = %s::uuid
                          AND workspace_id = %s::uuid
                        """,
                        (kb_id, workspace_id),
                    )
                    profiles_list = [dict(r) for r in cur.fetchall()]
                conn.commit()
            if kb is None:
                raise PermanentIngestionError(f"Knowledge base '{kb_id}' not found.")
            resolved = resolve_effective_kb_row(
                dict(kb),
                ws_row.get("settings") if isinstance(ws_row, dict) else None,
            )
            resolved["_profiles_by_id"] = {str(p["id"]): p for p in profiles_list}
            return resolved, docs

        def load_doc_extracted_text_sync(target_doc_id: str) -> str:
            with get_db_connection(self._pool) as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        SELECT extracted_text
                        FROM public.kb_documents
                        WHERE id = %s::uuid
                          AND kb_id = %s::uuid
                          AND workspace_id = %s::uuid
                        LIMIT 1
                        """,
                        (target_doc_id, kb_id, workspace_id),
                    )
                    row = cur.fetchone()
                conn.commit()
            return str(row[0] or "").strip() if row else ""

        def load_ocr_doc_ids_sync() -> set[str]:
            with get_db_connection(self._pool) as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        SELECT DISTINCT document_id::text
                        FROM public.document_chunks
                        WHERE workspace_id = %s::uuid
                          AND kb_id = %s::uuid
                          AND (metadata->>'ocr_extracted') = 'true'
                        """,
                        (workspace_id, kb_id),
                    )
                    rows = cur.fetchall()
                conn.commit()
            return {str(r[0]) for r in rows if r and r[0]}

        kb_row, ready_docs = await run_db(load_kb_and_docs_sync)

        reparse_mode = str(payload.get("reparse") or "none").strip().lower()
        if reparse_mode not in _REPARSE_MODES:
            reparse_mode = "none"

        ocr_chunk_doc_ids: set[str] = (
            await run_db(load_ocr_doc_ids_sync) if reparse_mode == "ocr_only" else set()
        )
        effective_max_chunks, effective_max_ocr_pages = self._resolve_kb_guardrails(kb_row)
        processing_config = _resolve_processing_config(kb_row)

        target_version = int(payload.get("target_version") or (int(kb_row["active_index_version"]) + 1))
        new_model_id = str(payload.get("embedding_model_id") or kb_row["embedding_model_id"])
        new_dim = int(payload.get("embedding_dim") or kb_row["embedding_dim"])
        new_conn_id = (
            payload.get("embedding_connection_id")
            if "embedding_connection_id" in payload
            else kb_row.get("embedding_connection_id")
        )
        new_chunk_size = int(payload.get("chunk_size") or kb_row["chunk_size"])
        new_chunk_overlap = int(
            payload.get("chunk_overlap")
            if payload.get("chunk_overlap") is not None
            else kb_row["chunk_overlap"]
        )
        new_strategy = str(payload.get("chunking_strategy") or kb_row["chunking_strategy"])
        new_chunking_config = _resolve_chunking_config(
            payload.get("chunking_config")
            if payload.get("chunking_config") is not None
            else kb_row.get("chunking_config")
        )

        embed_ctx = await run_db(
            self._load_embedding_context_sync,
            workspace_id=workspace_id,
            embedding_model_id=new_model_id,
            embedding_dim=new_dim,
            embedding_connection_id=str(new_conn_id) if new_conn_id else None,
        )
        chunker = self._chunker_registry.get(new_strategy)
        prop_llm, enrich_llm = await self._resolve_chunking_llm_providers(
            workspace_id=workspace_id,
            kb_row=kb_row,
            strategy=new_strategy,
            chunking_config=new_chunking_config,
        )

        # Clean up any partial chunks from an aborted previous attempt for this target_version
        await self._vector_store.delete_index_version(workspace_id, kb_id, target_version)

        # (doc_id, chunk_count, token_count, new_extracted_text, seg_path, detected_lang, qm_json, meta_patch_json)
        doc_updates: List[
            tuple[str, int, int, Optional[str], Optional[str], Optional[str], str, str]
        ] = []
        total_reindexed_tokens = 0
        reindex_started_at = time.monotonic()
        total_docs = len(ready_docs)
        last_reindex_pct = 0

        async def _report_reindex_progress(pct: int, *, force: bool = False) -> None:
            nonlocal last_reindex_pct
            clamped = max(0, min(95, int(pct)))
            if not force and clamped - last_reindex_pct < 1:
                return
            if not force and clamped <= last_reindex_pct:
                return
            last_reindex_pct = clamped

            def update_reindex_progress(target_pct: int = clamped) -> None:
                with get_db_connection(self._pool) as conn:
                    with conn.cursor() as cur:
                        cur.execute(
                            """
                            UPDATE public.knowledge_bases
                            SET reindex_progress = %s,
                                updated_at = NOW()
                            WHERE id = %s::uuid
                            """,
                            (target_pct, kb_id),
                        )
                    conn.commit()

            await run_db(update_reindex_progress)

        for idx, doc_row in enumerate(ready_docs):
            _raise_if_cancelled(cancel_event, f"Reindex cancelled for KB '{kb_id}'.")
            doc_id = str(doc_row["id"])
            filename = str(doc_row["filename"])
            existing_seg_path = doc_row.get("segments_storage_path")
            must_reparse = _should_reparse_document(
                doc_row,
                reparse_mode,
                has_ocr_chunks=(doc_id in ocr_chunk_doc_ids),
            )

            reparsed = False
            restored_from_segments = False
            saved_seg_path: Optional[str] = (
                str(existing_seg_path) if existing_seg_path else None
            )
            normalized: NormalizedDocument

            if not must_reparse:
                bundle = (
                    await self._segment_store.load_segment_bundle(str(existing_seg_path))
                    if existing_seg_path
                    else None
                )
                if bundle is not None and bundle.segments:
                    normalized = NormalizedDocument(
                        document_id=doc_id,
                        workspace_id=workspace_id,
                        kb_id=kb_id,
                        filename=filename,
                        mime_type=doc_row.get("mime_type"),
                        segments=bundle.segments,
                        warnings=list(bundle.warnings),
                        full_text="\n\n".join(s.text for s in bundle.segments if s.text),
                        metadata=dict(bundle.metadata),
                    )
                    restored_from_segments = True
                else:
                    extracted_text = await run_db(load_doc_extracted_text_sync, doc_id)
                    if extracted_text:
                        normalized = NormalizedDocument(
                            document_id=doc_id,
                            workspace_id=workspace_id,
                            kb_id=kb_id,
                            filename=filename,
                            mime_type=doc_row.get("mime_type"),
                            segments=[ExtractedSegment(text=extracted_text, metadata={})],
                            warnings=[
                                "Document predates structured segment persistence; run Re-Index with Re-Parse 'All' to restore page and section metadata."
                            ],
                            full_text=extracted_text,
                        )
                    else:
                        must_reparse = True

            if must_reparse:
                parser = self._parser_registry.get_for_filename(filename)
                raw = await self._storage_downloader(str(doc_row["storage_path"]))
                async with self._cpu_gate.acquire(priority="low"):
                    _raise_if_cancelled(cancel_event, f"Reindex cancelled before parsing '{doc_id}'.")
                    normalized = await run_cpu(
                        _invoke_parser,
                        parser,
                        raw,
                        filename,
                        document_id=doc_id,
                        workspace_id=workspace_id,
                        kb_id=kb_id,
                        mime_type=doc_row.get("mime_type"),
                        max_ocr_pages=effective_max_ocr_pages,
                        extract_tables=processing_config.extract_tables,
                        tabular_mode="markdown_table",
                        ocr_mode=processing_config.ocr_mode,
                        skip_blank_pages=processing_config.skip_blank_pages,
                        cancel_event=cancel_event,
                    )
                raw = b""
                reparsed = True
                saved_seg_path = await self._save_raw_segments_safely(
                    workspace_id=workspace_id,
                    kb_id=kb_id,
                    document_id=doc_id,
                    normalized=normalized,
                    fallback_path=saved_seg_path,
                )

            existing_doc_meta = dict(doc_row.get("metadata") or {})
            user_tags = {
                k: v for k, v in existing_doc_meta.items() if k not in _INTERNAL_DOC_META_KEYS
            }
            profiles_by_id = kb_row.get("_profiles_by_id") or {}
            doc_profile = (
                profiles_by_id.get(str(doc_row["profile_id"]))
                if doc_row.get("profile_id")
                else None
            )
            if isinstance(doc_profile, dict):
                user_tags["profile_id"] = str(doc_profile["id"])
                user_tags["profile_slug"] = str(doc_profile["slug"])
                base_for_doc = {
                    **kb_row,
                    "chunking_strategy": new_strategy,
                    "chunk_size": new_chunk_size,
                    "chunk_overlap": new_chunk_overlap,
                    "chunking_config": new_chunking_config.model_dump(),
                    "processing_config": processing_config.model_dump(),
                }
                (
                    doc_strategy,
                    doc_chunk_size,
                    doc_chunk_overlap,
                    doc_chunking_raw,
                    doc_proc_raw,
                ) = resolve_profile_ingestion_config(base_for_doc, doc_profile)
                doc_chunker = self._chunker_registry.get(doc_strategy)
                doc_chunking_cfg = _resolve_chunking_config(doc_chunking_raw)
                doc_proc_cfg = _resolve_processing_config({"processing_config": doc_proc_raw})
                doc_prop_llm, doc_enrich_llm = await self._resolve_chunking_llm_providers(
                    workspace_id=workspace_id,
                    kb_row=kb_row,
                    strategy=doc_strategy,
                    chunking_config=doc_chunking_cfg,
                )
            else:
                doc_strategy = new_strategy
                doc_chunk_size = new_chunk_size
                doc_chunk_overlap = new_chunk_overlap
                doc_chunker = chunker
                doc_chunking_cfg = new_chunking_config
                doc_proc_cfg = processing_config
                doc_prop_llm = prop_llm
                doc_enrich_llm = enrich_llm

            processed_doc, quality_metrics, chunks, doc_warnings = (
                await self._preprocess_and_chunk_document(
                    normalized=normalized,
                    processing_config=doc_proc_cfg,
                    chunker=doc_chunker,
                    chunk_size=doc_chunk_size,
                    chunk_overlap=doc_chunk_overlap,
                    index_version=target_version,
                    embedding_model_id=new_model_id,
                    embedding_dim=new_dim,
                    effective_max_chunks=effective_max_chunks,
                    user_tags=user_tags,
                    filename=filename,
                    chunking_config=doc_chunking_cfg,
                    embed_ctx=embed_ctx,
                    llm_provider=doc_prop_llm,
                    enrich_llm_provider=doc_enrich_llm,
                    workspace_id=workspace_id,
                )
            )

            meta_patch: Dict[str, Any] = {
                "embedding_model_id": new_model_id,
                "embedding_dim": new_dim,
                "index_version": target_version,
                "chunking_strategy": doc_strategy,
            }
            if quality_metrics.doc_title:
                meta_patch["doc_title"] = quality_metrics.doc_title
            if quality_metrics.keywords:
                meta_patch["keywords"] = quality_metrics.keywords

            new_extracted: Optional[str] = None
            if reparsed or restored_from_segments:
                new_extracted = processed_doc.full_text
                meta_patch["warnings"] = doc_warnings
                meta_patch["segment_count"] = len(processed_doc.segments)
                meta_patch.update(_extract_ocr_summary(processed_doc))
            elif doc_warnings:
                meta_patch["warnings"] = doc_warnings

            if chunks:
                async def _on_doc_chunk_progress(done_chunks: int, total_doc_chunks: int) -> None:
                    doc_frac = min(1.0, max(0.0, done_chunks / max(1, total_doc_chunks)))
                    pct = int(((idx + doc_frac) / max(1, total_docs)) * 95)
                    await _report_reindex_progress(pct)

                stream_stats = await self._stream_embed_and_upsert(
                    chunks=chunks,
                    embed_ctx=embed_ctx,
                    workspace_id=workspace_id,
                    kb_id=kb_id,
                    embedding_model_id=new_model_id,
                    embedding_dim=new_dim,
                    on_progress=_on_doc_chunk_progress,
                    cancel_event=cancel_event,
                )
                quality_metrics.reused_chunks = int(stream_stats["reused_chunks"])
                quality_metrics.newly_embedded_chunks = int(stream_stats["newly_embedded_chunks"])
                quality_metrics.parent_chunks_count = int(stream_stats["parent_chunks_count"])
                quality_metrics.child_chunks_count = int(stream_stats["child_chunks_count"])
                quality_metrics_json = json.dumps(quality_metrics.model_dump())
                doc_tokens = int(stream_stats["total_tokens"])
                total_reindexed_tokens += int(stream_stats["billable_tokens"])
                doc_updates.append(
                    (
                        doc_id,
                        int(stream_stats["total_chunks"]),
                        doc_tokens,
                        new_extracted,
                        saved_seg_path,
                        quality_metrics.detected_language,
                        quality_metrics_json,
                        json.dumps(meta_patch),
                    )
                )
            else:
                quality_metrics_json = json.dumps(quality_metrics.model_dump())
                doc_updates.append(
                    (
                        doc_id,
                        0,
                        0,
                        new_extracted,
                        saved_seg_path,
                        quality_metrics.detected_language,
                        quality_metrics_json,
                        json.dumps(meta_patch),
                    )
                )

            progress = int(((idx + 1) / max(1, total_docs)) * 95)
            await _report_reindex_progress(progress, force=(idx == total_docs - 1))

        # Atomic version swap + cleanup of older versions
        def swap_version_sync() -> None:
            _raise_if_cancelled(cancel_event, f"Reindex cancelled before version swap for KB '{kb_id}'.")
            with get_db_connection(self._pool) as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        UPDATE public.knowledge_bases
                        SET active_index_version = %s,
                            embedding_model_id = %s,
                            embedding_dim = %s,
                            embedding_connection_id = %s::uuid,
                            chunk_size = %s,
                            chunk_overlap = %s,
                            chunking_strategy = %s,
                            chunking_config = %s::jsonb,
                            status = 'ready',
                            reindex_progress = 100,
                            last_reindex_error = NULL,
                            updated_at = NOW()
                        WHERE id = %s::uuid
                        """,
                        (
                            target_version,
                            new_model_id,
                            new_dim,
                            str(new_conn_id) if new_conn_id else None,
                            new_chunk_size,
                            new_chunk_overlap,
                            new_strategy,
                            json.dumps(new_chunking_config.model_dump()),
                            kb_id,
                        ),
                    )
                    if getattr(cur, "rowcount", 1) == 0:
                        conn.rollback()
                        raise IngestionCancelledError(
                            f"Knowledge base '{kb_id}' was deleted before reindex finished."
                        )
                    if doc_updates:
                        execute_values(
                            cur,
                            """
                            UPDATE public.kb_documents AS d
                            SET chunk_count = v.c_count,
                                token_count = v.t_count,
                                extracted_text = COALESCE(v.new_extracted_text, d.extracted_text),
                                segments_storage_path = COALESCE(v.new_seg_path, d.segments_storage_path),
                                detected_language = COALESCE(v.new_detected_lang, d.detected_language),
                                quality_metrics = v.new_quality_metrics::jsonb,
                                metadata = COALESCE(d.metadata, '{}'::jsonb) || v.meta_patch::jsonb,
                                updated_at = NOW()
                            FROM (VALUES %s) AS v(
                                doc_id, c_count, t_count, new_extracted_text,
                                new_seg_path, new_detected_lang, new_quality_metrics, meta_patch
                            )
                            WHERE d.id = v.doc_id::uuid
                            """,
                            doc_updates,
                            template="(%s::uuid, %s::int, %s::int, %s::text, %s::text, %s::text, %s::text, %s::text)",
                            page_size=250,
                        )
                    cur.execute(
                        """
                        DELETE FROM public.document_chunks
                        WHERE workspace_id = %s::uuid
                          AND kb_id = %s::uuid
                          AND index_version < %s::int
                        """,
                        (workspace_id, kb_id, target_version),
                    )
                    cur.execute(
                        """
                        DELETE FROM public.semantic_cache_entries
                        WHERE workspace_id = %s::uuid
                          AND kb_id = %s::uuid
                        """,
                        (workspace_id, kb_id),
                    )
                conn.commit()

        await run_db(swap_version_sync)
        if total_reindexed_tokens > 0:
            reindex_ms = int((time.monotonic() - reindex_started_at) * 1000)
            spec: EmbeddingModelSpec = embed_ctx["spec"]
            await run_db(
                self._record_usage_event_sync,
                workspace_id=workspace_id,
                kb_id=kb_id,
                provider=spec.provider,
                model_id=spec.model_name,
                input_tokens=total_reindexed_tokens,
                latency_ms=reindex_ms,
            )
        logger.info(
            "Re-indexed KB %s to index_version=%d (%s, %d-d, %d docs)",
            kb_id,
            target_version,
            new_model_id,
            new_dim,
            total_docs,
        )
        return [
            {
                "workspace_id": workspace_id,
                "event_type": "kb.reindexed",
                "title": f"Knowledge Base re-indexed (v{target_version})",
                "summary": f"Re-indexed {total_docs} document(s) using {new_model_id} ({new_dim}-d).",
                "data": {
                    "kb_id": kb_id,
                    "index_version": target_version,
                    "embedding_model_id": new_model_id,
                    "embedding_dim": new_dim,
                    "document_count": total_docs,
                },
            }
        ]

    async def _handle_run_eval(self, job: Dict[str, Any]) -> List[Dict[str, Any]]:
        """Execute an Eval Studio run_eval job with ephemeral config overrides."""
        payload = job.get("payload") or {}
        eval_run_id = str(payload.get("eval_run_id") or "").strip()
        if not is_valid_uuid(eval_run_id):
            raise PermanentIngestionError("Missing or invalid eval_run_id in run_eval job payload.")

        executor = EvalRunExecutor(
            vector_store=self._vector_store,
            embedder=self._embedder,
            reranker_registry=self._reranker_registry,
            embedding_catalog=self._embedding_registry,
            llm_factory=self._llm_factory,
            queue_mgr=queue_manager,
            connection_pool=self._pool,
        )
        try:
            result = await executor.execute_run(eval_run_id)
        except LookupError as exc:
            raise PermanentIngestionError(str(exc)) from exc

        events: List[Dict[str, Any]] = []
        if isinstance(result, dict) and result.get("status") == "completed":
            workspace_id = str(job.get("workspace_id") or "")
            kb_id = str(job.get("kb_id") or "")
            current_metrics = result.get("aggregate_metrics") or {}
            events.append(
                {
                    "workspace_id": workspace_id,
                    "event_type": "eval.completed",
                    "title": "Evaluation run completed",
                    "summary": f"Eval run {eval_run_id} finished.",
                    "data": {
                        "kb_id": kb_id,
                        "eval_run_id": eval_run_id,
                        "aggregate_metrics": current_metrics,
                    },
                }
            )
            baseline_metrics = await run_db(
                self._load_eval_baseline_metrics_sync, workspace_id, eval_run_id
            )
            drops = detect_eval_regression(baseline_metrics, current_metrics, threshold=0.05)
            if drops:
                drop_summary = ", ".join(
                    f"{d['metric']} ({d['delta']:+.2f})" for d in drops[:4]
                )
                events.append(
                    {
                        "workspace_id": workspace_id,
                        "event_type": "eval.regressed",
                        "title": "Evaluation regression detected",
                        "summary": f"Metrics dropped below baseline: {drop_summary}",
                        "data": {
                            "kb_id": kb_id,
                            "eval_run_id": eval_run_id,
                            "regressions": drops,
                        },
                    }
                )
        return events

    def _load_eval_baseline_metrics_sync(
        self, workspace_id: str, eval_run_id: str
    ) -> Optional[Dict[str, Any]]:
        if not is_valid_uuid(workspace_id) or not is_valid_uuid(eval_run_id):
            return None
        try:
            with get_db_connection(self._pool) as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        SELECT b.aggregate_metrics
                        FROM public.eval_runs r
                        JOIN public.eval_runs b
                          ON b.id = r.baseline_run_id AND b.workspace_id = r.workspace_id
                        WHERE r.id = %s::uuid AND r.workspace_id = %s::uuid
                        LIMIT 1
                        """,
                        (eval_run_id, workspace_id),
                    )
                    row = cur.fetchone()
                conn.commit()
            if row and isinstance(row[0], dict):
                return row[0]
        except Exception:
            return None
        return None


async def _run_standalone_cli() -> None:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] [%(name)s] %(message)s",
    )
    worker = IngestionWorker()
    stop_future: asyncio.Future[None] = asyncio.get_running_loop().create_future()

    def _signal_handler() -> None:
        if not stop_future.done():
            stop_future.set_result(None)

    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, _signal_handler)
        except NotImplementedError:
            pass

    await worker.start()
    try:
        await stop_future
    finally:
        await worker.stop()
        close_db_pool()


if __name__ == "__main__":
    asyncio.run(_run_standalone_cli())
