"""Thin FastAPI router for health checks and internal system/queue telemetry."""

from __future__ import annotations

import os
import re
import time
from typing import Any, Dict, List, Optional

import httpx
from fastapi import APIRouter, Request

from core.config import PLATFORM_LOCAL_LLM_URL, resolve_embedding_device
from core.queue_manager import queue_manager

router = APIRouter(tags=["health"])


@router.get("/health")
def health_check() -> Dict[str, str]:
    """Public liveness check exempted from X-Internal-Service-Key auth."""
    return {"status": "ok", "service": "service-rag-python"}


async def _probe_platform_local_llm() -> Dict[str, Any]:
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

    server_online = False
    model_loaded = False
    loaded_models: List[str] = []
    active_model: Optional[str] = None
    latency_ms: Optional[float] = None

    try:
        started = time.monotonic()
        root_url = re.sub(r"/v1/?$", "", local_url.rstrip("/"))
        async with httpx.AsyncClient(timeout=1.5, follow_redirects=False) as client:
            resp = await client.get(f"{local_url.rstrip('/')}/models")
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
                v0_resp = await client.get(f"{root_url}/api/v0/models")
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
    except Exception:
        server_online = False
        model_loaded = False

    return {
        "configured": True,
        "online": server_online and model_loaded,
        "server_online": server_online,
        "model_loaded": model_loaded,
        "latency_ms": latency_ms,
        "active_model": active_model,
        "models": loaded_models,
    }


@router.get("/system/queue-status")
@router.get("/system/status")
async def get_system_status(request: Request) -> Dict[str, Any]:
    """Return adaptive queue metrics, ingestion worker health, and runtime status."""
    status_data = queue_manager.get_status()
    worker = getattr(request.app.state, "ingestion_worker", None)

    status_data["ingestion_worker"] = {
        "running": bool(worker and worker.is_running),
        "active_jobs": int(worker.active_job_count) if worker else 0,
        "max_concurrent": int(worker.max_concurrent) if worker else 0,
    }
    status_data["embedding_device"] = resolve_embedding_device()
    status_data["platform_local_llm"] = await _probe_platform_local_llm()
    return status_data
