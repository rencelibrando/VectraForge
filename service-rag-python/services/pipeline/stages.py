"""Concrete Chain-of-Responsibility stages for VectraForge's composable RAG pipeline."""

from __future__ import annotations

import asyncio
import logging
import re
import time
from typing import Any, Dict, List, Literal, Optional, Sequence, Tuple

from schemas.contracts import (
    CitationsStreamEvent,
    ContextState,
    RagStreamEvent,
    RetrievedChunk,
    StatusStreamEvent,
    TextStreamEvent,
)
from services.context_budgeter import budget_context
from services.config_resolver import (
    filter_active_profiles,
    resolve_profile_retrieval_config,
)
from services.exact_lookup import extract_exact_terms
from services.memory import inject_summary_into_system_prompt, resolve_history
from services.metadata_filter_dsl import (
    MetadataFilterError,
    merge_metadata_filters,
    validate_acl_groups,
)
from services.nli import DEFAULT_NLI_THRESHOLD, score_faithfulness_async
from services.pipeline.base import PipelineInputError, PipelineRuntime, PipelineStage, RagPipeline
from services.pipeline.context_expand import ContextExpandAndDiversifyStage
from services.pipeline.pii import redact_pii
from services.pipeline.prompt_builder import build_citations, render_system_prompt
from services.pipeline.query_rewrite import QueryRewriteStage, SessionLoadStage
from services.pipeline.semantic_cache_stages import (
    SemanticCacheLookupStage,
    SemanticCacheStoreStage,
)
from services.ports.llm import BaseLLMProvider, LLMProviderError

logger = logging.getLogger(__name__)

_FAILOVER_ERROR_CODES = frozenset(
    {
        "PROVIDER_RATE_LIMITED",
        "PROVIDER_UNAVAILABLE",
        "PROVIDER_TIMEOUT",
        "PROVIDER_HTTP_ERROR",
    }
)


async def _emit(runtime: PipelineRuntime, event: RagStreamEvent) -> None:
    if runtime.emit is not None:
        await runtime.emit(event)


def _should_failover(exc: LLMProviderError) -> bool:
    return exc.code in _FAILOVER_ERROR_CODES or exc.status_code in (429, 500, 502, 503, 504)


def _should_buffer_output(state: ContextState) -> bool:
    g_cfg = state.guardrail_config or {}
    r_cfg = state.retrieval_config or {}
    pii_cfg = g_cfg.get("pii_redaction") or {}
    redact_out = bool(pii_cfg.get("enabled", False) and pii_cfg.get("redact_output", False))
    nli_replace = (
        bool(r_cfg.get("nli_grounding_enabled", False))
        and str(g_cfg.get("nli_on_fail_action", "warn")).strip().lower()
        == "replace_with_fallback"
    )
    return redact_out or nli_replace


def _matches_blocked_keyword(query: str, keywords: Sequence[str]) -> Optional[str]:
    low_query = query.lower()
    for raw_kw in keywords:
        kw = str(raw_kw or "").strip().lower()
        if not kw:
            continue
        if " " in kw:
            if kw in low_query:
                return raw_kw
        else:
            if re.search(r"\b" + re.escape(kw) + r"\b", low_query):
                return raw_kw
    return None


class InputGuardrailStage(PipelineStage):
    """Validates query length and short-circuits deterministic blocked keywords."""

    name = "input_guardrail"

    async def run(self, state: ContextState, runtime: PipelineRuntime) -> ContextState:
        query = (state.query or "").strip()
        if not query:
            raise PipelineInputError("EMPTY_QUERY", "Query cannot be empty.", status_code=400)

        g_cfg = state.guardrail_config or {}
        max_chars = int(g_cfg.get("max_query_chars") or 4000)
        if len(query) > max_chars:
            raise PipelineInputError(
                "QUERY_TOO_LONG",
                f"Query exceeds the configured limit of {max_chars:,} characters.",
                status_code=400,
            )

        blocked_keywords = g_cfg.get("blocked_keywords") or []
        matched = _matches_blocked_keyword(query, blocked_keywords)
        if matched is not None:
            refusal = str(
                g_cfg.get("blocked_topic_response")
                or "I cannot assist with that topic based on this workspace's policy."
            ).strip()
            return state.model_copy(
                update={
                    "query": query,
                    "abstained": True,
                    "abstention_reason": "blocked_keyword",
                    "short_circuit_response": refusal,
                    "generated_text": refusal,
                    "grounding_status": "abstained",
                }
            )

        return state.model_copy(update={"query": query})


class PiiRedactionStage(PipelineStage):
    """Optional deterministic PII redaction for user input or generated output."""

    def __init__(self, direction: Literal["input", "output"] = "input") -> None:
        self.direction = direction
        self.name = f"pii_redaction_{direction}"

    async def run(self, state: ContextState, runtime: PipelineRuntime) -> ContextState:
        g_cfg = state.guardrail_config or {}
        pii_cfg = g_cfg.get("pii_redaction") or {}
        if not bool(pii_cfg.get("enabled", False)):
            return state

        entities = pii_cfg.get("entities") or ["email", "phone", "credit_card", "ssn_id"]

        if self.direction == "input":
            if state.abstained or not bool(pii_cfg.get("redact_input", True)):
                return state
            redacted, found = redact_pii(state.query, entities)
            if not found:
                return state
            merged_entities = sorted(set(state.redacted_entities) | set(found))
            return state.model_copy(
                update={
                    "query": redacted,
                    "sanitized_query": redacted,
                    "redacted_entities": merged_entities,
                }
            )

        if state.abstained or state.cache_hit or not state.generated_text:
            return state
        if not bool(pii_cfg.get("redact_output", False)):
            return state
        redacted, found = redact_pii(state.generated_text, entities)
        if not found:
            return state
        merged_entities = sorted(set(state.redacted_entities) | set(found))
        return state.model_copy(
            update={
                "generated_text": redacted,
                "redacted_entities": merged_entities,
            }
        )


class QueryEmbedStage(PipelineStage):
    """Embeds the primary rewritten/original query (and any expanded sub-queries) via BaseEmbedder."""

    name = "query_embed"

    async def run(self, state: ContextState, runtime: PipelineRuntime) -> ContextState:
        if state.abstained:
            return state

        await _emit(
            runtime,
            StatusStreamEvent(stage="embedding", message="Embedding query..."),
        )
        primary_text = state.rewritten_query or state.query
        query_vector = await runtime.embedder.embed_query(
            primary_text,
            runtime.embedding_spec,
            workspace_id=state.workspace_id,
            target_dim=state.embedding_dim,
            api_key=runtime.embedding_api_key,
            base_url=runtime.embedding_base_url,
            auth_header_name=runtime.embedding_auth_header_name,
            auth_header_prefix=runtime.embedding_auth_header_prefix,
            custom_headers=runtime.embedding_custom_headers,
        )
        if not query_vector:
            raise LLMProviderError(
                "EMBEDDING_FAILED",
                "Embedding provider returned an empty query vector.",
                status_code=502,
            )

        expanded_vecs: List[List[float]] = []
        if len(state.expanded_queries) > 1:
            extra_texts = [q for q in state.expanded_queries[1:] if q.strip()]
            if extra_texts:
                extra_vecs = await runtime.embedder.embed(
                    extra_texts,
                    runtime.embedding_spec,
                    mode="query",
                    workspace_id=state.workspace_id,
                    target_dim=state.embedding_dim,
                    api_key=runtime.embedding_api_key,
                    base_url=runtime.embedding_base_url,
                    auth_header_name=runtime.embedding_auth_header_name,
                    auth_header_prefix=runtime.embedding_auth_header_prefix,
                    custom_headers=runtime.embedding_custom_headers,
                )
                if len(extra_vecs) == len(extra_texts):
                    expanded_vecs = [query_vector, *extra_vecs]

        return state.model_copy(
            update={
                "query_embedding": query_vector,
                "expanded_query_embeddings": expanded_vecs,
            }
        )


def _fuse_multi_query_rrf(
    result_sets: Sequence[List[RetrievedChunk]],
    *,
    rrf_k: int,
    limit: int,
) -> List[RetrievedChunk]:
    scores: Dict[str, float] = {}
    best_by_id: Dict[str, RetrievedChunk] = {}
    for hits in result_sets:
        for rank, chunk in enumerate(hits, start=1):
            cid = chunk.chunk_id
            scores[cid] = scores.get(cid, 0.0) + (1.0 / (rrf_k + rank))
            prev = best_by_id.get(cid)
            if prev is None:
                best_by_id[cid] = chunk
            else:
                best_by_id[cid] = prev.model_copy(
                    update={
                        "vector_similarity": max(prev.vector_similarity, chunk.vector_similarity),
                        "fts_rank": max(prev.fts_rank, chunk.fts_rank),
                        "exact_match_score": max(prev.exact_match_score, chunk.exact_match_score),
                    }
                )
    fused = [
        chunk.model_copy(update={"rrf_score": float(scores[cid])})
        for cid, chunk in best_by_id.items()
    ]
    fused.sort(
        key=lambda c: (c.rrf_score, c.exact_match_score, c.vector_similarity),
        reverse=True,
    )
    return fused[:limit]


def _passes_chunk_similarity(
    chunk: RetrievedChunk,
    r_cfg: Dict[str, Any],
) -> bool:
    min_similarity = float(r_cfg.get("min_similarity", 0.25))
    fts_weight = float(r_cfg.get("fts_weight", 0.7))
    return (
        min_similarity <= 0.0
        or float(chunk.vector_similarity) >= min_similarity
        or float(chunk.exact_match_score) > 0.0
        or (fts_weight > 0.0 and float(chunk.fts_rank) > 0.0)
    )


async def _run_hybrid_search_lane(
    state: ContextState,
    runtime: PipelineRuntime,
    *,
    r_cfg: Dict[str, Any],
    metadata_filter: Optional[Dict[str, Any]],
    acl_groups: Optional[List[str]],
) -> List[RetrievedChunk]:
    top_k = max(1, min(30, int(r_cfg.get("top_k") or 8)))
    reranker_name = str(r_cfg.get("reranker") or "none").strip().lower()
    mmr_enabled = bool(r_cfg.get("mmr_enabled", False))
    fetch_k = min(top_k * 3, 40) if (reranker_name != "none" or mmr_enabled) else top_k

    vector_weight = float(r_cfg.get("vector_weight", 1.0))
    fts_weight = float(r_cfg.get("fts_weight", 0.7))
    rrf_k = int(r_cfg.get("rrf_k", 60))
    lexical_query_mode = str(r_cfg.get("lexical_query_mode") or "websearch").strip().lower()
    exact_cfg = r_cfg.get("exact_match")
    exact_weight = (
        float(exact_cfg.get("weight", 2.5))
        if isinstance(exact_cfg, dict) and bool(exact_cfg.get("enabled", False))
        else 0.0
    )
    exact_meta_keys = (
        list(exact_cfg.get("metadata_keys") or [])
        if isinstance(exact_cfg, dict) and bool(exact_cfg.get("enabled", False))
        else []
    )

    if (
        len(state.expanded_queries) > 1
        and len(state.expanded_query_embeddings) == len(state.expanded_queries)
    ):
        async def _run_sub_query(q_text: str, q_vec: List[float]) -> List[RetrievedChunk]:
            terms = extract_exact_terms(q_text, exact_cfg)
            return await runtime.vector_store.hybrid_search(
                workspace_id=state.workspace_id,
                kb_id=state.kb_id,
                index_version=state.index_version,
                embedding_dim=state.embedding_dim,
                query_embedding=q_vec,
                query_text=q_text,
                top_k=fetch_k,
                vector_weight=vector_weight,
                fts_weight=fts_weight,
                rrf_k=rrf_k,
                metadata_filter=metadata_filter,
                acl_groups=acl_groups,
                exclude_expired_documents=state.exclude_expired_documents,
                lexical_query_mode=lexical_query_mode,
                exact_terms=terms.phrase_terms,
                exact_metadata_values=terms.metadata_values,
                exact_metadata_keys=exact_meta_keys,
                exact_match_weight=exact_weight,
            )

        result_sets = await asyncio.gather(
            *[
                _run_sub_query(q_text, q_vec)
                for q_text, q_vec in zip(state.expanded_queries, state.expanded_query_embeddings)
            ]
        )
        return _fuse_multi_query_rrf(result_sets, rrf_k=rrf_k, limit=fetch_k)

    primary_text = state.rewritten_query or state.query
    terms = extract_exact_terms(primary_text, exact_cfg)
    assert state.query_embedding is not None
    return await runtime.vector_store.hybrid_search(
        workspace_id=state.workspace_id,
        kb_id=state.kb_id,
        index_version=state.index_version,
        embedding_dim=state.embedding_dim,
        query_embedding=state.query_embedding,
        query_text=primary_text,
        top_k=fetch_k,
        vector_weight=vector_weight,
        fts_weight=fts_weight,
        rrf_k=rrf_k,
        metadata_filter=metadata_filter,
        acl_groups=acl_groups,
        exclude_expired_documents=state.exclude_expired_documents,
        lexical_query_mode=lexical_query_mode,
        exact_terms=terms.phrase_terms,
        exact_metadata_values=terms.metadata_values,
        exact_metadata_keys=exact_meta_keys,
        exact_match_weight=exact_weight,
    )


class HybridSearchStage(PipelineStage):
    """Executes tenant-, KB-, and profile-scoped hybrid search via BaseVectorStore."""

    name = "hybrid_search"

    async def run(self, state: ContextState, runtime: PipelineRuntime) -> ContextState:
        if state.abstained or state.cache_hit or not state.query_embedding:
            return state

        await _emit(
            runtime,
            StatusStreamEvent(stage="retrieving", message="Searching knowledge base..."),
        )
        r_cfg = state.retrieval_config or {}
        top_k = max(1, min(30, int(r_cfg.get("top_k") or 8)))
        reranker_name = str(r_cfg.get("reranker") or "none").strip().lower()
        mmr_enabled = bool(r_cfg.get("mmr_enabled", False))
        fetch_k = min(top_k * 3, 40) if (reranker_name != "none" or mmr_enabled) else top_k

        try:
            merged_filter = merge_metadata_filters(
                r_cfg.get("default_metadata_filter"),
                state.metadata_filter,
            )
            acl_groups = validate_acl_groups(
                state.acl_groups if state.acl_groups is not None else runtime.acl_groups
            )
        except MetadataFilterError as exc:
            raise PipelineInputError(exc.code, exc.message, status_code=400) from exc

        active_profiles = filter_active_profiles(
            runtime.profiles,
            requested_profiles=state.profiles,
            metadata_filter=merged_filter,
        )
        has_profile_retrieval_overrides = any(
            isinstance(p.get("retrieval_config"), dict) and bool(p["retrieval_config"])
            for p in active_profiles
        )
        use_profile_lanes = bool(active_profiles) and (
            bool(state.profiles) or has_profile_retrieval_overrides
        )

        if not use_profile_lanes:
            candidates = await _run_hybrid_search_lane(
                state,
                runtime,
                r_cfg=r_cfg,
                metadata_filter=merged_filter,
                acl_groups=acl_groups,
            )
            return state.model_copy(update={"candidates": candidates})

        lanes: List[Tuple[Dict[str, Any], Optional[Dict[str, Any]]]] = []
        for prof in active_profiles:
            slug = str(prof.get("slug") or "").strip()
            if not slug:
                continue
            lane_cfg = resolve_profile_retrieval_config(r_cfg, prof)
            lane_filter = merge_metadata_filters(merged_filter, {"profile_slug": slug})
            lanes.append((lane_cfg, lane_filter))

        if not state.profiles:
            all_slugs = [
                str(p.get("slug") or "").strip()
                for p in (runtime.profiles or [])
                if str(p.get("slug") or "").strip()
            ]
            if all_slugs:
                unprofiled_filter = merge_metadata_filters(
                    merged_filter, {"profile_slug": {"$nin": all_slugs}}
                )
                lanes.append((r_cfg, unprofiled_filter))

        async def _search_lane(
            lane_cfg: Dict[str, Any], lane_filter: Optional[Dict[str, Any]]
        ) -> List[RetrievedChunk]:
            hits = await _run_hybrid_search_lane(
                state,
                runtime,
                r_cfg=lane_cfg,
                metadata_filter=lane_filter,
                acl_groups=acl_groups,
            )
            return [c for c in hits if _passes_chunk_similarity(c, lane_cfg)]

        lane_results = await asyncio.gather(
            *[_search_lane(l_cfg, l_filter) for l_cfg, l_filter in lanes]
        )
        rrf_k = int(r_cfg.get("rrf_k", 60))
        candidates = _fuse_multi_query_rrf(lane_results, rrf_k=rrf_k, limit=max(fetch_k, 30))
        return state.model_copy(update={"candidates": candidates})


class SimilarityFilterAndAbstentionStage(PipelineStage):
    """Filters weak matches and short-circuits strict context-only abstention."""

    name = "similarity_filter_and_abstention"

    async def run(self, state: ContextState, runtime: PipelineRuntime) -> ContextState:
        if state.abstained or state.cache_hit:
            return state

        r_cfg = state.retrieval_config or {}
        g_cfg = state.guardrail_config or {}
        profiles_by_slug = {
            str(p.get("slug") or "").strip(): p
            for p in (runtime.profiles or [])
            if str(p.get("slug") or "").strip()
        }

        def _effective_cfg_for_chunk(chunk: RetrievedChunk) -> Dict[str, Any]:
            slug = str((chunk.metadata or {}).get("profile_slug") or "").strip()
            prof = profiles_by_slug.get(slug) if slug else None
            return resolve_profile_retrieval_config(r_cfg, prof) if prof else r_cfg

        filtered = [
            chunk
            for chunk in state.candidates
            if _passes_chunk_similarity(chunk, _effective_cfg_for_chunk(chunk))
        ]

        strict_only = bool(g_cfg.get("strict_context_only", True))
        abstention_min = float(g_cfg.get("abstention_min_similarity", 0.28))

        if state.mode == "chat" and strict_only:
            best_sim = max(
                (float(chunk.vector_similarity) for chunk in filtered),
                default=0.0,
            )
            has_exact_hit = any(float(chunk.exact_match_score) > 0.0 for chunk in filtered)

            def _is_strong_lexical(chunk: RetrievedChunk) -> bool:
                c_cfg = _effective_cfg_for_chunk(chunk)
                c_fts_w = float(c_cfg.get("fts_weight", 0.7))
                c_vec_w = float(c_cfg.get("vector_weight", 1.0))
                c_lex = str(c_cfg.get("lexical_query_mode") or "websearch").strip().lower()
                return (
                    c_fts_w > 0.0
                    and float(chunk.fts_rank) > 0.0
                    and (
                        c_vec_w <= 0.0
                        or c_lex == "websearch"
                        or (
                            float(chunk.fts_rank) >= 0.05
                            and float(chunk.vector_similarity) >= max(0.0, abstention_min - 0.12)
                        )
                    )
                )

            has_strong_lexical_hit = any(_is_strong_lexical(chunk) for chunk in filtered)
            if not filtered or (
                best_sim < abstention_min and not has_exact_hit and not has_strong_lexical_hit
            ):
                fallback = str(
                    g_cfg.get("fallback_message")
                    or "I could not find sufficient information in the knowledge base to answer that question."
                ).strip()
                return state.model_copy(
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

        return state.model_copy(update={"selected_chunks": filtered})


class RerankStage(PipelineStage):
    """Applies the KB's declarative reranker adapter from RerankerRegistry."""

    name = "rerank"

    async def run(self, state: ContextState, runtime: PipelineRuntime) -> ContextState:
        if state.abstained or state.cache_hit or not state.selected_chunks:
            return state

        r_cfg = state.retrieval_config or {}
        top_k = max(1, min(30, int(r_cfg.get("top_k") or 8)))
        mmr_enabled = bool(r_cfg.get("mmr_enabled", False))
        rerank_k = min(30, top_k * 2) if mmr_enabled else top_k
        reranker_name = str(r_cfg.get("reranker") or "none").strip().lower()

        if reranker_name != "none":
            await _emit(
                runtime,
                StatusStreamEvent(
                    stage="reranking",
                    message=f"Reranking candidates with {reranker_name}...",
                ),
            )

        adapter = runtime.reranker_registry.get(reranker_name)
        reranked = await adapter.rerank(
            state.rewritten_query or state.query,
            state.selected_chunks,
            top_k=rerank_k,
            api_key=runtime.reranker_api_key,
            model_id=runtime.reranker_model_id,
            base_url=runtime.reranker_base_url,
        )
        if state.mode == "chat":
            return state.model_copy(update={"selected_chunks": reranked})
        citations = build_citations(reranked)
        return state.model_copy(
            update={
                "selected_chunks": reranked,
                "citations": citations,
            }
        )


class ContextBudgetAndPromptStage(PipelineStage):
    """Loads scoped memory (if not preloaded), renders system prompt, and budgets tokens."""

    name = "context_budget_and_prompt"

    async def run(self, state: ContextState, runtime: PipelineRuntime) -> ContextState:
        if state.abstained or state.cache_hit:
            return state

        if runtime.primary_llm is None:
            raise PipelineInputError(
                "LLM_NOT_CONFIGURED",
                "No chat LLM connection is configured for this Knowledge Base or workspace.",
                status_code=400,
            )

        gen_cfg = state.generation_config or {}
        g_cfg = state.guardrail_config or {}
        p_cfg = state.prompt_config or {}

        memory_enabled = bool(gen_cfg.get("memory_enabled", True))
        memory_max_turns = max(0, min(20, int(gen_cfg.get("memory_max_turns", 10))))

        effective_history: List[Dict[str, str]]
        session_summary: Optional[str] = state.session_summary
        if state.session_loaded:
            effective_history = list(state.history) if (memory_enabled and memory_max_turns > 0) else []
        else:
            db_history: List[Dict[str, str]] = []
            if memory_enabled and memory_max_turns > 0 and state.session_id:
                scoped_uid = runtime.user_id if runtime.user_id not in ("", "anon") else None
                if runtime.session_context_loader is not None:
                    db_history, session_summary = await runtime.session_context_loader(
                        state.workspace_id,
                        state.kb_id,
                        state.session_id,
                        memory_max_turns,
                        scoped_uid,
                    )
                else:
                    if runtime.memory_loader is not None:
                        db_history = await runtime.memory_loader(
                            state.workspace_id,
                            state.kb_id,
                            state.session_id,
                            memory_max_turns,
                            scoped_uid,
                        )
                    if runtime.summary_loader is not None:
                        session_summary = await runtime.summary_loader(
                            state.workspace_id,
                            state.kb_id,
                            state.session_id,
                            scoped_uid,
                        )
            effective_history = (
                resolve_history(runtime.client_history, db_history, max_turns=memory_max_turns)
                if memory_enabled and memory_max_turns > 0
                else []
            )

        rendered_system = render_system_prompt(
            state.system_prompt,
            prompt_config=p_cfg,
            guardrail_config=g_cfg,
            kb_name=state.kb_name,
            company_name=state.company_name,
        )
        if state.user_context and state.user_context.strip():
            rendered_system = f"{rendered_system}\n\nActive Request Context:\n{state.user_context.strip()}"
        rendered_system = inject_summary_into_system_prompt(rendered_system, session_summary)

        requested_max_tokens = int(gen_cfg.get("max_tokens") or 2048)
        prompt_injection_defense = bool(g_cfg.get("prompt_injection_defense", True))

        budgeted = budget_context(
            context_window_tokens=runtime.primary_llm.config.context_window_tokens,
            system_prompt=rendered_system,
            user_query=state.query,
            max_tokens=requested_max_tokens,
            history=effective_history,
            chunks=state.selected_chunks,
            max_history_turns=memory_max_turns if memory_enabled else 0,
            prompt_injection_defense=prompt_injection_defense,
        )

        citations = build_citations(budgeted.selected_chunks)
        citation_style = str(p_cfg.get("citation_style") or "inline_brackets").strip().lower()
        if state.include_citations and citation_style != "hidden":
            await _emit(runtime, CitationsStreamEvent(data=citations))

        return state.model_copy(
            update={
                "history": budgeted.selected_history,
                "selected_chunks": budgeted.selected_chunks,
                "citations": citations,
                "assembled_messages": budgeted.assembled_messages,
                "effective_max_tokens": budgeted.effective_max_tokens,
            }
        )


class LlmStreamStage(PipelineStage):
    """Streams generation via BaseLLMProvider with adaptive queue and automatic failover."""

    name = "llm_stream"

    async def _stream_with_provider(
        self,
        provider: BaseLLMProvider,
        *,
        messages: List[Dict[str, str]],
        session_id: Optional[str],
        temperature: float,
        max_tokens: int,
        top_p: Optional[float],
        runtime: PipelineRuntime,
        defer_text_emit: bool,
        emitted_tracker: List[bool],
    ) -> Tuple[str, int, int, int, Optional[int]]:
        chunks_out: List[str] = []
        input_tokens = 0
        output_tokens = 0
        queue_wait_ms = 0
        ttft_ms: Optional[int] = None

        async def _consume() -> None:
            nonlocal input_tokens, output_tokens, ttft_ms
            stream_started = time.monotonic()
            async for part in provider.stream_chat(
                messages,
                temperature=temperature,
                max_tokens=max_tokens,
                top_p=top_p,
            ):
                if part.input_tokens:
                    input_tokens = max(input_tokens, int(part.input_tokens))
                if part.output_tokens:
                    output_tokens = max(output_tokens, int(part.output_tokens))
                if part.text:
                    if ttft_ms is None:
                        ttft_ms = max(0, int((time.monotonic() - stream_started) * 1000))
                    chunks_out.append(part.text)
                    if not defer_text_emit:
                        emitted_tracker[0] = True
                        await _emit(runtime, TextStreamEvent(text=part.text))

        if runtime.queue_manager is not None:
            queue_entered = time.monotonic()
            async with runtime.queue_manager.acquire_for_connection(
                provider.config,
                user_id=runtime.user_id,
                session_id=session_id or runtime.user_id or "anon",
                user_name=runtime.user_name,
                user_email=runtime.user_email,
            ):
                queue_wait_ms = max(0, int((time.monotonic() - queue_entered) * 1000))
                await _consume()
        else:
            await _consume()

        return "".join(chunks_out), input_tokens, output_tokens, queue_wait_ms, ttft_ms

    async def run(self, state: ContextState, runtime: PipelineRuntime) -> ContextState:
        if state.cache_hit:
            return state
        if state.abstained:
            response_text = state.short_circuit_response or state.generated_text
            if response_text:
                await _emit(runtime, TextStreamEvent(text=response_text))
            return state.model_copy(update={"generated_text": response_text})

        if runtime.primary_llm is None:
            raise PipelineInputError(
                "LLM_NOT_CONFIGURED",
                "No chat LLM connection is configured for this Knowledge Base or workspace.",
                status_code=400,
            )

        await _emit(
            runtime,
            StatusStreamEvent(stage="streaming", message="Generating answer..."),
        )

        gen_cfg = state.generation_config or {}
        temperature = float(gen_cfg.get("temperature", 0.2))
        max_tokens = int(state.effective_max_tokens or gen_cfg.get("max_tokens") or 2048)
        top_p = float(gen_cfg["top_p"]) if gen_cfg.get("top_p") is not None else None
        defer_text = _should_buffer_output(state)
        runtime.buffered_text_pending = defer_text

        active_provider = runtime.primary_llm
        failover_used = False
        messages = state.assembled_messages
        emitted_tracker = [False]
        total_queue_wait_ms = 0

        try:
            text, in_tok, out_tok, q_wait, ttft_ms = await self._stream_with_provider(
                active_provider,
                messages=messages,
                session_id=state.session_id,
                temperature=temperature,
                max_tokens=max_tokens,
                top_p=top_p,
                runtime=runtime,
                defer_text_emit=defer_text,
                emitted_tracker=emitted_tracker,
            )
            total_queue_wait_ms += q_wait
        except LLMProviderError as exc:
            if (
                runtime.fallback_llm is None
                or emitted_tracker[0]
                or not _should_failover(exc)
            ):
                raise
            logger.warning(
                "Primary LLM %s failed (%s) before token emission; failing over to fallback %s",
                active_provider.config.provider,
                exc.code,
                runtime.fallback_llm.config.id,
            )
            await _emit(
                runtime,
                StatusStreamEvent(
                    stage="streaming",
                    message="Primary model unavailable; switching to fallback model...",
                ),
            )
            active_provider = runtime.fallback_llm
            failover_used = True
            fallback_max = max_tokens
            if (
                active_provider.config.context_window_tokens
                < runtime.primary_llm.config.context_window_tokens
            ):
                rebudgeted = budget_context(
                    context_window_tokens=active_provider.config.context_window_tokens,
                    system_prompt=messages[0]["content"]
                    if messages and messages[0]["role"] == "system"
                    else "",
                    user_query=state.query,
                    max_tokens=max_tokens,
                    history=state.history,
                    chunks=state.selected_chunks,
                    prompt_injection_defense=bool(
                        (state.guardrail_config or {}).get("prompt_injection_defense", True)
                    ),
                )
                messages = rebudgeted.assembled_messages
                fallback_max = rebudgeted.effective_max_tokens

            text, in_tok, out_tok, q_wait, ttft_ms = await self._stream_with_provider(
                active_provider,
                messages=messages,
                session_id=state.session_id,
                temperature=temperature,
                max_tokens=fallback_max,
                top_p=top_p,
                runtime=runtime,
                defer_text_emit=defer_text,
                emitted_tracker=emitted_tracker,
            )
            total_queue_wait_ms += q_wait

        runtime.active_llm = active_provider
        disclaimer = str((state.prompt_config or {}).get("disclaimer_text") or "").strip()
        if disclaimer:
            suffix = f"\n\n---\n*{disclaimer}*"
            text = f"{text}{suffix}"
            if not defer_text and emitted_tracker[0]:
                await _emit(runtime, TextStreamEvent(text=suffix))

        return state.model_copy(
            update={
                "generated_text": text,
                "input_tokens": in_tok,
                "output_tokens": out_tok,
                "provider": active_provider.config.provider,
                "model_id": active_provider.config.model_id,
                "failover_used": failover_used,
                "queue_wait_ms": total_queue_wait_ms,
                "ttft_ms": ttft_ms if ttft_ms is not None else 0,
            }
        )


class NliGroundingStage(PipelineStage):
    """Optional domain-agnostic NLI faithfulness check with warn or fallback replacement."""

    name = "nli_grounding"

    async def run(self, state: ContextState, runtime: PipelineRuntime) -> ContextState:
        r_cfg = state.retrieval_config or {}
        g_cfg = state.guardrail_config or {}
        nli_enabled = bool(r_cfg.get("nli_grounding_enabled", False))

        if state.abstained or state.cache_hit:
            return state

        updated = state
        if nli_enabled and state.generated_text.strip():
            await _emit(
                runtime,
                StatusStreamEvent(
                    stage="evaluating_nli",
                    message="Verifying answer grounding...",
                ),
            )
            threshold = float(g_cfg.get("nli_min_score_threshold", DEFAULT_NLI_THRESHOLD))
            on_fail = str(g_cfg.get("nli_on_fail_action", "warn")).strip().lower()
            evaluator_llm = runtime.active_llm or runtime.primary_llm

            if evaluator_llm is not None and runtime.queue_manager is not None:
                async with runtime.queue_manager.acquire_for_connection(
                    evaluator_llm.config,
                    user_id=runtime.user_id,
                    session_id=state.session_id or runtime.user_id or "anon",
                    user_name=runtime.user_name,
                    user_email=runtime.user_email,
                ):
                    result = await score_faithfulness_async(
                        state.generated_text,
                        state.selected_chunks,
                        llm_provider=evaluator_llm,
                        min_score_threshold=threshold,
                    )
            else:
                result = await score_faithfulness_async(
                    state.generated_text,
                    state.selected_chunks,
                    llm_provider=evaluator_llm,
                    min_score_threshold=threshold,
                )

            final_text = state.generated_text
            abstained = state.abstained
            abstention_reason = state.abstention_reason
            status = result.status

            if result.status == "unverified" and on_fail == "replace_with_fallback":
                final_text = str(
                    g_cfg.get("fallback_message")
                    or "I could not find sufficient information in the knowledge base to answer that question."
                ).strip()
                abstained = True
                abstention_reason = "nli_grounding_failed"
                status = "abstained"

            updated = state.model_copy(
                update={
                    "generated_text": final_text,
                    "grounding_score": result.score_percent,
                    "grounding_status": status,
                    "grounding_verdicts": result.verdicts,
                    "abstained": abstained,
                    "abstention_reason": abstention_reason,
                }
            )
        elif state.grounding_status is None:
            updated = state.model_copy(update={"grounding_status": "skipped"})

        if runtime.buffered_text_pending:
            runtime.buffered_text_pending = False
            if updated.generated_text:
                await _emit(runtime, TextStreamEvent(text=updated.generated_text))

        return updated


def build_retrieval_pipeline() -> RagPipeline:
    """Build the declarative retrieval-only Chain-of-Responsibility pipeline."""
    return RagPipeline(
        [
            InputGuardrailStage(),
            PiiRedactionStage(direction="input"),
            QueryRewriteStage(),
            QueryEmbedStage(),
            SemanticCacheLookupStage(),
            HybridSearchStage(),
            SimilarityFilterAndAbstentionStage(),
            RerankStage(),
            ContextExpandAndDiversifyStage(),
            SemanticCacheStoreStage(),
        ]
    )


def build_chat_pipeline() -> RagPipeline:
    """Build the full RAG chat Chain-of-Responsibility pipeline."""
    return RagPipeline(
        [
            InputGuardrailStage(),
            PiiRedactionStage(direction="input"),
            SessionLoadStage(),
            QueryRewriteStage(),
            QueryEmbedStage(),
            SemanticCacheLookupStage(),
            HybridSearchStage(),
            SimilarityFilterAndAbstentionStage(),
            RerankStage(),
            ContextExpandAndDiversifyStage(),
            ContextBudgetAndPromptStage(),
            LlmStreamStage(),
            PiiRedactionStage(direction="output"),
            NliGroundingStage(),
            SemanticCacheStoreStage(),
        ]
    )
