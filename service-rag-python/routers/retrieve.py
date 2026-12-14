"""Thin FastAPI router for Managed Retrieval-Only RAG queries (POST /retrieve)."""

from __future__ import annotations

from typing import Any, Dict, List, Optional
from urllib.parse import unquote

from fastapi import APIRouter, Header, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from schemas.contracts import (
    CitationItem,
    ContextState,
    LexicalQueryMode,
    MultiKbRetrieveRequest,
    RetrievedChunk,
)
from services.adapters.embeddings.router import EmbeddingRouter
from services.adapters.pgvector_store import PgVectorStore
from services.adapters.rerankers import default_reranker_registry
from services.metadata_filter_dsl import (
    MetadataFilterError,
    normalize_and_validate_filter,
    validate_acl_groups,
)
from services.pipeline import (
    FederatedRetrievalCoordinator,
    PipelineInputError,
    PipelineRuntime,
    build_retrieval_pipeline,
)
from services.ports.llm import LLMProviderError
from services.rag_context_loader import (
    is_guardrail_blocked,
    load_multi_kb_contexts,
    load_rag_context,
    record_usage_event,
    resolve_end_user_attribution,
    sanitize_trace_query_preview,
)

router = APIRouter(tags=["retrieve"])


class RetrieveRequest(BaseModel):
    """Input payload for POST /retrieve."""

    model_config = ConfigDict(extra="ignore")

    workspace_id: Optional[str] = None
    kb_id: Optional[str] = None
    query: str = Field(..., min_length=1)
    top_k: Optional[int] = Field(default=None, ge=1, le=30)
    min_similarity: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    vector_weight: Optional[float] = Field(default=None, ge=0.0, le=5.0)
    fts_weight: Optional[float] = Field(default=None, ge=0.0, le=5.0)
    rrf_k: Optional[int] = Field(default=None, ge=1, le=200)
    lexical_query_mode: Optional[LexicalQueryMode] = None
    reranker: Optional[str] = None
    metadata_filter: Optional[Dict[str, Any]] = None
    acl_groups: Optional[List[str]] = Field(default=None, max_length=64)
    profiles: Optional[List[str]] = Field(default=None, max_length=16)
    bypass_cache: bool = False
    api_key_id: Optional[str] = None


class RetrieveResponse(BaseModel):
    """Typed output payload for POST /retrieve and POST /retrieve/multi."""

    kb_id: str
    index_version: int
    query: str
    abstained: bool
    abstention_reason: Optional[str] = None
    chunks: List[RetrievedChunk]
    citations: List[CitationItem]
    latency_ms: int
    reranker: str
    rewritten_query: Optional[str] = None
    expanded_queries: List[str] = Field(default_factory=list)
    cache_hit: bool = False
    stage_timings_ms: Dict[str, int] = Field(default_factory=dict)
    queried_kb_ids: List[str] = Field(default_factory=list)


@router.post("/retrieve", response_model=RetrieveResponse)
async def retrieve_chunks(
    payload: RetrieveRequest,
    request: Request,
    x_workspace_id: Optional[str] = Header(default=None, alias="x-workspace-id"),
    x_kb_id: Optional[str] = Header(default=None, alias="x-kb-id"),
    x_api_key_id: Optional[str] = Header(default=None, alias="x-api-key-id"),
    x_user_id: Optional[str] = Header(default=None, alias="x-user-id"),
    x_user_name: str = Header(default="", alias="x-user-name"),
    x_user_email: str = Header(default="", alias="x-user-email"),
) -> RetrieveResponse:
    """Execute the composable retrieval-only pipeline against a workspace Knowledge Base."""
    workspace_id = (payload.workspace_id or x_workspace_id or "").strip()
    kb_id = (payload.kb_id or x_kb_id or "").strip()
    api_key_id = (payload.api_key_id or x_api_key_id or "").strip() or None
    user_id = (x_user_id or "").strip() or None
    decoded_name = unquote(x_user_name) if x_user_name else ""
    end_user_id, end_user_name, end_user_email = resolve_end_user_attribution(
        api_key_id=api_key_id,
        user_id=user_id,
        user_name=decoded_name,
        user_email=x_user_email,
    )

    if not workspace_id or not kb_id:
        raise HTTPException(
            status_code=400,
            detail={"code": "MISSING_SCOPE", "error": "workspace_id and kb_id are required."},
        )

    try:
        normalize_and_validate_filter(payload.metadata_filter)
        validated_acl = validate_acl_groups(payload.acl_groups)
    except MetadataFilterError as exc:
        raise HTTPException(
            status_code=400,
            detail={"code": exc.code, "error": exc.message},
        ) from exc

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
    if payload.lexical_query_mode is not None:
        retrieval_cfg["lexical_query_mode"] = payload.lexical_query_mode
    if payload.reranker is not None:
        retrieval_cfg["reranker"] = payload.reranker.strip().lower()

    vector_store = getattr(request.app.state, "vector_store", None) or PgVectorStore()
    semantic_cache = getattr(request.app.state, "semantic_cache", None)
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
        acl_groups=validated_acl,
        profiles=payload.profiles,
        bypass_cache=bool(payload.bypass_cache or payload.profiles),
        exclude_expired_documents=bool(retrieval_cfg.get("exclude_expired_documents", True)),
        retrieval_config=retrieval_cfg,
        guardrail_config=dict(kb.get("guardrail_config") or {}),
        queried_kb_ids=[kb_id],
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
        semantic_cache=semantic_cache,
        bypass_cache=bool(payload.bypass_cache or payload.profiles),
        acl_groups=validated_acl,
        queried_kb_ids=[kb_id],
        profiles=list(getattr(ctx, "profiles", []) or []),
        rewrite_llm=ctx.rewrite_llm,
    )

    safe_error_query = sanitize_trace_query_preview(payload.query, kb.get("guardrail_config"))
    try:
        final_state = await pipeline.execute(initial_state, runtime)
    except PipelineInputError as exc:
        await record_usage_event(
            workspace_id=workspace_id,
            kb_id=kb_id,
            event_type="retrieve",
            api_key_id=api_key_id,
            provider=ctx.embedding_spec.provider,
            model_id=ctx.embedding_spec.model_name,
            queried_kb_ids=[kb_id],
            query_preview=safe_error_query,
            error_code=exc.code,
            user_id=user_id,
            end_user_id=end_user_id,
            end_user_name=end_user_name,
            end_user_email=end_user_email,
        )
        raise HTTPException(
            status_code=exc.status_code,
            detail={"code": exc.code, "error": exc.message},
        ) from exc
    except KeyError as exc:
        await record_usage_event(
            workspace_id=workspace_id,
            kb_id=kb_id,
            event_type="retrieve",
            api_key_id=api_key_id,
            provider=ctx.embedding_spec.provider,
            model_id=ctx.embedding_spec.model_name,
            queried_kb_ids=[kb_id],
            query_preview=safe_error_query,
            error_code="INVALID_RERANKER",
            user_id=user_id,
            end_user_id=end_user_id,
            end_user_name=end_user_name,
            end_user_email=end_user_email,
        )
        raise HTTPException(
            status_code=400,
            detail={"code": "INVALID_RERANKER", "error": str(exc)},
        ) from exc
    except LLMProviderError as exc:
        await record_usage_event(
            workspace_id=workspace_id,
            kb_id=kb_id,
            event_type="retrieve",
            api_key_id=api_key_id,
            provider=ctx.embedding_spec.provider,
            model_id=ctx.embedding_spec.model_name,
            queried_kb_ids=[kb_id],
            query_preview=safe_error_query,
            error_code=exc.code,
            user_id=user_id,
            end_user_id=end_user_id,
            end_user_name=end_user_name,
            end_user_email=end_user_email,
        )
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
        stage_timings_ms=final_state.stage_timings_ms,
        cache_hit=final_state.cache_hit,
        queried_kb_ids=[kb_id],
        query_preview=final_state.sanitized_query or final_state.query,
        abstained=final_state.abstained,
        guardrail_blocked=is_guardrail_blocked(final_state.abstention_reason),
        abstention_reason=final_state.abstention_reason,
        user_id=user_id,
        end_user_id=end_user_id,
        end_user_name=end_user_name,
        end_user_email=end_user_email,
        citations_count=len(final_state.citations),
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
        rewritten_query=final_state.rewritten_query,
        expanded_queries=final_state.expanded_queries,
        cache_hit=final_state.cache_hit,
        stage_timings_ms=final_state.stage_timings_ms,
        queried_kb_ids=[kb_id],
    )


@router.post("/retrieve/multi", response_model=RetrieveResponse)
async def retrieve_multi_kb(
    payload: MultiKbRetrieveRequest,
    request: Request,
    x_workspace_id: Optional[str] = Header(default=None, alias="x-workspace-id"),
    x_api_key_id: Optional[str] = Header(default=None, alias="x-api-key-id"),
    x_user_id: Optional[str] = Header(default=None, alias="x-user-id"),
    x_user_name: str = Header(default="", alias="x-user-name"),
    x_user_email: str = Header(default="", alias="x-user-email"),
) -> RetrieveResponse:
    """Execute federated hybrid retrieval across up to 8 Knowledge Bases in a workspace."""
    workspace_id = (payload.workspace_id or x_workspace_id or "").strip()
    api_key_id = (x_api_key_id or "").strip() or None
    user_id = (x_user_id or "").strip() or None
    decoded_name = unquote(x_user_name) if x_user_name else ""
    end_user_id, end_user_name, end_user_email = resolve_end_user_attribution(
        api_key_id=api_key_id,
        user_id=user_id,
        user_name=decoded_name,
        user_email=x_user_email,
    )
    if not workspace_id:
        raise HTTPException(
            status_code=400,
            detail={"code": "MISSING_SCOPE", "error": "workspace_id is required."},
        )

    try:
        normalize_and_validate_filter(payload.metadata_filter)
        for fk_expr in (payload.kb_filters or {}).values():
            if fk_expr is not None:
                normalize_and_validate_filter(fk_expr)
        validated_acl = validate_acl_groups(payload.acl_groups)
        contexts = await load_multi_kb_contexts(
            workspace_id=workspace_id,
            kb_ids=payload.kb_ids,
            require_chat_llm=False,
            embedding_registry=getattr(request.app.state, "embedding_catalog", None),
        )
    except MetadataFilterError as exc:
        raise HTTPException(
            status_code=400,
            detail={"code": exc.code, "error": exc.message},
        ) from exc
    except PipelineInputError as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail={"code": exc.code, "error": exc.message},
        ) from exc

    vector_store = getattr(request.app.state, "vector_store", None) or PgVectorStore()
    embedder = getattr(request.app.state, "embedder", None) or EmbeddingRouter()
    reranker_registry = (
        getattr(request.app.state, "reranker_registry", None) or default_reranker_registry
    )
    coordinator = FederatedRetrievalCoordinator()

    lead_ctx = contexts[0]
    lead_kb_id = str(lead_ctx.kb["id"])
    all_kb_ids = [str(c.kb["id"]) for c in contexts]
    safe_multi_query = sanitize_trace_query_preview(
        payload.query, lead_ctx.kb.get("guardrail_config")
    )

    try:
        final_state = await coordinator.execute(
            contexts=contexts,
            query=payload.query,
            mode="retrieve",
            vector_store=vector_store,
            embedder=embedder,
            reranker_registry=reranker_registry,
            top_k=payload.top_k,
            metadata_filter=payload.metadata_filter,
            kb_filters=payload.kb_filters,
            acl_groups=validated_acl,
        )
    except PipelineInputError as exc:
        await record_usage_event(
            workspace_id=workspace_id,
            kb_id=lead_kb_id,
            event_type="retrieve",
            api_key_id=api_key_id,
            provider=lead_ctx.embedding_spec.provider,
            model_id=lead_ctx.embedding_spec.model_name,
            queried_kb_ids=all_kb_ids,
            query_preview=safe_multi_query,
            error_code=exc.code,
            user_id=user_id,
            end_user_id=end_user_id,
            end_user_name=end_user_name,
            end_user_email=end_user_email,
        )
        raise HTTPException(
            status_code=exc.status_code,
            detail={"code": exc.code, "error": exc.message},
        ) from exc
    except LLMProviderError as exc:
        await record_usage_event(
            workspace_id=workspace_id,
            kb_id=lead_kb_id,
            event_type="retrieve",
            api_key_id=api_key_id,
            provider=lead_ctx.embedding_spec.provider,
            model_id=lead_ctx.embedding_spec.model_name,
            queried_kb_ids=all_kb_ids,
            query_preview=safe_multi_query,
            error_code=exc.code,
            user_id=user_id,
            end_user_id=end_user_id,
            end_user_name=end_user_name,
            end_user_email=end_user_email,
        )
        raise HTTPException(
            status_code=exc.status_code,
            detail={"code": exc.code, "error": exc.message},
        ) from exc
    except KeyError as exc:
        await record_usage_event(
            workspace_id=workspace_id,
            kb_id=lead_kb_id,
            event_type="retrieve",
            api_key_id=api_key_id,
            provider=lead_ctx.embedding_spec.provider,
            model_id=lead_ctx.embedding_spec.model_name,
            queried_kb_ids=all_kb_ids,
            query_preview=safe_multi_query,
            error_code="INVALID_RERANKER",
            user_id=user_id,
            end_user_id=end_user_id,
            end_user_name=end_user_name,
            end_user_email=end_user_email,
        )
        raise HTTPException(
            status_code=400,
            detail={"code": "INVALID_RERANKER", "error": str(exc)},
        ) from exc

    await record_usage_event(
        workspace_id=workspace_id,
        kb_id=lead_kb_id,
        event_type="retrieve",
        api_key_id=api_key_id,
        provider=lead_ctx.embedding_spec.provider,
        model_id=lead_ctx.embedding_spec.model_name,
        input_tokens=0,
        output_tokens=0,
        latency_ms=final_state.latency_ms,
        stage_timings_ms=final_state.stage_timings_ms,
        cache_hit=final_state.cache_hit,
        queried_kb_ids=final_state.queried_kb_ids,
        query_preview=final_state.sanitized_query or final_state.query,
        abstained=final_state.abstained,
        guardrail_blocked=is_guardrail_blocked(final_state.abstention_reason),
        abstention_reason=final_state.abstention_reason,
        user_id=user_id,
        end_user_id=end_user_id,
        end_user_name=end_user_name,
        end_user_email=end_user_email,
        citations_count=len(final_state.citations),
    )

    return RetrieveResponse(
        kb_id=lead_kb_id,
        index_version=final_state.index_version,
        query=final_state.query,
        abstained=final_state.abstained,
        abstention_reason=final_state.abstention_reason,
        chunks=final_state.selected_chunks,
        citations=final_state.citations,
        latency_ms=final_state.latency_ms,
        reranker=str((final_state.retrieval_config or {}).get("reranker") or "none"),
        rewritten_query=final_state.rewritten_query,
        expanded_queries=final_state.expanded_queries,
        cache_hit=final_state.cache_hit,
        stage_timings_ms=final_state.stage_timings_ms,
        queried_kb_ids=final_state.queried_kb_ids,
    )
