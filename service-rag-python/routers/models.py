"""Thin FastAPI router for embedding catalog readiness and live connection testing."""

from __future__ import annotations

from typing import Any, Dict, Optional

from fastapi import APIRouter, Header, HTTPException

from core.db import run_db
from services.connection_tester import (
    ConnectionTestRequest,
    ConnectionTestResponse,
    is_valid_uuid,
    list_embedding_models_sync,
    run_connection_test,
)
from services.ports.llm import LLMProviderError

router = APIRouter(prefix="/models", tags=["models"])


@router.get("/embeddings")
async def get_embedding_models(
    x_workspace_id: Optional[str] = Header(default=None, alias="x-workspace-id"),
) -> Dict[str, Any]:
    """Return enabled catalog embedding models plus optional workspace custom endpoints."""
    if x_workspace_id is not None and x_workspace_id.strip() and not is_valid_uuid(x_workspace_id):
        raise HTTPException(status_code=400, detail="x-workspace-id must be a valid UUID.")
    return await run_db(list_embedding_models_sync, x_workspace_id)


@router.post("/test-connection", response_model=ConnectionTestResponse)
async def post_test_connection(
    payload: ConnectionTestRequest,
    x_workspace_id: Optional[str] = Header(default=None, alias="x-workspace-id"),
) -> ConnectionTestResponse:
    """Run an SSRF-hardened live probe against a chat LLM, custom embedding, or rerank endpoint."""
    try:
        return await run_connection_test(
            payload,
            header_workspace_id=x_workspace_id,
        )
    except LLMProviderError as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail={"code": exc.code, "error": exc.message},
        ) from exc
