"""Thin FastAPI router for Managed Full-RAG Chat (resumable SSE and JSON modes)."""

from __future__ import annotations

import asyncio
import logging
import uuid
from typing import Any, Dict, List, Optional
from urllib.parse import unquote

from fastapi import APIRouter, Header, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field

from core.queue_manager import queue_manager
from schemas.contracts import (
    AnalyticsStreamEvent,
    CitationItem,
    ContextState,
    ErrorStreamEvent,
    JobStreamEvent,
    MultiKbChatRequest,
    RagAnalytics,
    RagStreamEvent,
)
from services import memory as session_memory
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
    build_chat_pipeline,
)
from services.ports.llm import LLMProviderError
from services.rag_context_loader import (
    ResolvedRagContext,
    is_guardrail_blocked,
    load_multi_kb_contexts,
    load_rag_context,
    record_usage_event,
    resolve_end_user_attribution,
    sanitize_trace_query_preview,
)
from services.stream_jobs import StreamJob, stream_jobs

logger = logging.getLogger(__name__)

SSE_HEADERS = {"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"}

router = APIRouter(tags=["chat"])


class ChatHistoryTurn(BaseModel):
    """Single optional client-supplied conversation turn."""

    role: str
    content: str


class ChatRequest(BaseModel):
    """Input payload for POST /chat (SSE or JSON mode)."""

    model_config = ConfigDict(extra="ignore")

    workspace_id: Optional[str] = None
    kb_id: Optional[str] = None
    query: str = Field(..., min_length=1)
    session_id: Optional[str] = None
    llm_connection_id: Optional[str] = None
    stream: bool = True
    include_citations: bool = True
    metadata_filter: Optional[Dict[str, Any]] = None
    acl_groups: Optional[List[str]] = Field(default=None, max_length=64)
    profiles: Optional[List[str]] = Field(default=None, max_length=16)
    bypass_cache: bool = False
    history: List[ChatHistoryTurn] = Field(default_factory=list)
    user_context: Optional[str] = Field(default=None, max_length=1500)
    api_key_id: Optional[str] = None


class ChatJsonResponse(BaseModel):
    """JSON payload returned when POST /chat is invoked with stream=false."""

    answer: str
    citations: List[CitationItem]
    rag_analytics: RagAnalytics
    session_id: Optional[str] = None


def _build_analytics(state: ContextState) -> RagAnalytics:
    reranker_name = str((state.retrieval_config or {}).get("reranker") or "none")
    return RagAnalytics(
        latency_ms=state.latency_ms,
        input_tokens=state.input_tokens,
        output_tokens=state.output_tokens,
        grounding_score=state.grounding_score,
        grounding_status=state.grounding_status,
        grounding_verdicts=state.grounding_verdicts,
        provider=state.provider,
        model_id=state.model_id,
        reranker=reranker_name,
        failover_used=state.failover_used,
        pii_redacted=bool(state.redacted_entities),
        abstained=state.abstained,
        abstention_reason=state.abstention_reason,
        stage_timings_ms=dict(state.stage_timings_ms or {}),
        cache_hit=bool(state.cache_hit),
        rewritten_query=state.rewritten_query,
        expanded_queries=list(state.expanded_queries or []),
        queried_kb_ids=list(state.queried_kb_ids or ([state.kb_id] if state.kb_id else [])),
        queue_wait_ms=state.queue_wait_ms,
        ttft_ms=state.ttft_ms,
    )


def _build_initial_state(
    *,
    payload: ChatRequest,
    workspace_id: str,
    kb_id: str,
    ctx: ResolvedRagContext,
    acl_groups: Optional[List[str]] = None,
) -> ContextState:
    kb = ctx.kb
    r_cfg = dict(kb.get("retrieval_config") or {})
    return ContextState(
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
        session_id=payload.session_id,
        mode="chat",
        query=payload.query,
        metadata_filter=payload.metadata_filter,
        acl_groups=acl_groups,
        profiles=payload.profiles,
        bypass_cache=bool(payload.bypass_cache or payload.profiles),
        exclude_expired_documents=bool(r_cfg.get("exclude_expired_documents", True)),
        user_context=payload.user_context,
        system_prompt=str(kb.get("system_prompt") or ""),
        retrieval_config=r_cfg,
        prompt_config=dict(kb.get("prompt_config") or {}),
        generation_config=dict(kb.get("generation_config") or {}),
        guardrail_config=dict(kb.get("guardrail_config") or {}),
        include_citations=payload.include_citations,
        queried_kb_ids=[kb_id],
    )


def _build_runtime(
    *,
    request: Request,
    ctx: ResolvedRagContext,
    payload: ChatRequest,
    user_id: str,
    user_name: str,
    user_email: str,
    acl_groups: Optional[List[str]] = None,
    emit: Any = None,
) -> PipelineRuntime:
    vector_store = getattr(request.app.state, "vector_store", None) or PgVectorStore()
    semantic_cache = getattr(request.app.state, "semantic_cache", None)
    embedder = getattr(request.app.state, "embedder", None) or EmbeddingRouter()
    reranker_registry = (
        getattr(request.app.state, "reranker_registry", None) or default_reranker_registry
    )

    async def load_session_ctx(
        ws_id: str,
        kb_id: str,
        sess_id: Optional[str],
        max_turns: int,
        uid: Optional[str],
    ) -> tuple[List[Dict[str, str]], Optional[str]]:
        return await session_memory.load_session_context(
            workspace_id=ws_id,
            kb_id=kb_id,
            session_id=sess_id,
            max_turns=max_turns,
            user_id=uid,
        )

    return PipelineRuntime(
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
        acl_groups=acl_groups,
        queried_kb_ids=[str(ctx.kb["id"])],
        profiles=list(getattr(ctx, "profiles", []) or []),
        rewrite_llm=ctx.rewrite_llm,
        primary_llm=ctx.primary_llm,
        fallback_llm=ctx.fallback_llm,
        queue_manager=queue_manager,
        session_context_loader=load_session_ctx,
        emit=emit,
        user_id=user_id,
        user_name=user_name,
        user_email=user_email,
        client_history=[{"role": h.role, "content": h.content} for h in payload.history],
    )


async def _persist_completion_side_effects(
    *,
    workspace_id: str,
    kb_id: str,
    session_id: Optional[str],
    user_id: str,
    user_name: str = "",
    user_email: str = "",
    api_key_id: Optional[str],
    final_state: ContextState,
    analytics: RagAnalytics,
) -> None:
    if session_id and final_state.generated_text.strip():
        try:
            await session_memory.save_assistant_message(
                workspace_id=workspace_id,
                kb_id=kb_id,
                session_id=session_id,
                content=final_state.generated_text,
                citations=[c.model_dump() for c in final_state.citations],
                rag_analytics=analytics.model_dump(),
                user_id=user_id if user_id not in ("", "anon") else None,
            )
        except Exception as exc:
            logger.warning("Failed to persist assistant chat message: %s", exc)

    end_user_id, end_user_name, end_user_email = resolve_end_user_attribution(
        api_key_id=api_key_id,
        user_id=user_id,
        user_name=user_name,
        user_email=user_email,
    )
    await record_usage_event(
        workspace_id=workspace_id,
        kb_id=kb_id,
        event_type="chat_completion",
        api_key_id=api_key_id,
        provider=analytics.provider,
        model_id=analytics.model_id,
        input_tokens=analytics.input_tokens,
        output_tokens=analytics.output_tokens,
        latency_ms=analytics.latency_ms,
        grounding_score=analytics.grounding_score,
        stage_timings_ms=analytics.stage_timings_ms,
        cache_hit=analytics.cache_hit,
        queried_kb_ids=analytics.queried_kb_ids,
        query_preview=final_state.sanitized_query or final_state.query,
        response_preview=final_state.generated_text,
        abstained=final_state.abstained,
        guardrail_blocked=is_guardrail_blocked(final_state.abstention_reason),
        abstention_reason=final_state.abstention_reason,
        session_id=session_id,
        user_id=user_id,
        end_user_id=end_user_id,
        end_user_name=end_user_name,
        end_user_email=end_user_email,
        citations_count=len(final_state.citations),
    )


async def _record_chat_error_trace(
    *,
    workspace_id: str,
    kb_id: str,
    api_key_id: Optional[str],
    query: str,
    error_code: str,
    session_id: Optional[str],
    user_id: Optional[str],
    user_name: str = "",
    user_email: str = "",
    queried_kb_ids: Optional[List[str]] = None,
    guardrail_config: Optional[Dict[str, Any]] = None,
) -> None:
    end_user_id, end_user_name, end_user_email = resolve_end_user_attribution(
        api_key_id=api_key_id,
        user_id=user_id,
        user_name=user_name,
        user_email=user_email,
    )
    await record_usage_event(
        workspace_id=workspace_id,
        kb_id=kb_id,
        event_type="chat_completion",
        api_key_id=api_key_id,
        queried_kb_ids=queried_kb_ids or [kb_id],
        query_preview=sanitize_trace_query_preview(query, guardrail_config),
        error_code=error_code,
        session_id=session_id,
        user_id=user_id,
        end_user_id=end_user_id,
        end_user_name=end_user_name,
        end_user_email=end_user_email,
    )


async def _run_streaming_job(
    *,
    job: StreamJob,
    pipeline: Any,
    initial_state: ContextState,
    runtime: PipelineRuntime,
    workspace_id: str,
    kb_id: str,
    session_id: Optional[str],
    user_id: str,
    api_key_id: Optional[str],
) -> None:
    try:
        if session_id:
            await session_memory.save_user_message(
                workspace_id=workspace_id,
                kb_id=kb_id,
                session_id=session_id,
                content=initial_state.query,
                user_id=user_id if user_id not in ("", "anon") else None,
            )

        final_state = await pipeline.execute(initial_state, runtime)
        analytics = _build_analytics(final_state)
        await job.publish_event(AnalyticsStreamEvent(data=analytics).model_dump())

        await _persist_completion_side_effects(
            workspace_id=workspace_id,
            kb_id=kb_id,
            session_id=session_id,
            user_id=user_id,
            user_name=runtime.user_name,
            user_email=runtime.user_email,
            api_key_id=api_key_id,
            final_state=final_state,
            analytics=analytics,
        )
        await job.finish("completed")
    except asyncio.CancelledError:
        await job.finish("cancelled")
        raise
    except PipelineInputError as exc:
        await _record_chat_error_trace(
            workspace_id=workspace_id,
            kb_id=kb_id,
            api_key_id=api_key_id,
            query=initial_state.sanitized_query or initial_state.query,
            error_code=exc.code,
            session_id=session_id,
            user_id=user_id,
            user_name=runtime.user_name,
            user_email=runtime.user_email,
            queried_kb_ids=[kb_id],
            guardrail_config=initial_state.guardrail_config,
        )
        await job.publish_event(ErrorStreamEvent(code=exc.code, message=exc.message).model_dump())
        await job.finish("error")
    except LLMProviderError as exc:
        await _record_chat_error_trace(
            workspace_id=workspace_id,
            kb_id=kb_id,
            api_key_id=api_key_id,
            query=initial_state.sanitized_query or initial_state.query,
            error_code=exc.code,
            session_id=session_id,
            user_id=user_id,
            user_name=runtime.user_name,
            user_email=runtime.user_email,
            queried_kb_ids=[kb_id],
            guardrail_config=initial_state.guardrail_config,
        )
        await job.publish_event(ErrorStreamEvent(code=exc.code, message=exc.message).model_dump())
        await job.finish("error")
    except KeyError as exc:
        await _record_chat_error_trace(
            workspace_id=workspace_id,
            kb_id=kb_id,
            api_key_id=api_key_id,
            query=initial_state.sanitized_query or initial_state.query,
            error_code="INVALID_RERANKER",
            session_id=session_id,
            user_id=user_id,
            user_name=runtime.user_name,
            user_email=runtime.user_email,
            queried_kb_ids=[kb_id],
            guardrail_config=initial_state.guardrail_config,
        )
        await job.publish_event(
            ErrorStreamEvent(code="INVALID_RERANKER", message=str(exc)).model_dump()
        )
        await job.finish("error")
    except Exception as exc:
        logger.exception("Unhandled error in RAG chat stream job %s: %s", job.job_id, exc)
        await _record_chat_error_trace(
            workspace_id=workspace_id,
            kb_id=kb_id,
            api_key_id=api_key_id,
            query=initial_state.sanitized_query or initial_state.query,
            error_code="INTERNAL_PIPELINE_ERROR",
            session_id=session_id,
            user_id=user_id,
            user_name=runtime.user_name,
            user_email=runtime.user_email,
            queried_kb_ids=[kb_id],
            guardrail_config=initial_state.guardrail_config,
        )
        await job.publish_event(
            ErrorStreamEvent(
                code="INTERNAL_PIPELINE_ERROR",
                message="The RAG pipeline encountered an unexpected error. Please try again.",
            ).model_dump()
        )
        await job.finish("error")


@router.post("/chat")
async def chat_completion(
    payload: ChatRequest,
    request: Request,
    x_workspace_id: Optional[str] = Header(default=None, alias="x-workspace-id"),
    x_kb_id: Optional[str] = Header(default=None, alias="x-kb-id"),
    x_llm_connection_id: Optional[str] = Header(default=None, alias="x-llm-connection-id"),
    x_user_id: str = Header(default="anon", alias="x-user-id"),
    x_user_name: str = Header(default="", alias="x-user-name"),
    x_user_email: str = Header(default="", alias="x-user-email"),
    x_api_key_id: Optional[str] = Header(default=None, alias="x-api-key-id"),
    x_cancel_on_disconnect: Optional[str] = Header(default=None, alias="x-cancel-on-disconnect"),
) -> Any:
    """Execute Managed Full-RAG Chat in resumable SSE mode (default) or JSON mode."""
    workspace_id = (payload.workspace_id or x_workspace_id or "").strip()
    kb_id = (payload.kb_id or x_kb_id or "").strip()
    llm_conn_id = (payload.llm_connection_id or x_llm_connection_id or "").strip() or None
    api_key_id = (payload.api_key_id or x_api_key_id or "").strip() or None
    decoded_name = unquote(x_user_name) if x_user_name else ""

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
    llm_factory = getattr(request.app.state, "llm_factory", None)

    try:
        ctx = await load_rag_context(
            workspace_id=workspace_id,
            kb_id=kb_id,
            llm_connection_id=llm_conn_id,
            require_chat_llm=True,
            embedding_registry=embedding_registry,
            llm_factory=llm_factory,
        )
    except PipelineInputError as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail={"code": exc.code, "error": exc.message},
        ) from exc

    pipeline = getattr(request.app.state, "chat_pipeline", None) or build_chat_pipeline()
    initial_state = _build_initial_state(
        payload=payload,
        workspace_id=workspace_id,
        kb_id=kb_id,
        ctx=ctx,
        acl_groups=validated_acl,
    )

    if not payload.stream:
        if payload.session_id:
            await session_memory.save_user_message(
                workspace_id=workspace_id,
                kb_id=kb_id,
                session_id=payload.session_id,
                content=initial_state.query,
                user_id=x_user_id if x_user_id not in ("", "anon") else None,
            )
        runtime = _build_runtime(
            request=request,
            ctx=ctx,
            payload=payload,
            user_id=x_user_id,
            user_name=decoded_name,
            user_email=x_user_email,
            acl_groups=validated_acl,
        )
        try:
            final_state = await pipeline.execute(initial_state, runtime)
        except PipelineInputError as exc:
            await _record_chat_error_trace(
                workspace_id=workspace_id,
                kb_id=kb_id,
                api_key_id=api_key_id,
                query=initial_state.sanitized_query or initial_state.query,
                error_code=exc.code,
                session_id=payload.session_id,
                user_id=x_user_id,
                user_name=decoded_name,
                user_email=x_user_email,
                queried_kb_ids=[kb_id],
                guardrail_config=initial_state.guardrail_config,
            )
            raise HTTPException(
                status_code=exc.status_code,
                detail={"code": exc.code, "error": exc.message},
            ) from exc
        except LLMProviderError as exc:
            await _record_chat_error_trace(
                workspace_id=workspace_id,
                kb_id=kb_id,
                api_key_id=api_key_id,
                query=initial_state.sanitized_query or initial_state.query,
                error_code=exc.code,
                session_id=payload.session_id,
                user_id=x_user_id,
                user_name=decoded_name,
                user_email=x_user_email,
                queried_kb_ids=[kb_id],
                guardrail_config=initial_state.guardrail_config,
            )
            raise HTTPException(
                status_code=exc.status_code,
                detail={"code": exc.code, "error": exc.message},
            ) from exc
        except KeyError as exc:
            await _record_chat_error_trace(
                workspace_id=workspace_id,
                kb_id=kb_id,
                api_key_id=api_key_id,
                query=initial_state.sanitized_query or initial_state.query,
                error_code="INVALID_RERANKER",
                session_id=payload.session_id,
                user_id=x_user_id,
                user_name=decoded_name,
                user_email=x_user_email,
                queried_kb_ids=[kb_id],
                guardrail_config=initial_state.guardrail_config,
            )
            raise HTTPException(
                status_code=400,
                detail={"code": "INVALID_RERANKER", "error": str(exc)},
            ) from exc

        analytics = _build_analytics(final_state)
        await _persist_completion_side_effects(
            workspace_id=workspace_id,
            kb_id=kb_id,
            session_id=payload.session_id,
            user_id=x_user_id,
            user_name=decoded_name,
            user_email=x_user_email,
            api_key_id=api_key_id,
            final_state=final_state,
            analytics=analytics,
        )
        citation_style = str((ctx.kb.get("prompt_config") or {}).get("citation_style") or "")
        out_citations = (
            final_state.citations
            if payload.include_citations and citation_style.lower() != "hidden"
            else []
        )
        return ChatJsonResponse(
            answer=final_state.generated_text,
            citations=out_citations,
            rag_analytics=analytics,
            session_id=payload.session_id,
        )

    is_ephemeral = not bool((payload.session_id or "").strip())
    explicit_cancel = (x_cancel_on_disconnect or "").strip().lower() in ("1", "true", "yes")
    cancel_on_disconnect = is_ephemeral or explicit_cancel

    session_key = (payload.session_id or "").strip() or f"ephemeral_{uuid.uuid4().hex}"
    job = stream_jobs.create(
        session_key,
        x_user_id or "anon",
        workspace_id=workspace_id,
        cancel_on_disconnect=cancel_on_disconnect,
    )
    await job.publish_event(JobStreamEvent(job_id=job.job_id).model_dump())

    async def emit_to_job(event: RagStreamEvent) -> None:
        await job.publish_event(event.model_dump())

    runtime = _build_runtime(
        request=request,
        ctx=ctx,
        payload=payload,
        user_id=x_user_id,
        user_name=decoded_name,
        user_email=x_user_email,
        acl_groups=validated_acl,
        emit=emit_to_job,
    )
    job.task = asyncio.create_task(
        _run_streaming_job(
            job=job,
            pipeline=pipeline,
            initial_state=initial_state,
            runtime=runtime,
            workspace_id=workspace_id,
            kb_id=kb_id,
            session_id=payload.session_id,
            user_id=x_user_id,
            api_key_id=api_key_id,
        ),
        name=f"rag-chat-{job.job_id}",
    )

    return StreamingResponse(
        job.subscribe(after=-1),
        media_type="text/event-stream",
        headers=SSE_HEADERS,
    )


async def _run_multi_streaming_job(
    *,
    job: StreamJob,
    coordinator: FederatedRetrievalCoordinator,
    contexts: List[ResolvedRagContext],
    payload: MultiKbChatRequest,
    vector_store: Any,
    embedder: Any,
    reranker_registry: Any,
    acl_groups: Optional[List[str]],
    workspace_id: str,
    lead_kb_id: str,
    user_id: str,
    user_name: str,
    user_email: str,
    api_key_id: Optional[str],
    emit_to_job: Any,
) -> None:
    try:
        if payload.session_id:
            await session_memory.save_user_message(
                workspace_id=workspace_id,
                kb_id=lead_kb_id,
                session_id=payload.session_id,
                content=payload.query,
                user_id=user_id if user_id not in ("", "anon") else None,
            )

        async def load_session_ctx(
            ws_id: str,
            kb_id: str,
            sess_id: Optional[str],
            max_turns: int,
            uid: Optional[str],
        ) -> tuple[List[Dict[str, str]], Optional[str]]:
            return await session_memory.load_session_context(
                workspace_id=ws_id,
                kb_id=kb_id,
                session_id=sess_id,
                max_turns=max_turns,
                user_id=uid,
            )

        final_state = await coordinator.execute(
            contexts=contexts,
            query=payload.query,
            mode="chat",
            vector_store=vector_store,
            embedder=embedder,
            reranker_registry=reranker_registry,
            metadata_filter=payload.metadata_filter,
            kb_filters=payload.kb_filters,
            acl_groups=acl_groups,
            include_citations=payload.include_citations,
            session_id=payload.session_id,
            client_history=list(payload.history or []),
            user_context=payload.user_context,
            queue_manager=queue_manager,
            session_context_loader=load_session_ctx,
            user_id=user_id,
            user_name=user_name,
            user_email=user_email,
            emit=emit_to_job,
        )
        analytics = _build_analytics(final_state)
        await job.publish_event(AnalyticsStreamEvent(data=analytics).model_dump())
        await _persist_completion_side_effects(
            workspace_id=workspace_id,
            kb_id=lead_kb_id,
            session_id=payload.session_id,
            user_id=user_id,
            user_name=user_name,
            user_email=user_email,
            api_key_id=api_key_id,
            final_state=final_state,
            analytics=analytics,
        )
        await job.finish("completed")
    except asyncio.CancelledError:
        await job.finish("cancelled")
        raise
    except PipelineInputError as exc:
        await _record_chat_error_trace(
            workspace_id=workspace_id,
            kb_id=lead_kb_id,
            api_key_id=api_key_id,
            query=payload.query,
            error_code=exc.code,
            session_id=payload.session_id,
            user_id=user_id,
            user_name=user_name,
            user_email=user_email,
            queried_kb_ids=[str(c.kb["id"]) for c in contexts],
            guardrail_config=contexts[0].kb.get("guardrail_config") if contexts else None,
        )
        await job.publish_event(ErrorStreamEvent(code=exc.code, message=exc.message).model_dump())
        await job.finish("error")
    except LLMProviderError as exc:
        await _record_chat_error_trace(
            workspace_id=workspace_id,
            kb_id=lead_kb_id,
            api_key_id=api_key_id,
            query=payload.query,
            error_code=exc.code,
            session_id=payload.session_id,
            user_id=user_id,
            user_name=user_name,
            user_email=user_email,
            queried_kb_ids=[str(c.kb["id"]) for c in contexts],
            guardrail_config=contexts[0].kb.get("guardrail_config") if contexts else None,
        )
        await job.publish_event(ErrorStreamEvent(code=exc.code, message=exc.message).model_dump())
        await job.finish("error")
    except KeyError as exc:
        await _record_chat_error_trace(
            workspace_id=workspace_id,
            kb_id=lead_kb_id,
            api_key_id=api_key_id,
            query=payload.query,
            error_code="INVALID_RERANKER",
            session_id=payload.session_id,
            user_id=user_id,
            user_name=user_name,
            user_email=user_email,
            queried_kb_ids=[str(c.kb["id"]) for c in contexts],
            guardrail_config=contexts[0].kb.get("guardrail_config") if contexts else None,
        )
        await job.publish_event(
            ErrorStreamEvent(code="INVALID_RERANKER", message=str(exc)).model_dump()
        )
        await job.finish("error")
    except Exception as exc:
        logger.exception("Unhandled error in multi-KB chat stream job %s: %s", job.job_id, exc)
        await _record_chat_error_trace(
            workspace_id=workspace_id,
            kb_id=lead_kb_id,
            api_key_id=api_key_id,
            query=payload.query,
            error_code="INTERNAL_PIPELINE_ERROR",
            session_id=payload.session_id,
            user_id=user_id,
            user_name=user_name,
            user_email=user_email,
            queried_kb_ids=[str(c.kb["id"]) for c in contexts],
            guardrail_config=contexts[0].kb.get("guardrail_config") if contexts else None,
        )
        await job.publish_event(
            ErrorStreamEvent(
                code="INTERNAL_PIPELINE_ERROR",
                message="The RAG pipeline encountered an unexpected error. Please try again.",
            ).model_dump()
        )
        await job.finish("error")


@router.post("/chat/multi")
async def chat_multi_kb(
    payload: MultiKbChatRequest,
    request: Request,
    x_workspace_id: Optional[str] = Header(default=None, alias="x-workspace-id"),
    x_llm_connection_id: Optional[str] = Header(default=None, alias="x-llm-connection-id"),
    x_user_id: str = Header(default="anon", alias="x-user-id"),
    x_user_name: str = Header(default="", alias="x-user-name"),
    x_user_email: str = Header(default="", alias="x-user-email"),
    x_api_key_id: Optional[str] = Header(default=None, alias="x-api-key-id"),
    x_cancel_on_disconnect: Optional[str] = Header(default=None, alias="x-cancel-on-disconnect"),
) -> Any:
    """Execute federated multi-KB chat across up to 8 KBs in SSE or JSON mode."""
    workspace_id = (payload.workspace_id or x_workspace_id or "").strip()
    llm_conn_id = (payload.llm_connection_id or x_llm_connection_id or "").strip() or None
    api_key_id = (payload.api_key_id or x_api_key_id or "").strip() or None
    decoded_name = unquote(x_user_name) if x_user_name else ""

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
            llm_connection_id=llm_conn_id,
            require_chat_llm=True,
            embedding_registry=getattr(request.app.state, "embedding_catalog", None),
            llm_factory=getattr(request.app.state, "llm_factory", None),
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

    lead_ctx = contexts[0]
    lead_kb_id = str(lead_ctx.kb["id"])
    vector_store = getattr(request.app.state, "vector_store", None) or PgVectorStore()
    embedder = getattr(request.app.state, "embedder", None) or EmbeddingRouter()
    reranker_registry = (
        getattr(request.app.state, "reranker_registry", None) or default_reranker_registry
    )
    coordinator = FederatedRetrievalCoordinator()

    if not payload.stream:
        if payload.session_id:
            await session_memory.save_user_message(
                workspace_id=workspace_id,
                kb_id=lead_kb_id,
                session_id=payload.session_id,
                content=payload.query,
                user_id=x_user_id if x_user_id not in ("", "anon") else None,
            )

        async def load_session_ctx_json(
            ws_id: str,
            kb_id: str,
            sess_id: Optional[str],
            max_turns: int,
            uid: Optional[str],
        ) -> tuple[List[Dict[str, str]], Optional[str]]:
            return await session_memory.load_session_context(
                workspace_id=ws_id,
                kb_id=kb_id,
                session_id=sess_id,
                max_turns=max_turns,
                user_id=uid,
            )

        all_kb_ids = [str(c.kb["id"]) for c in contexts]
        try:
            final_state = await coordinator.execute(
                contexts=contexts,
                query=payload.query,
                mode="chat",
                vector_store=vector_store,
                embedder=embedder,
                reranker_registry=reranker_registry,
                metadata_filter=payload.metadata_filter,
                kb_filters=payload.kb_filters,
                acl_groups=validated_acl,
                include_citations=payload.include_citations,
                session_id=payload.session_id,
                client_history=list(payload.history or []),
                user_context=payload.user_context,
                queue_manager=queue_manager,
                session_context_loader=load_session_ctx_json,
                user_id=x_user_id,
                user_name=decoded_name,
                user_email=x_user_email,
            )
        except PipelineInputError as exc:
            await _record_chat_error_trace(
                workspace_id=workspace_id,
                kb_id=lead_kb_id,
                api_key_id=api_key_id,
                query=payload.query,
                error_code=exc.code,
                session_id=payload.session_id,
                user_id=x_user_id,
                user_name=decoded_name,
                user_email=x_user_email,
                queried_kb_ids=all_kb_ids,
                guardrail_config=lead_ctx.kb.get("guardrail_config"),
            )
            raise HTTPException(
                status_code=exc.status_code,
                detail={"code": exc.code, "error": exc.message},
            ) from exc
        except LLMProviderError as exc:
            await _record_chat_error_trace(
                workspace_id=workspace_id,
                kb_id=lead_kb_id,
                api_key_id=api_key_id,
                query=payload.query,
                error_code=exc.code,
                session_id=payload.session_id,
                user_id=x_user_id,
                user_name=decoded_name,
                user_email=x_user_email,
                queried_kb_ids=all_kb_ids,
                guardrail_config=lead_ctx.kb.get("guardrail_config"),
            )
            raise HTTPException(
                status_code=exc.status_code,
                detail={"code": exc.code, "error": exc.message},
            ) from exc
        except KeyError as exc:
            await _record_chat_error_trace(
                workspace_id=workspace_id,
                kb_id=lead_kb_id,
                api_key_id=api_key_id,
                query=payload.query,
                error_code="INVALID_RERANKER",
                session_id=payload.session_id,
                user_id=x_user_id,
                user_name=decoded_name,
                user_email=x_user_email,
                queried_kb_ids=all_kb_ids,
                guardrail_config=lead_ctx.kb.get("guardrail_config"),
            )
            raise HTTPException(
                status_code=400,
                detail={"code": "INVALID_RERANKER", "error": str(exc)},
            ) from exc

        analytics = _build_analytics(final_state)
        await _persist_completion_side_effects(
            workspace_id=workspace_id,
            kb_id=lead_kb_id,
            session_id=payload.session_id,
            user_id=x_user_id,
            user_name=decoded_name,
            user_email=x_user_email,
            api_key_id=api_key_id,
            final_state=final_state,
            analytics=analytics,
        )
        citation_style = str((lead_ctx.kb.get("prompt_config") or {}).get("citation_style") or "")
        out_citations = (
            final_state.citations
            if payload.include_citations and citation_style.lower() != "hidden"
            else []
        )
        return ChatJsonResponse(
            answer=final_state.generated_text,
            citations=out_citations,
            rag_analytics=analytics,
            session_id=payload.session_id,
        )

    is_ephemeral = not bool((payload.session_id or "").strip())
    explicit_cancel = (x_cancel_on_disconnect or "").strip().lower() in ("1", "true", "yes")
    cancel_on_disconnect = is_ephemeral or explicit_cancel
    session_key = (payload.session_id or "").strip() or f"ephemeral_{uuid.uuid4().hex}"
    job = stream_jobs.create(
        session_key,
        x_user_id or "anon",
        workspace_id=workspace_id,
        cancel_on_disconnect=cancel_on_disconnect,
    )
    await job.publish_event(JobStreamEvent(job_id=job.job_id).model_dump())

    async def emit_to_job(event: RagStreamEvent) -> None:
        await job.publish_event(event.model_dump())

    job.task = asyncio.create_task(
        _run_multi_streaming_job(
            job=job,
            coordinator=coordinator,
            contexts=contexts,
            payload=payload,
            vector_store=vector_store,
            embedder=embedder,
            reranker_registry=reranker_registry,
            acl_groups=validated_acl,
            workspace_id=workspace_id,
            lead_kb_id=lead_kb_id,
            user_id=x_user_id,
            user_name=decoded_name,
            user_email=x_user_email,
            api_key_id=api_key_id,
            emit_to_job=emit_to_job,
        ),
        name=f"rag-multi-chat-{job.job_id}",
    )

    return StreamingResponse(
        job.subscribe(after=-1),
        media_type="text/event-stream",
        headers=SSE_HEADERS,
    )
