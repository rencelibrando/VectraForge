"""Thin FastAPI router for embedding catalog readiness and live connection testing."""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Header, HTTPException, Query, Request
from fastapi.responses import JSONResponse

from core.db import run_db
from schemas.contracts import ModelDiscoveryRequest, ModelDiscoveryResponse
from services.connection_tester import (
    ConnectionTestRequest,
    ConnectionTestResponse,
    is_valid_uuid,
    list_embedding_models_sync,
    run_connection_test,
)
from services.model_discovery import run_model_discovery
from services.model_downloader import (
    DownloadProgressState,
    LocalModelDeleteResponse,
    LocalModelDownloadRequest,
    LocalModelDownloadResponse,
    ModelDownloadError,
    delete_local_embedding_model,
    download_local_embedding_model,
    get_download_progress_list,
)
from services.ports.llm import LLMProviderError

router = APIRouter(prefix="/models", tags=["models"])


@router.get("/embeddings")
async def get_embedding_models(
    request: Request,
    x_workspace_id: Optional[str] = Header(default=None, alias="x-workspace-id"),
) -> Dict[str, Any]:
    """Return enabled catalog embedding models plus optional workspace custom endpoints."""
    if x_workspace_id is not None and x_workspace_id.strip() and not is_valid_uuid(x_workspace_id):
        raise HTTPException(status_code=400, detail="x-workspace-id must be a valid UUID.")
    compute_mgr = getattr(getattr(request.app, "state", None), "embedding_compute_manager", None)
    return await run_db(list_embedding_models_sync, x_workspace_id, compute_manager=compute_mgr)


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


@router.post("/discover", response_model=ModelDiscoveryResponse)
async def post_discover_models(
    request: Request,
    payload: ModelDiscoveryRequest,
    x_workspace_id: Optional[str] = Header(default=None, alias="x-workspace-id"),
) -> ModelDiscoveryResponse:
    """Discover available models from a provider endpoint using SSRF-safe transport."""
    shared_client = getattr(getattr(request.app, "state", None), "shared_http_client", None)
    try:
        return await run_model_discovery(
            payload,
            header_workspace_id=x_workspace_id,
            http_client=shared_client,
        )
    except LLMProviderError as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail={"code": exc.code, "error": exc.message},
        ) from exc


@router.post("/download", response_model=LocalModelDownloadResponse)
async def post_download_model(
    payload: LocalModelDownloadRequest,
):
    """Download a catalogued local Hugging Face embedding model into the local cache."""
    try:
        result = await download_local_embedding_model(
            payload.model_id,
            background=payload.background,
        )
        if result.status == "downloading":
            return JSONResponse(status_code=202, content=result.model_dump())
        return result
    except ModelDownloadError as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail={"code": exc.code, "error": exc.message},
        ) from exc


@router.get("/download/status")
async def get_download_status(
    model_id: Optional[str] = Query(default=None),
) -> Dict[str, List[DownloadProgressState]]:
    """Return active and recently finished local embedding download progress."""
    return {"downloads": get_download_progress_list(model_id=model_id)}


@router.delete("/cache", response_model=LocalModelDeleteResponse)
async def delete_cached_model(
    request: Request,
    model_id: str = Query(..., min_length=1, max_length=200),
) -> LocalModelDeleteResponse:
    """Remove a cached local Hugging Face embedding model from disk."""
    embedder = getattr(getattr(request.app, "state", None), "embedder", None)
    try:
        return await delete_local_embedding_model(model_id, embedder=embedder)
    except ModelDownloadError as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail={"code": exc.code, "error": exc.message},
        ) from exc
