"""Federated multi-KB retrieval coordinator and cross-KB chat pipeline runner."""

from __future__ import annotations

import asyncio
import time
from typing import Any, Dict, List, Literal, Optional, Sequence, Tuple

from schemas.contracts import ContextState, RetrievedChunk, StatusStreamEvent
from services.metadata_filter_dsl import (
    MetadataFilterError,
    normalize_and_validate_filter,
    validate_acl_groups,
)
from services.pipeline.base import PipelineInputError, PipelineRuntime, RagPipeline
from services.pipeline.context_expand import ContextExpandAndDiversifyStage
from services.pipeline.prompt_builder import build_citations
from services.pipeline.query_rewrite import QueryRewriteStage, SessionLoadStage
from services.pipeline.stages import (
    ContextBudgetAndPromptStage,
    HybridSearchStage,
    InputGuardrailStage,
    LlmStreamStage,
    NliGroundingStage,
    PiiRedactionStage,
    RerankStage,
    _emit,
)
from services.ports.embedder import BaseEmbedder
from services.ports.reranker import RerankerRegistry
from services.ports.vector_store import BaseVectorStore
from services.rag_context_loader import ResolvedRagContext

MAX_FEDERATED_KBS = 8
_MAX_FANOUT_CONCURRENCY = 4


def _embed_group_key(ctx: ResolvedRagContext) -> Tuple[str, int, str]:
    kb = ctx.kb
    return (
        str(kb.get("embedding_model_id") or ctx.embedding_spec.id),
        int(kb.get("embedding_dim") or ctx.embedding_spec.dimensions),
        str(kb.get("embedding_connection_id") or ""),
    )


def _rank_normalize_rrf(
    per_kb_results: Sequence[Tuple[ResolvedRagContext, List[RetrievedChunk]]],
    *,
    rrf_k: int,
) -> List[RetrievedChunk]:
    scores: Dict[str, float] = {}
    best_by_id: Dict[str, RetrievedChunk] = {}

    for ctx, hits in per_kb_results:
        kb_id = str(ctx.kb["id"])
        kb_name = str(ctx.kb.get("name") or "")
        ver = int(ctx.kb.get("active_index_version") or 1)
        for rank, chunk in enumerate(hits, start=1):
            meta = dict(chunk.metadata or {})
            meta["kb_id"] = kb_id
            meta["kb_name"] = kb_name
            meta["index_version"] = ver
            annotated = chunk.model_copy(update={"metadata": meta})
            scores[chunk.chunk_id] = scores.get(chunk.chunk_id, 0.0) + (1.0 / (rrf_k + rank))
            existing = best_by_id.get(chunk.chunk_id)
            if existing is None or annotated.vector_similarity > existing.vector_similarity:
                best_by_id[chunk.chunk_id] = (
                    annotated
                    if existing is None
                    else annotated.model_copy(
                        update={
                            "exact_match_score": max(
                                existing.exact_match_score, annotated.exact_match_score
                            )
                        }
                    )
                )
            elif annotated.exact_match_score > existing.exact_match_score:
                best_by_id[chunk.chunk_id] = existing.model_copy(
                    update={"exact_match_score": annotated.exact_match_score}
                )

    merged = [
        chunk.model_copy(update={"rrf_score": float(scores[cid])})
        for cid, chunk in best_by_id.items()
    ]
    merged.sort(
        key=lambda c: (c.rrf_score, c.exact_match_score, c.vector_similarity),
        reverse=True,
    )
    return merged


class FederatedRetrievalCoordinator:
    """Coordinate deduplicated embeddings, concurrent KB fanout, RRF fusion, and synthesis."""

    def __init__(self, *, max_concurrency: int = _MAX_FANOUT_CONCURRENCY) -> None:
        self._max_concurrency = max(1, min(8, int(max_concurrency)))

    async def execute(
        self,
        *,
        contexts: Sequence[ResolvedRagContext],
        query: str,
        mode: Literal["retrieve", "chat"],
        vector_store: BaseVectorStore,
        embedder: BaseEmbedder,
        reranker_registry: RerankerRegistry,
        top_k: Optional[int] = None,
        metadata_filter: Optional[Dict[str, Any]] = None,
        kb_filters: Optional[Dict[str, Dict[str, Any]]] = None,
        acl_groups: Optional[List[str]] = None,
        include_citations: bool = True,
        session_id: Optional[str] = None,
        client_history: Optional[List[Dict[str, str]]] = None,
        user_context: Optional[str] = None,
        queue_manager: Any = None,
        session_context_loader: Any = None,
        user_id: str = "anon",
        user_name: str = "",
        user_email: str = "",
        emit: Any = None,
    ) -> ContextState:
        if not contexts:
            raise PipelineInputError("KB_NOT_FOUND", "At least one KB context is required.", 404)
        if len(contexts) > MAX_FEDERATED_KBS:
            raise PipelineInputError(
                "TOO_MANY_KBS",
                f"At most {MAX_FEDERATED_KBS} Knowledge Bases may be queried together.",
                400,
            )

        validated_kb_filters: Dict[str, Dict[str, Any]] = {}
        try:
            normalize_and_validate_filter(metadata_filter)
            for fk_kb_id, fk_expr in (kb_filters or {}).items():
                if fk_expr is not None:
                    validated_kb_filters[str(fk_kb_id)] = normalize_and_validate_filter(fk_expr)
            acl_groups = validate_acl_groups(acl_groups)
        except MetadataFilterError as exc:
            raise PipelineInputError(exc.code, exc.message, status_code=400) from exc

        started_at = time.monotonic()
        lead_ctx = contexts[0]
        lead_kb = lead_ctx.kb
        lead_r_cfg = dict(lead_kb.get("retrieval_config") or {})
        effective_top_k = max(1, min(50, int(top_k or lead_r_cfg.get("top_k") or 8)))
        lead_r_cfg["top_k"] = effective_top_k
        queried_ids = [str(c.kb["id"]) for c in contexts]

        base_state = ContextState(
            workspace_id=str(lead_kb["workspace_id"]),
            kb_id=str(lead_kb["id"]),
            kb_name=str(lead_kb.get("name") or ""),
            company_name=lead_ctx.company_name,
            index_version=int(lead_kb["active_index_version"]),
            embedding_model_id=str(lead_kb["embedding_model_id"]),
            embedding_dim=int(lead_kb["embedding_dim"]),
            embedding_connection_id=(
                str(lead_kb["embedding_connection_id"])
                if lead_kb.get("embedding_connection_id")
                else None
            ),
            session_id=session_id,
            mode=mode,
            query=query,
            metadata_filter=metadata_filter,
            acl_groups=acl_groups,
            bypass_cache=True,
            exclude_expired_documents=bool(lead_r_cfg.get("exclude_expired_documents", True)),
            user_context=user_context,
            system_prompt=str(lead_kb.get("system_prompt") or ""),
            retrieval_config=lead_r_cfg,
            prompt_config=dict(lead_kb.get("prompt_config") or {}),
            generation_config=dict(lead_kb.get("generation_config") or {}),
            guardrail_config=dict(lead_kb.get("guardrail_config") or {}),
            include_citations=include_citations,
            queried_kb_ids=queried_ids,
        )

        lead_runtime = PipelineRuntime(
            vector_store=vector_store,
            embedder=embedder,
            reranker_registry=reranker_registry,
            embedding_spec=lead_ctx.embedding_spec,
            embedding_api_key=lead_ctx.embedding_api_key,
            embedding_base_url=lead_ctx.embedding_base_url,
            embedding_auth_header_name=lead_ctx.embedding_auth_header_name,
            embedding_auth_header_prefix=lead_ctx.embedding_auth_header_prefix,
            embedding_custom_headers=lead_ctx.embedding_custom_headers,
            reranker_api_key=lead_ctx.reranker_api_key,
            reranker_model_id=lead_ctx.reranker_model_id,
            reranker_base_url=lead_ctx.reranker_base_url,
            acl_groups=acl_groups,
            queried_kb_ids=queried_ids,
            rewrite_llm=lead_ctx.rewrite_llm,
            primary_llm=lead_ctx.primary_llm,
            fallback_llm=lead_ctx.fallback_llm,
            queue_manager=queue_manager,
            session_context_loader=session_context_loader,
            emit=emit,
            user_id=user_id,
            user_name=user_name,
            user_email=user_email,
            client_history=list(client_history or []),
        )

        pre_stages = [
            InputGuardrailStage(),
            PiiRedactionStage(direction="input"),
        ]
        if mode == "chat":
            pre_stages.append(SessionLoadStage())
        pre_stages.append(QueryRewriteStage())

        timings: Dict[str, int] = {}
        state = base_state
        for stage in pre_stages:
            st = time.monotonic()
            state = await stage.run(state, lead_runtime)
            timings[stage.name] = max(0, int((time.monotonic() - st) * 1000))

        if state.abstained:
            if mode == "chat":
                out_state = await LlmStreamStage().run(state, lead_runtime)
                elapsed = max(0, int((time.monotonic() - started_at) * 1000))
                return out_state.model_copy(
                    update={"latency_ms": elapsed, "stage_timings_ms": timings}
                )
            elapsed = max(0, int((time.monotonic() - started_at) * 1000))
            return state.model_copy(update={"latency_ms": elapsed, "stage_timings_ms": timings})

        # Group KBs by embedder model/dimension/connection to embed once per unique group
        embed_t0 = time.monotonic()
        await _emit(
            lead_runtime,
            StatusStreamEvent(
                stage="embedding",
                message=f"Embedding query for {len(contexts)} Knowledge Bases...",
            ),
        )
        groups: Dict[Tuple[str, int, str], ResolvedRagContext] = {}
        for ctx in contexts:
            g_key = _embed_group_key(ctx)
            if g_key not in groups:
                groups[g_key] = ctx

        search_queries = (
            list(state.expanded_queries)
            if state.expanded_queries
            else [state.rewritten_query or state.query]
        )

        async def _embed_for_group(
            g_key: Tuple[str, int, str], ctx: ResolvedRagContext
        ) -> Tuple[Tuple[str, int, str], List[float], List[List[float]]]:
            primary_q = search_queries[0]
            q_vec = await embedder.embed_query(
                primary_q,
                ctx.embedding_spec,
                workspace_id=str(ctx.kb["workspace_id"]),
                target_dim=int(ctx.kb["embedding_dim"]),
                api_key=ctx.embedding_api_key,
                base_url=ctx.embedding_base_url,
                auth_header_name=ctx.embedding_auth_header_name,
                auth_header_prefix=ctx.embedding_auth_header_prefix,
                custom_headers=ctx.embedding_custom_headers,
            )
            extra_vecs: List[List[float]] = []
            if len(search_queries) > 1:
                rest = await embedder.embed(
                    search_queries[1:],
                    ctx.embedding_spec,
                    mode="query",
                    workspace_id=str(ctx.kb["workspace_id"]),
                    target_dim=int(ctx.kb["embedding_dim"]),
                    api_key=ctx.embedding_api_key,
                    base_url=ctx.embedding_base_url,
                    auth_header_name=ctx.embedding_auth_header_name,
                    auth_header_prefix=ctx.embedding_auth_header_prefix,
                    custom_headers=ctx.embedding_custom_headers,
                )
                if len(rest) == len(search_queries) - 1:
                    extra_vecs = [q_vec, *rest]
            return g_key, q_vec, extra_vecs

        emb_results = await asyncio.gather(
            *[_embed_for_group(k, c) for k, c in groups.items()]
        )
        vectors_by_group = {k: (q_v, ex_v) for k, q_v, ex_v in emb_results}
        timings["query_embed"] = max(0, int((time.monotonic() - embed_t0) * 1000))

        # Fan out HybridSearchStage across KBs with bounded concurrency
        search_t0 = time.monotonic()
        await _emit(
            lead_runtime,
            StatusStreamEvent(
                stage="retrieving",
                message=f"Searching across {len(contexts)} Knowledge Bases...",
            ),
        )
        sem = asyncio.Semaphore(self._max_concurrency)
        search_stage = HybridSearchStage()

        async def _search_one(ctx: ResolvedRagContext) -> Tuple[ResolvedRagContext, List[RetrievedChunk]]:
            kb = ctx.kb
            kb_id_str = str(kb["id"])
            r_cfg = dict(kb.get("retrieval_config") or {})
            r_cfg["top_k"] = effective_top_k
            q_vec, ex_vecs = vectors_by_group[_embed_group_key(ctx)]
            kb_specific_filter = validated_kb_filters.get(kb_id_str, state.metadata_filter)
            kb_state = state.model_copy(
                update={
                    "kb_id": kb_id_str,
                    "kb_name": str(kb.get("name") or ""),
                    "index_version": int(kb["active_index_version"]),
                    "embedding_model_id": str(kb["embedding_model_id"]),
                    "embedding_dim": int(kb["embedding_dim"]),
                    "metadata_filter": kb_specific_filter,
                    "retrieval_config": r_cfg,
                    "guardrail_config": dict(kb.get("guardrail_config") or {}),
                    "exclude_expired_documents": bool(
                        r_cfg.get("exclude_expired_documents", True)
                    ),
                    "query_embedding": q_vec,
                    "expanded_query_embeddings": ex_vecs,
                }
            )
            kb_runtime = PipelineRuntime(
                vector_store=vector_store,
                embedder=embedder,
                reranker_registry=reranker_registry,
                embedding_spec=ctx.embedding_spec,
                acl_groups=acl_groups,
                queried_kb_ids=queried_ids,
            )
            async with sem:
                after_search = await search_stage.run(kb_state, kb_runtime)

            min_sim = float(r_cfg.get("min_similarity", 0.25))
            fts_w = float(r_cfg.get("fts_weight", 0.7))
            filtered = [
                c
                for c in after_search.candidates
                if min_sim <= 0.0
                or float(c.vector_similarity) >= min_sim
                or float(c.exact_match_score) > 0.0
                or (fts_w > 0.0 and float(c.fts_rank) > 0.0)
            ]
            return ctx, filtered

        per_kb_hits = await asyncio.gather(*[_search_one(ctx) for ctx in contexts])
        timings["hybrid_search"] = max(0, int((time.monotonic() - search_t0) * 1000))

        # Cross-KB RRF fusion and unified abstention check
        rrf_k = int(lead_r_cfg.get("rrf_k", 60))
        merged = _rank_normalize_rrf(per_kb_hits, rrf_k=rrf_k)
        g_cfg = dict(lead_kb.get("guardrail_config") or {})
        strict_only = bool(g_cfg.get("strict_context_only", True))
        abstention_min = float(g_cfg.get("abstention_min_similarity", 0.28))
        lead_vec_w = float(lead_r_cfg.get("vector_weight", 1.0))
        lead_fts_w = float(lead_r_cfg.get("fts_weight", 0.7))
        lead_lex_mode = str(lead_r_cfg.get("lexical_query_mode") or "websearch").strip().lower()

        if mode == "chat" and strict_only:
            best_sim = max((float(c.vector_similarity) for c in merged), default=0.0)
            has_exact = any(float(c.exact_match_score) > 0.0 for c in merged)
            has_strong_lexical = any(
                lead_fts_w > 0.0
                and float(c.fts_rank) > 0.0
                and (
                    lead_vec_w <= 0.0
                    or lead_lex_mode == "websearch"
                    or (
                        float(c.fts_rank) >= 0.05
                        and float(c.vector_similarity) >= max(0.0, abstention_min - 0.12)
                    )
                )
                for c in merged
            )
            if not merged or (best_sim < abstention_min and not has_exact and not has_strong_lexical):
                fallback = str(
                    g_cfg.get("fallback_message")
                    or "I could not find sufficient information in the knowledge base to answer that question."
                ).strip()
                state = state.model_copy(
                    update={
                        "selected_chunks": [],
                        "citations": [],
                        "abstained": True,
                        "abstention_reason": "below_abstention_threshold",
                        "short_circuit_response": fallback,
                        "generated_text": fallback,
                        "grounding_status": "abstained",
                    }
                )
                out_state = await LlmStreamStage().run(state, lead_runtime)
                elapsed = max(0, int((time.monotonic() - started_at) * 1000))
                return out_state.model_copy(
                    update={"latency_ms": elapsed, "stage_timings_ms": timings}
                )

        reranker_name = str(lead_r_cfg.get("reranker") or "none").strip().lower()
        mmr_enabled = bool(lead_r_cfg.get("mmr_enabled", False))
        pool_limit = (
            min(40, effective_top_k * 3)
            if reranker_name != "none"
            else (min(30, effective_top_k * 2) if mmr_enabled else effective_top_k)
        )
        state = state.model_copy(
            update={
                "candidates": merged,
                "selected_chunks": merged[:pool_limit],
            }
        )

        post_stages = [RerankStage(), ContextExpandAndDiversifyStage()]
        if mode == "chat":
            post_stages.extend(
                [
                    ContextBudgetAndPromptStage(),
                    LlmStreamStage(),
                    PiiRedactionStage(direction="output"),
                    NliGroundingStage(),
                ]
            )

        out_pipeline = RagPipeline(post_stages)
        state = await out_pipeline.execute(
            state.model_copy(update={"stage_timings_ms": timings}),
            lead_runtime,
        )
        if mode == "retrieve" and not state.citations and state.selected_chunks:
            state = state.model_copy(update={"citations": build_citations(state.selected_chunks)})
        elapsed = max(0, int((time.monotonic() - started_at) * 1000))
        final_timings = dict(state.stage_timings_ms)
        if state.queue_wait_ms is not None:
            final_timings["queue_wait_ms"] = int(state.queue_wait_ms)
        if state.ttft_ms is not None:
            final_timings["ttft_ms"] = int(state.ttft_ms)
        return state.model_copy(
            update={
                "latency_ms": elapsed,
                "stage_timings_ms": final_timings,
                "queried_kb_ids": queried_ids,
            }
        )
