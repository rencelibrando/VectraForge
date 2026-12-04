"""Thin FastAPI router for Managed Retrieval-Only RAG queries (POST /retrieve)."""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Header, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from schemas.contracts import CitationItem, ContextState, RetrievedChunk
from services.adapters.embeddings.router import EmbeddingRouter
from services.adapters.pgvector_store import PgVectorStore
from services.adapters.rerankers import default_reranker_registry
from services.pipeline import (
    PipelineInputError,
    PipelineRuntime,
    build_retrieval_pipeline,
)
from services.ports.llm import LLMProviderError
from services.rag_context_loader import load_rag_context, record_usage_event

router = APIRouter(tags=["retrieve"])


class RetrieveRequest(BaseModel):
    """Input payload for POST /retrieve."""

    model_config = ConfigDict(extra="ignore")

    workspace_id: Optional[str] = None
    kb_id: Optional[str] = None
    query: str = Field(..., min_length=1)
    top_k: Optional[int] = Field(default=None, ge=1, le=30)
    min_similarity: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    vector_weight: Optional[float] = Field(default=None, ge=0.0, le=2.0)
    fts_weight: Optional[float] = Field(default=None, ge=0.0, le=2.0)
    rrf_k: Optional[int] = Field(default=None, ge=1, le=200)
    reranker: Optional[str] = None
    metadata_filter: Optional[Dict[str, Any]] = None
    api_key_id: Optional[str] = None


class RetrieveResponse(BaseModel):
    """Typed output payload for POST /retrieve."""

    kb_id: str
    index_version: int
    query: str
    abstained: bool
    abstention_reason: Optional[str] = None
    chunks: List[RetrievedChunk]
    citations: List[CitationItem]
    latency_ms: int
    reranker: str


@router.post("/retrieve", response_model=RetrieveResponse)
async def retrieve_chunks(
    payload: RetrieveRequest,
    request: Request,
    x_workspace_id: Optional[str] = Header(default=None, alias="x-workspace-id"),
    x_kb_id: Optional[str] = Header(default=None, alias="x-kb-id"),
    x_api_key_id: Optional[str] = Header(default=None, alias="x-api-key-id"),
) -> RetrieveResponse:
    """Execute the composable retrieval-only pipeline against a workspace Knowledge Base."""
    workspace_id = (payload.workspace_id or x_workspace_id or "").strip()
    kb_id = (payload.kb_id or x_kb_id or "").strip()
    api_key_id = (payload.api_key_id or x_api_key_id or "").strip() or None

    if not workspace_id or not kb_id:
        raise HTTPException(
            status_code=400,
            detail={"code": "MISSING_SCOPE", "error": "workspace_id and kb_id are required."},
        )

    embedding_registry = getattr(request.app.state, "embedding_catalog", None)

    try:
        ctx = await load_rag_context(
            workspace_id=workspace_id,
            kb_id=kb_id,
            reranker_override=payload.reranker,
            require_chat_llm=False,
            embedding_registry=embedding_registry,
        )
    except PipelineInputError as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail={"code": exc.code, "error": exc.message},
        ) from exc

    kb = ctx.kb
    retrieval_cfg = dict(kb.get("retrieval_config") or {})
    if payload.top_k is not None:
        retrieval_cfg["top_k"] = payload.top_k
    if payload.min_similarity is not None:
        retrieval_cfg["min_similarity"] = payload.min_similarity
    if payload.vector_weight is not None:
        retrieval_cfg["vector_weight"] = payload.vector_weight
    if payload.fts_weight is not None:
        retrieval_cfg["fts_weight"] = payload.fts_weight
    if payload.rrf_k is not None:
        retrieval_cfg["rrf_k"] = payload.rrf_k
    if payload.reranker is not None:
        retrieval_cfg["reranker"] = payload.reranker.strip().lower()

    vector_store = getattr(request.app.state, "vector_store", None) or PgVectorStore()
    embedder = getattr(request.app.state, "embedder", None) or EmbeddingRouter()
    reranker_registry = (
        getattr(request.app.state, "reranker_registry", None) or default_reranker_registry
    )
    pipeline = getattr(request.app.state, "retrieval_pipeline", None) or build_retrieval_pipeline()

    initial_state = ContextState(
        workspace_id=workspace_id,
        kb_id=kb_id,
        kb_name=str(kb.get("name") or ""),
        company_name=ctx.company_name,
        index_version=int(kb["active_index_version"]),
        embedding_model_id=str(kb["embedding_model_id"]),
        embedding_dim=int(kb["embedding_dim"]),
        embedding_connection_id=(
            str(kb["embedding_connection_id"]) if kb.get("embedding_connection_id") else None
        ),
        mode="retrieve",
        query=payload.query,
        metadata_filter=payload.metadata_filter,
        retrieval_config=retrieval_cfg,
        guardrail_config=dict(kb.get("guardrail_config") or {}),
    )
    runtime = PipelineRuntime(
        vector_store=vector_store,
        embedder=embedder,
        reranker_registry=reranker_registry,
        embedding_spec=ctx.embedding_spec,
        embedding_api_key=ctx.embedding_api_key,
        embedding_base_url=ctx.embedding_base_url,
        embedding_auth_header_name=ctx.embedding_auth_header_name,
        embedding_auth_header_prefix=ctx.embedding_auth_header_prefix,
        embedding_custom_headers=ctx.embedding_custom_headers,
        reranker_api_key=ctx.reranker_api_key,
        reranker_model_id=ctx.reranker_model_id,
        reranker_base_url=ctx.reranker_base_url,
    )

    try:
        final_state = await pipeline.execute(initial_state, runtime)
    except PipelineInputError as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail={"code": exc.code, "error": exc.message},
        ) from exc
    except KeyError as exc:
        raise HTTPException(
            status_code=400,
            detail={"code": "INVALID_RERANKER", "error": str(exc)},
        ) from exc
    except LLMProviderError as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail={"code": exc.code, "error": exc.message},
        ) from exc

    await record_usage_event(
        workspace_id=workspace_id,
        kb_id=kb_id,
        event_type="retrieve",
        api_key_id=api_key_id,
        provider=ctx.embedding_spec.provider,
        model_id=ctx.embedding_spec.model_name,
        input_tokens=0,
        output_tokens=0,
        latency_ms=final_state.latency_ms,
    )

    return RetrieveResponse(
        kb_id=kb_id,
        index_version=final_state.index_version,
        query=final_state.query,
        abstained=final_state.abstained,
        abstention_reason=final_state.abstention_reason,
        chunks=final_state.selected_chunks,
        citations=final_state.citations,
        latency_ms=final_state.latency_ms,
        reranker=str(retrieval_cfg.get("reranker") or "none"),
    )
