"""Thin FastAPI router for bounded ingestion worker nudges and job status polling."""

from __future__ import annotations

import uuid
from typing import Any, Dict, Optional

from fastapi import APIRouter, Header, HTTPException, Request

from core.db import run_db
from services.ingestion_worker import IngestionWorker, get_ingestion_job_sync

router = APIRouter(prefix="/jobs", tags=["ingest"])


@router.post("/nudge")
async def nudge_ingestion_worker(request: Request) -> Dict[str, Any]:
    """Wake the bounded in-process ingestion worker immediately after job enqueue."""
    worker: Optional[IngestionWorker] = getattr(request.app.state, "ingestion_worker", None)
    if worker is not None and worker.is_running:
        worker.nudge()
        return {
            "nudged": True,
            "worker_running": True,
            "active_jobs": worker.active_job_count,
            "max_concurrent": worker.max_concurrent,
        }
    return {"nudged": False, "worker_running": False}


@router.get("/{job_id}")
async def get_ingestion_job_status(
    job_id: str,
    request: Request,
    x_workspace_id: Optional[str] = Header(default=None, alias="x-workspace-id"),
) -> Dict[str, Any]:
    """Return durable PostgreSQL status for a specific ingestion or re-index job."""
    try:
        uuid.UUID(job_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Invalid job_id UUID.") from exc

    worker: Optional[IngestionWorker] = getattr(request.app.state, "ingestion_worker", None)
    if worker is not None:
        row = await run_db(worker.get_job_sync, job_id)
    else:
        row = await run_db(get_ingestion_job_sync, job_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Ingestion job not found.")

    if x_workspace_id and x_workspace_id.strip() and str(row["workspace_id"]) != x_workspace_id.strip():
        raise HTTPException(status_code=404, detail="Ingestion job not found.")

    return {
        "id": str(row["id"]),
        "workspace_id": str(row["workspace_id"]),
        "kb_id": str(row["kb_id"]),
        "document_id": str(row["document_id"]) if row.get("document_id") else None,
        "job_type": row["job_type"],
        "status": row["status"],
        "attempts": int(row["attempts"]),
        "max_attempts": int(row["max_attempts"]),
        "last_error": row.get("last_error"),
        "created_at": row["created_at"].isoformat() if row.get("created_at") else None,
        "updated_at": row["updated_at"].isoformat() if row.get("updated_at") else None,
    }
