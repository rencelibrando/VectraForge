"""Pipeline stages for tenant-scoped semantic cache lookup and persistence."""

from __future__ import annotations

import logging
from typing import Any, Dict, Tuple

from schemas.contracts import (
    CitationItem,
    CitationsStreamEvent,
    ClaimVerdictItem,
    ContextState,
    RetrievedChunk,
    StatusStreamEvent,
    TextStreamEvent,
)
from services.metadata_filter_dsl import MetadataFilterError, merge_metadata_filters
from services.pipeline.base import PipelineInputError, PipelineRuntime, PipelineStage
from services.ports.semantic_cache import (
    compute_semantic_config_hash,
    compute_semantic_filter_hash,
)

logger = logging.getLogger(__name__)


def _cache_settings(state: ContextState) -> Dict[str, Any]:
    raw = (state.retrieval_config or {}).get("semantic_cache")
    return dict(raw) if isinstance(raw, dict) else {}


def _should_use_cache(state: ContextState, runtime: PipelineRuntime) -> bool:
    if runtime.semantic_cache is None:
        return False
    if state.abstained or state.short_circuit_response is not None:
        return False
    if state.bypass_cache or runtime.bypass_cache:
        return False
    if state.query_embedding is None:
        return False
    cfg = _cache_settings(state)
    if not bool(cfg.get("enabled", False)):
        return False
    if (
        state.mode == "chat"
        and len(state.history) > 0
        and not bool(cfg.get("cache_multi_turn", False))
    ):
        return False
    return True


def _build_scope_hashes(state: ContextState, runtime: PipelineRuntime) -> Tuple[str, str]:
    r_cfg = state.retrieval_config or {}
    try:
        merged_filter = merge_metadata_filters(
            r_cfg.get("default_metadata_filter"),
            state.metadata_filter,
        )
    except MetadataFilterError as exc:
        raise PipelineInputError(exc.code, exc.message, status_code=400) from exc

    acl_groups = state.acl_groups if state.acl_groups is not None else runtime.acl_groups
    primary_llm_id = runtime.primary_llm.config.id if runtime.primary_llm else None
    config_hash = compute_semantic_config_hash(
        mode=state.mode,
        kb_id=state.kb_id,
        index_version=state.index_version,
        embedding_model_id=state.embedding_model_id,
        embedding_dim=state.embedding_dim,
        retrieval_config=r_cfg,
        system_prompt=state.system_prompt,
        prompt_config=state.prompt_config,
        generation_config=state.generation_config,
        guardrail_config=state.guardrail_config,
        primary_llm_id=primary_llm_id,
        include_citations=state.include_citations,
        exclude_expired_documents=state.exclude_expired_documents,
    )
    filter_hash = compute_semantic_filter_hash(
        merged_filter=merged_filter,
        acl_groups=acl_groups,
    )
    return config_hash, filter_hash


class SemanticCacheLookupStage(PipelineStage):
    """Look up high-similarity cached retrieval or chat responses before DB/LLM work."""

    name = "semantic_cache_lookup"

    async def run(self, state: ContextState, runtime: PipelineRuntime) -> ContextState:
        if not _should_use_cache(state, runtime):
            return state

        cfg = _cache_settings(state)
        threshold = float(cfg.get("similarity_threshold", 0.96))
        config_hash, filter_hash = _build_scope_hashes(state, runtime)

        try:
            entry = await runtime.semantic_cache.lookup(  # type: ignore[union-attr]
                workspace_id=state.workspace_id,
                kb_id=state.kb_id,
                index_version=state.index_version,
                mode=state.mode,
                embedding_dim=state.embedding_dim,
                config_hash=config_hash,
                filter_hash=filter_hash,
                query_embedding=state.query_embedding or [],
                similarity_threshold=threshold,
            )
        except Exception as exc:
            logger.warning("Semantic cache lookup failed; continuing pipeline: %s", exc)
            return state

        if entry is None:
            return state

        payload = entry.response_payload
        chunks = [
            RetrievedChunk.model_validate(item)
            for item in (payload.get("selected_chunks") or [])
        ]
        citations = [
            CitationItem.model_validate(item)
            for item in (payload.get("citations") or [])
        ]
        verdicts = [
            ClaimVerdictItem.model_validate(item)
            for item in (payload.get("grounding_verdicts") or [])
        ]

        if runtime.emit is not None:
            await runtime.emit(
                StatusStreamEvent(
                    stage="semantic_cache",
                    message="Served verified answer from semantic cache.",
                )
            )
            if state.mode == "chat":
                if state.include_citations and citations:
                    await runtime.emit(CitationsStreamEvent(data=citations))
                text = str(payload.get("generated_text") or "")
                if text:
                    await runtime.emit(TextStreamEvent(text=text))

        return state.model_copy(
            update={
                "cache_hit": True,
                "selected_chunks": chunks,
                "citations": citations,
                "generated_text": str(payload.get("generated_text") or ""),
                "grounding_score": payload.get("grounding_score"),
                "grounding_status": payload.get("grounding_status"),
                "grounding_verdicts": verdicts,
                "provider": payload.get("provider") or "semantic_cache",
                "model_id": payload.get("model_id"),
                "abstained": bool(payload.get("abstained", False)),
                "abstention_reason": payload.get("abstention_reason"),
            }
        )


class SemanticCacheStoreStage(PipelineStage):
    """Persist non-abstained retrieval or chat results into the semantic cache."""

    name = "semantic_cache_store"

    async def run(self, state: ContextState, runtime: PipelineRuntime) -> ContextState:
        if state.cache_hit or not _should_use_cache(state, runtime):
            return state
        if state.mode == "chat" and not (state.generated_text or "").strip():
            return state

        cfg = _cache_settings(state)
        ttl_seconds = max(60, int(cfg.get("ttl_seconds", 3600)))
        config_hash, filter_hash = _build_scope_hashes(state, runtime)
        payload: Dict[str, Any] = {
            "selected_chunks": [c.model_dump(mode="json") for c in state.selected_chunks],
            "citations": [c.model_dump(mode="json") for c in state.citations],
        }
        if state.mode == "chat":
            payload.update(
                {
                    "generated_text": state.generated_text,
                    "grounding_score": state.grounding_score,
                    "grounding_status": state.grounding_status,
                    "grounding_verdicts": [
                        v.model_dump(mode="json") for v in state.grounding_verdicts
                    ],
                    "provider": state.provider,
                    "model_id": state.model_id,
                    "abstained": state.abstained,
                    "abstention_reason": state.abstention_reason,
                }
            )

        query_text = state.rewritten_query or state.sanitized_query or state.query
        try:
            await runtime.semantic_cache.store(  # type: ignore[union-attr]
                workspace_id=state.workspace_id,
                kb_id=state.kb_id,
                index_version=state.index_version,
                mode=state.mode,
                embedding_dim=state.embedding_dim,
                config_hash=config_hash,
                filter_hash=filter_hash,
                query_text=query_text,
                query_embedding=state.query_embedding or [],
                response_payload=payload,
                ttl_seconds=ttl_seconds,
            )
        except Exception as exc:
            logger.warning("Semantic cache store failed (non-fatal): %s", exc)
        return state
