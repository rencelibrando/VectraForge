"""Thin FastAPI router for health checks and internal system/queue telemetry."""

from __future__ import annotations

import os
import re
import resource
import sys
import time
from typing import Any, Dict, List, Optional

import httpx
from fastapi import APIRouter, Request

from core.config import PLATFORM_LOCAL_LLM_URL, resolve_embedding_device
from core.db import get_db_pool_stats
from core.queue_manager import queue_manager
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
    status_data["db_pool"] = get_db_pool_stats()
    status_data["stream_jobs"] = stream_jobs.stats()
    status_data["process_max_rss_mb"] = _process_rss_mb()
    status_data["platform_local_llm"] = await _probe_platform_local_llm()
    return status_data
