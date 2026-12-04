"""Thin FastAPI router for resumable SSE streams and cancellation."""

from __future__ import annotations

import logging
from typing import Any, Dict, Optional

from fastapi import APIRouter, Header, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from services.stream_jobs import stream_jobs

logger = logging.getLogger(__name__)

SSE_HEADERS = {"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"}

router = APIRouter(tags=["streams"])


class CancelRequest(BaseModel):
    """Cancel payload targeting an active session stream."""

    session_id: str


@router.get("/stream/active")
async def get_active_stream(
    session_id: str,
    x_user_id: str = Header(default="", alias="x-user-id"),
    x_workspace_id: str = Header(default="", alias="x-workspace-id"),
) -> Dict[str, Optional[str]]:
    """Return the active resumable SSE job_id for a session, if any."""
    job = stream_jobs.active_for_session(
        session_id,
        x_user_id,
        workspace_id=x_workspace_id,
    )
    return {"job_id": job.job_id if job else None}


@router.get("/stream/{job_id}")
async def resume_stream(
    job_id: str,
    request: Request,
    after: int = -1,
    x_user_id: str = Header(default="", alias="x-user-id"),
    x_workspace_id: str = Header(default="", alias="x-workspace-id"),
) -> StreamingResponse:
    """Resume an in-flight or recently completed SSE stream from sequence cursor."""
    job = stream_jobs.get(job_id, x_user_id, workspace_id=x_workspace_id)
    if not job:
        raise HTTPException(status_code=404, detail="Stream expired")

    last_id = request.headers.get("last-event-id", "").strip()
    if last_id.isdigit():
        after = max(after, int(last_id))

    return StreamingResponse(
        job.subscribe(after),
        media_type="text/event-stream",
        headers=SSE_HEADERS,
    )


@router.post("/cancel")
async def cancel_generation(
    payload: CancelRequest,
    x_user_id: str = Header(default="", alias="x-user-id"),
    x_workspace_id: str = Header(default="", alias="x-workspace-id"),
) -> Dict[str, Any]:
    """Cancel an active background generation job and release any local GPU slot."""
    session_id = (payload.session_id or "").strip()
    if not session_id:
        return {"status": "not_found_or_already_done", "session_id": ""}

    job = stream_jobs.active_for_session(
        session_id,
        x_user_id or None,
        workspace_id=x_workspace_id,
    )
    if job and job.task and not job.task.done():
        job.task.cancel()
        logger.info("Cancelled active RAG stream job %s for session %s", job.job_id, session_id)
        return {"status": "cancelled", "session_id": session_id, "job_id": job.job_id}
    return {"status": "not_found_or_already_done", "session_id": session_id}
