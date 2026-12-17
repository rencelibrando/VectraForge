"""Thin FastAPI router for health checks and internal system/queue telemetry."""

from __future__ import annotations

import os
import re
import resource
import sys
import time
from typing import Any, Dict, List, Optional

import httpx
from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel

from core.config import PLATFORM_LOCAL_LLM_URL, resolve_embedding_device
from core.db import get_db_connection, get_db_pool_stats, run_db
from core.queue_manager import queue_manager
from schemas.contracts import (
    EmbeddingComputeProbeRequest,
    EmbeddingComputeProbeResponse,
    EmbeddingComputeStatusResponse,
    RuntimeConfigPatch,
    RuntimeConfigState,
)
from services.adapters.embeddings.registry import default_embedding_catalog_registry
from services.adapters.ocr import get_ocr_runtime_status
from services.connection_tester import invalidate_embedding_catalog_rows_cache
from services.embedding_compute_manager import EmbeddingComputeManager
from services.runtime_config import RuntimeConfigManager
from services.stream_jobs import stream_jobs

router = APIRouter(tags=["health"])

_LOCAL_LLM_PROBE_CACHE_TTL_SECONDS = 10.0
_local_llm_probe_cache: Dict[str, Any] = {"expires_at": 0.0, "url": "", "result": None}
_V1_SUFFIX_RE = re.compile(r"/v1/?$")


def _process_rss_mb() -> float:
    usage = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    # Linux reports ru_maxrss in KiB; macOS reports bytes
    if sys.platform == "darwin":
        return round(usage / (1024 * 1024), 1)
    return round(usage / 1024.0, 1)


@router.get("/health")
async def health_check() -> Dict[str, str]:
    """Public non-blocking liveness check exempted from X-Internal-Service-Key auth."""
    return {"status": "ok", "service": "service-rag-python"}


async def _probe_platform_local_llm(
    *, http_client: Optional[httpx.AsyncClient] = None
) -> Dict[str, Any]:
    local_url = (os.getenv("PLATFORM_LOCAL_LLM_URL") or PLATFORM_LOCAL_LLM_URL or "").strip()
    if not local_url:
        return {
            "configured": False,
            "online": False,
            "server_online": False,
            "model_loaded": False,
            "latency_ms": None,
            "active_model": None,
            "models": [],
        }

    now = time.monotonic()
    if (
        _local_llm_probe_cache["result"] is not None
        and _local_llm_probe_cache["url"] == local_url
        and now < _local_llm_probe_cache["expires_at"]
    ):
        return dict(_local_llm_probe_cache["result"])

    server_online = False
    model_loaded = False
    loaded_models: List[str] = []
    active_model: Optional[str] = None
    latency_ms: Optional[float] = None

    async def _query(client: httpx.AsyncClient) -> None:
        nonlocal server_online, model_loaded, loaded_models, active_model, latency_ms
        started = time.monotonic()
        root_url = _V1_SUFFIX_RE.sub("", local_url.rstrip("/"))
        probe_timeout = httpx.Timeout(1.5, connect=1.0)
        resp = await client.get(f"{local_url.rstrip('/')}/models", timeout=probe_timeout)
        latency_ms = round((time.monotonic() - started) * 1000, 1)
        if resp.status_code == 200:
            server_online = True
            data = resp.json()
            loaded_models = [
                str(item.get("id"))
                for item in (data.get("data") or [])
                if isinstance(item, dict) and item.get("id")
            ]
            model_loaded = len(loaded_models) > 0
            active_model = loaded_models[0] if loaded_models else None
        else:
            v0_resp = await client.get(f"{root_url}/api/v0/models", timeout=probe_timeout)
            latency_ms = round((time.monotonic() - started) * 1000, 1)
            if v0_resp.status_code == 200:
                server_online = True
                data = v0_resp.json()
                loaded_models = [
                    str(item.get("id"))
                    for item in (data.get("data") or [])
                    if isinstance(item, dict)
                    and item.get("state") == "loaded"
                    and item.get("id")
                ]
                model_loaded = len(loaded_models) > 0
                active_model = loaded_models[0] if loaded_models else None

    try:
        if http_client is not None and not http_client.is_closed:
            await _query(http_client)
        else:
            async with httpx.AsyncClient(timeout=1.5, follow_redirects=False) as client:
                await _query(client)
    except Exception:
        server_online = False
        model_loaded = False

    result = {
        "configured": True,
        "online": server_online and model_loaded,
        "server_online": server_online,
        "model_loaded": model_loaded,
        "latency_ms": latency_ms,
        "active_model": active_model,
        "models": loaded_models,
    }
    _local_llm_probe_cache["url"] = local_url
    _local_llm_probe_cache["result"] = result
    _local_llm_probe_cache["expires_at"] = time.monotonic() + _LOCAL_LLM_PROBE_CACHE_TTL_SECONDS
    return dict(result)


@router.get("/system/queue-status")
@router.get("/system/status")
async def get_system_status(request: Request) -> Dict[str, Any]:
    """Return adaptive queue metrics, ingestion worker health, and saturation telemetry."""
    status_data = queue_manager.get_status()
    worker = getattr(request.app.state, "ingestion_worker", None)

    status_data["ingestion_worker"] = {
        "running": bool(worker and worker.is_running),
        "active_jobs": int(worker.active_job_count) if worker else 0,
        "max_concurrent": int(worker.max_concurrent) if worker else 0,
    }
    status_data["embedding_device"] = resolve_embedding_device()
    ocr_status = get_ocr_runtime_status()
    status_data["ocr"] = ocr_status
    status_data["ocr_engine"] = ocr_status["ocr_engine"]
    status_data["ocr_loaded"] = ocr_status["ocr_loaded"]
    status_data["ocr_languages"] = ocr_status["ocr_languages"]
    status_data["available_ocr_engines"] = ocr_status["available_ocr_engines"]
    status_data["db_pool"] = get_db_pool_stats()
    status_data["stream_jobs"] = stream_jobs.stats()
    status_data["process_max_rss_mb"] = _process_rss_mb()
    status_data["platform_local_llm"] = await _probe_platform_local_llm()
    compute_mgr = getattr(request.app.state, "embedding_compute_manager", None)
    if compute_mgr is not None:
        status_data["embedding_compute"] = compute_mgr.get_status_snapshot().model_dump()
    return status_data


def _get_runtime_config_manager(request: Request) -> RuntimeConfigManager:
    manager = getattr(request.app.state, "runtime_config_manager", None)
    if manager is None:
        manager = RuntimeConfigManager()
        request.app.state.runtime_config_manager = manager
    return manager


def _get_embedding_compute_manager(request: Request) -> EmbeddingComputeManager:
    manager = getattr(request.app.state, "embedding_compute_manager", None)
    if manager is None:
        shared_client = getattr(request.app.state, "shared_http_client", None)
        manager = EmbeddingComputeManager(
            http_client=shared_client,
            catalog_lookup_fn=default_embedding_catalog_registry.get_spec_sync,
        )
        request.app.state.embedding_compute_manager = manager
    return manager


@router.get("/system/runtime-config", response_model=RuntimeConfigState)
async def get_runtime_config(request: Request) -> RuntimeConfigState:
    """Return live effective Python runtime settings and env defaults (internal auth required)."""
    manager = _get_runtime_config_manager(request)
    return manager.build_state(app=request.app)


@router.post("/system/runtime-config", response_model=RuntimeConfigState)
async def apply_runtime_config(
    payload: RuntimeConfigPatch,
    request: Request,
) -> RuntimeConfigState:
    """Hot-apply validated runtime config overrides without restarting (internal auth required)."""
    manager = _get_runtime_config_manager(request)
    try:
        return await manager.apply_patch(payload, app=request.app, validate_cuda=True)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/system/embedding-compute/status", response_model=EmbeddingComputeStatusResponse)
async def get_embedding_compute_status(
    request: Request,
    workspace_id: Optional[str] = Query(default=None),
) -> EmbeddingComputeStatusResponse:
    """Return live platform or workspace embedding compute offload mode and circuit states."""
    compute_mgr = _get_embedding_compute_manager(request)
    return compute_mgr.get_status_snapshot(workspace_id=workspace_id)


@router.post("/system/embedding-compute/reload", response_model=EmbeddingComputeStatusResponse)
async def reload_embedding_compute(
    request: Request,
    workspace_id: Optional[str] = Query(default=None),
) -> EmbeddingComputeStatusResponse:
    """Reload platform and workspace embedding compute targets, routes, and offload policy."""
    compute_mgr = _get_embedding_compute_manager(request)
    snapshot = await compute_mgr.reload(workspace_id=workspace_id)
    embedder = getattr(request.app.state, "embedder", None)
    if embedder is not None and hasattr(embedder, "clear_query_cache"):
        embedder.clear_query_cache()
    invalidate_embedding_catalog_rows_cache()
    default_embedding_catalog_registry.invalidate_cache()
    return snapshot


@router.post("/system/embedding-compute/test", response_model=EmbeddingComputeProbeResponse)
async def test_embedding_compute_target(
    payload: EmbeddingComputeProbeRequest,
    request: Request,
) -> EmbeddingComputeProbeResponse:
    """Run an SSRF-safe live probe against a saved or draft embedding compute target."""
    compute_mgr = _get_embedding_compute_manager(request)
    return await compute_mgr.probe_target(payload)


class WorkerDrainRequest(BaseModel):
    paused: bool = True


class CachePurgeRequest(BaseModel):
    workspace_id: Optional[str] = None


def _query_pgvector_health_sync() -> Dict[str, Any]:
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT embedding_dim, COUNT(*)::bigint AS chunk_count
                FROM public.document_chunks
                GROUP BY embedding_dim
                ORDER BY embedding_dim ASC
                """
            )
            dims = [
                {"embedding_dim": int(row[0]), "chunk_count": int(row[1])}
                for row in cur.fetchall()
            ]
            cur.execute("SELECT COUNT(*)::bigint FROM public.semantic_cache_entries")
            cache_entries = int(cur.fetchone()[0] or 0)
            cur.execute(
                """
                SELECT indexrelname, pg_relation_size(indexrelid)::bigint
                FROM pg_stat_user_indexes
                WHERE schemaname = 'public' AND indexrelname LIKE 'idx_chunks_hnsw_%'
                ORDER BY indexrelname ASC
                """
            )
            hnsw_indexes = [
                {"index_name": str(row[0]), "size_bytes": int(row[1] or 0)}
                for row in cur.fetchall()
            ]
    return {
        "dimension_buckets": dims,
        "total_chunks": sum(item["chunk_count"] for item in dims),
        "semantic_cache_entries": cache_entries,
        "hnsw_indexes": hnsw_indexes,
    }


def _purge_semantic_cache_sync(workspace_id: Optional[str]) -> int:
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            if workspace_id:
                cur.execute(
                    "DELETE FROM public.semantic_cache_entries WHERE workspace_id = %s::uuid",
                    (workspace_id,),
                )
            else:
                cur.execute("DELETE FROM public.semantic_cache_entries")
            deleted = cur.rowcount or 0
        conn.commit()
    return int(deleted)


@router.get("/system/pgvector/health")
async def get_pgvector_health() -> Dict[str, Any]:
    """Return pgvector dimension distribution, HNSW index sizes, and semantic cache count."""
    return await run_db(_query_pgvector_health_sync)


@router.post("/system/ingestion-worker/drain")
async def drain_or_resume_ingestion_worker(
    payload: WorkerDrainRequest,
    request: Request,
) -> Dict[str, Any]:
    """Pause (drain) or resume the bounded in-process ingestion worker without restart."""
    worker = getattr(request.app.state, "ingestion_worker", None)
    if worker is None:
        return {"running": False, "paused": True, "active_jobs": 0}
    if payload.paused:
        await worker.stop(drain_timeout=15.0)
    else:
        await worker.start()
    return {
        "running": bool(worker.is_running),
        "paused": not bool(worker.is_running),
        "active_jobs": int(worker.active_job_count),
    }


@router.post("/system/cache/purge")
async def purge_semantic_cache(
    payload: CachePurgeRequest,
    request: Request,
) -> Dict[str, Any]:
    """Purge persisted semantic cache entries and in-memory query embedding cache."""
    deleted = await run_db(_purge_semantic_cache_sync, payload.workspace_id)
    embedder = getattr(request.app.state, "embedder", None)
    if embedder is not None and hasattr(embedder, "clear_query_cache"):
        embedder.clear_query_cache()
    return {
        "deleted_entries": deleted,
        "workspace_id": payload.workspace_id,
    }
