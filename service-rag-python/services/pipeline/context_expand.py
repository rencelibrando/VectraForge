"""Pipeline stage for parent hydration, sentence/neighbor expansion, and MMR diversity."""

from __future__ import annotations

from collections import defaultdict
import re
from typing import Any, Dict, List, Optional, Sequence, Tuple

from schemas.contracts import (
    CompanionGraphConfig,
    ContextState,
    DocumentChunk,
    RetrievedChunk,
)
from services.config_resolver import resolve_profile_retrieval_config
from services.metadata_filter_dsl import (
    MetadataFilterError,
    merge_metadata_filters,
    validate_acl_groups,
)
from services.pipeline.base import PipelineRuntime, PipelineStage
from services.pipeline.prompt_builder import build_citations

_WORD_RE = re.compile(r"[a-z0-9]+", re.IGNORECASE)
_MIN_OVERLAP_CHARS = 12
_MAX_OVERLAP_CHARS = 600


def _chunk_score(chunk: RetrievedChunk) -> float:
    if chunk.rerank_score is not None:
        return float(chunk.rerank_score)
    if chunk.rrf_score > 0.0:
        return float(chunk.rrf_score)
    return float(chunk.vector_similarity)


def merge_texts_with_overlap_dedupe(pieces: Sequence[str]) -> str:
    """Concatenate ordered adjacent chunk texts while stripping overlapping boundaries."""
    merged = ""
    for raw in pieces:
        text = str(raw or "").strip()
        if not text:
            continue
        if not merged:
            merged = text
            continue
        max_len = min(len(merged), len(text), _MAX_OVERLAP_CHARS)
        overlap = 0
        for cand in range(max_len, _MIN_OVERLAP_CHARS - 1, -1):
            if merged.endswith(text[:cand]):
                overlap = cand
                break
        if overlap > 0:
            merged = (merged + text[overlap:]).strip()
            continue
        merged_words = merged.split()
        next_words = text.split()
        max_words = min(len(merged_words), len(next_words), 48)
        word_overlap = 0
        for w_count in range(max_words, 2, -1):
            if [w.lower() for w in merged_words[-w_count:]] == [
                w.lower() for w in next_words[:w_count]
            ]:
                word_overlap = w_count
                break
        if word_overlap > 0:
            tail = " ".join(next_words[word_overlap:]).strip()
            if tail:
                merged = f"{merged}\n{tail}"
        else:
            merged = f"{merged}\n{text}"
    return merged


def _apply_sentence_window(chunks: List[RetrievedChunk]) -> List[RetrievedChunk]:
    out: List[RetrievedChunk] = []
    for chunk in chunks:
        meta = dict(chunk.metadata or {})
        before = str(meta.get("window_before") or "").strip()
        after = str(meta.get("window_after") or "").strip()
        if not before and not after:
            out.append(chunk)
            continue
        assembled = merge_texts_with_overlap_dedupe([before, chunk.content, after])
        out.append(chunk.model_copy(update={"content": assembled}))
    return out


async def _hydrate_parents(
    chunks: List[RetrievedChunk],
    state: ContextState,
    runtime: PipelineRuntime,
) -> List[RetrievedChunk]:
    grouped: Dict[Tuple[str, int], List[str]] = defaultdict(list)
    for chunk in chunks:
        parent_id = chunk.parent_chunk_id or (chunk.metadata or {}).get("parent_chunk_id")
        if not parent_id:
            continue
        kb_id = str((chunk.metadata or {}).get("kb_id") or state.kb_id)
        ver = int((chunk.metadata or {}).get("index_version") or state.index_version)
        grouped[(kb_id, ver)].append(str(parent_id))

    if not grouped:
        return chunks

    parents_by_key: Dict[Tuple[str, str], DocumentChunk] = {}
    for (kb_id, ver), p_ids in grouped.items():
        fetched = await runtime.vector_store.fetch_chunks_by_ids(
            workspace_id=state.workspace_id,
            kb_id=kb_id,
            index_version=ver,
            chunk_ids=list(dict.fromkeys(p_ids)),
        )
        for pid, p_chunk in fetched.items():
            parents_by_key[(kb_id, pid)] = p_chunk

    hydrated: List[RetrievedChunk] = []
    seen_parent_pos: Dict[Tuple[str, str], int] = {}
    for chunk in chunks:
        parent_id = chunk.parent_chunk_id or (chunk.metadata or {}).get("parent_chunk_id")
        kb_id = str((chunk.metadata or {}).get("kb_id") or state.kb_id)
        if not parent_id or (kb_id, str(parent_id)) not in parents_by_key:
            hydrated.append(chunk)
            continue
        key = (kb_id, str(parent_id))
        if key in seen_parent_pos:
            idx = seen_parent_pos[key]
            existing = hydrated[idx]
            if _chunk_score(chunk) > _chunk_score(existing):
                hydrated[idx] = existing.model_copy(
                    update={
                        "vector_similarity": max(existing.vector_similarity, chunk.vector_similarity),
                        "fts_rank": max(existing.fts_rank, chunk.fts_rank),
                        "rrf_score": max(existing.rrf_score, chunk.rrf_score),
                        "rerank_score": _max_optional(existing.rerank_score, chunk.rerank_score),
                    }
                )
            continue

        parent = parents_by_key[key]
        merged_meta = {**dict(chunk.metadata or {}), **dict(parent.metadata or {})}
        for carry_key in ("kb_id", "kb_name", "index_version", "allowed_groups"):
            if carry_key in (chunk.metadata or {}):
                merged_meta[carry_key] = chunk.metadata[carry_key]
        seen_parent_pos[key] = len(hydrated)
        hydrated.append(
            RetrievedChunk(
                chunk_id=parent.chunk_id,
                document_id=parent.document_id,
                filename=chunk.filename,
                chunk_index=parent.chunk_index,
                chunk_role="parent",
                parent_chunk_id=None,
                content=parent.content,
                metadata=merged_meta,
                vector_similarity=chunk.vector_similarity,
                fts_rank=chunk.fts_rank,
                rrf_score=chunk.rrf_score,
                rerank_score=chunk.rerank_score,
            )
        )
    return hydrated


def _max_optional(a: Optional[float], b: Optional[float]) -> Optional[float]:
    if a is None:
        return b
    if b is None:
        return a
    return max(a, b)


def _chunk_neighbor_window(
    chunk: RetrievedChunk,
    default_window: int,
    profiles_by_slug: Dict[str, Dict[str, Any]],
    base_r_cfg: Dict[str, Any],
) -> int:
    if chunk.chunk_role == "parent":
        return 0
    slug = str((chunk.metadata or {}).get("profile_slug") or "").strip()
    prof = profiles_by_slug.get(slug) if slug else None
    if not prof:
        return default_window
    prof_r_cfg = resolve_profile_retrieval_config(base_r_cfg, prof)
    return max(0, min(2, int(prof_r_cfg.get("neighbor_window", default_window))))


async def _expand_neighbors(
    chunks: List[RetrievedChunk],
    state: ContextState,
    runtime: PipelineRuntime,
    window: int,
    profiles_by_slug: Optional[Dict[str, Dict[str, Any]]] = None,
) -> List[RetrievedChunk]:
    p_map = profiles_by_slug or {}
    base_r_cfg = state.retrieval_config or {}
    chunk_windows = [
        _chunk_neighbor_window(chunk, window, p_map, base_r_cfg) for chunk in chunks
    ]
    if not chunks or not any(w > 0 for w in chunk_windows):
        return chunks

    grouped_pairs: Dict[Tuple[str, int], List[Tuple[str, int]]] = defaultdict(list)
    for chunk, c_win in zip(chunks, chunk_windows):
        if c_win <= 0:
            continue
        kb_id = str((chunk.metadata or {}).get("kb_id") or state.kb_id)
        ver = int((chunk.metadata or {}).get("index_version") or state.index_version)
        for offset in range(-c_win, c_win + 1):
            target_idx = chunk.chunk_index + offset
            if target_idx >= 0:
                grouped_pairs[(kb_id, ver)].append((chunk.document_id, target_idx))

    if not grouped_pairs:
        return chunks

    neighbor_map: Dict[Tuple[str, str, int], DocumentChunk] = {}
    for (kb_id, ver), pairs in grouped_pairs.items():
        fetched = await runtime.vector_store.fetch_neighbor_chunks(
            workspace_id=state.workspace_id,
            kb_id=kb_id,
            index_version=ver,
            pairs=pairs,
        )
        for (doc_id, c_idx), row in fetched.items():
            neighbor_map[(kb_id, doc_id, c_idx)] = row

    covered_doc_indices: set[Tuple[str, str, int]] = set()
    expanded: List[RetrievedChunk] = []
    for chunk, c_win in zip(chunks, chunk_windows):
        if chunk.chunk_role == "parent" or c_win <= 0:
            expanded.append(chunk)
            continue
        kb_id = str((chunk.metadata or {}).get("kb_id") or state.kb_id)
        indices = list(range(max(0, chunk.chunk_index - c_win), chunk.chunk_index + c_win + 1))
        if (kb_id, chunk.document_id, chunk.chunk_index) in covered_doc_indices:
            continue

        ordered_texts: List[str] = []
        used_indices: List[int] = []
        for idx in indices:
            key = (kb_id, chunk.document_id, idx)
            if key in covered_doc_indices:
                continue
            if idx == chunk.chunk_index:
                ordered_texts.append(chunk.content)
                used_indices.append(idx)
            elif key in neighbor_map:
                ordered_texts.append(neighbor_map[key].content)
                used_indices.append(idx)

        for idx in used_indices:
            covered_doc_indices.add((kb_id, chunk.document_id, idx))

        merged_content = (
            merge_texts_with_overlap_dedupe(ordered_texts)
            if len(ordered_texts) > 1
            else chunk.content
        )
        expanded.append(chunk.model_copy(update={"content": merged_content}))
    return expanded


def _apply_mmr_diversity(
    chunks: List[RetrievedChunk],
    *,
    top_k: int,
    mmr_lambda: float,
) -> List[RetrievedChunk]:
    if len(chunks) <= 1:
        return chunks[:top_k]

    token_sets = [set(_WORD_RE.findall(c.content.lower())) for c in chunks]
    raw_scores = [_chunk_score(c) for c in chunks]
    max_s = max(raw_scores)
    min_s = min(raw_scores)
    span = (max_s - min_s) or 1.0
    rel_scores = [((s - min_s) / span) if max_s > min_s else 1.0 for s in raw_scores]

    selected_indices: List[int] = []
    remaining = list(range(len(chunks)))
    target_n = min(max(1, top_k), len(chunks))

    while remaining and len(selected_indices) < target_n:
        if not selected_indices:
            best_i = max(remaining, key=lambda idx: rel_scores[idx])
        else:
            best_i = remaining[0]
            best_val = float("-inf")
            for idx in remaining:
                cand_tokens = token_sets[idx]
                max_sim = 0.0
                for sel_idx in selected_indices:
                    sel_tokens = token_sets[sel_idx]
                    union = len(cand_tokens | sel_tokens)
                    if union > 0:
                        jacc = len(cand_tokens & sel_tokens) / union
                        if jacc > max_sim:
                            max_sim = jacc
                score = mmr_lambda * rel_scores[idx] - (1.0 - mmr_lambda) * max_sim
                if score > best_val:
                    best_val = score
                    best_i = idx
        selected_indices.append(best_i)
        remaining.remove(best_i)

    return [chunks[idx] for idx in selected_indices]


async def _expand_companion_graph(
    chunks: List[RetrievedChunk],
    state: ContextState,
    runtime: PipelineRuntime,
    profiles_by_slug: Optional[Dict[str, Dict[str, Any]]] = None,
) -> List[RetrievedChunk]:
    base_raw_cfg = (state.retrieval_config or {}).get("companion_graph")
    p_map = profiles_by_slug or {}
    enabled_profile_cfg = None
    if not (isinstance(base_raw_cfg, dict) and bool(base_raw_cfg.get("enabled", False))):
        for chunk in chunks:
            slug = str((chunk.metadata or {}).get("profile_slug") or "").strip()
            prof = p_map.get(slug) if slug else None
            if prof:
                prof_cg = ((prof.get("retrieval_config") or {}).get("companion_graph"))
                if isinstance(prof_cg, dict) and bool(prof_cg.get("enabled", False)):
                    enabled_profile_cfg = prof_cg
                    break
    raw_cfg = base_raw_cfg if (isinstance(base_raw_cfg, dict) and bool(base_raw_cfg.get("enabled", False))) else enabled_profile_cfg
    if not isinstance(raw_cfg, dict) or not bool(raw_cfg.get("enabled", False)):
        return chunks
    if not chunks:
        return chunks

    try:
        cfg = CompanionGraphConfig.model_validate(raw_cfg)
    except Exception:
        return chunks

    edges_lower: Dict[str, List[str]] = {
        k.strip().lower(): list(v) for k, v in cfg.edges.items() if k.strip()
    }
    if not edges_lower and not cfg.link_metadata_key:
        return chunks

    existing_ids_lower: set[str] = set()
    existing_chunk_ids: set[str] = {c.chunk_id for c in chunks}
    for c in chunks:
        meta = c.metadata or {}
        for key in cfg.id_metadata_keys:
            val = meta.get(key)
            if val is not None and str(val).strip():
                existing_ids_lower.add(str(val).strip().lower())

    targets_by_scope: Dict[Tuple[str, int], List[Tuple[str, str]]] = defaultdict(list)
    seen_targets: set[Tuple[str, str]] = set()
    total_planned = 0

    for seed in chunks[: cfg.seed_top_n]:
        meta = seed.metadata or {}
        kb_id = str(meta.get("kb_id") or state.kb_id)
        ver = int(meta.get("index_version") or state.index_version)

        seed_ids: List[str] = []
        for key in cfg.id_metadata_keys:
            val = meta.get(key)
            if val is not None and str(val).strip():
                seed_ids.append(str(val).strip())

        candidate_targets: List[Tuple[str, str]] = []
        for s_id in seed_ids:
            for target_id in edges_lower.get(s_id.lower(), []):
                candidate_targets.append((s_id, target_id))

        raw_linked = meta.get(cfg.link_metadata_key)
        linked_list: List[str] = []
        if isinstance(raw_linked, list):
            linked_list = [str(item).strip() for item in raw_linked if str(item or "").strip()]
        elif isinstance(raw_linked, str) and raw_linked.strip():
            linked_list = [raw_linked.strip()]
        seed_label = seed_ids[0] if seed_ids else seed.chunk_id
        for target_id in linked_list:
            candidate_targets.append((seed_label, target_id))

        for source_id, target_id in candidate_targets:
            norm = target_id.strip().lower()
            if not norm or norm in existing_ids_lower:
                continue
            scope_key = (kb_id, norm)
            if scope_key in seen_targets:
                continue
            seen_targets.add(scope_key)
            targets_by_scope[(kb_id, ver)].append((source_id, target_id))
            total_planned += 1
            if total_planned >= cfg.max_companions:
                break
        if total_planned >= cfg.max_companions:
            break

    if not targets_by_scope:
        return chunks

    try:
        merged_filter = merge_metadata_filters(
            (state.retrieval_config or {}).get("default_metadata_filter"),
            state.metadata_filter,
        )
        acl_groups = validate_acl_groups(
            state.acl_groups if state.acl_groups is not None else runtime.acl_groups
        )
    except MetadataFilterError:
        return chunks

    min_seed_score = min((_chunk_score(c) for c in chunks), default=0.0)
    companion_score = round(min_seed_score * 0.85, 6) if min_seed_score > 0.0 else 0.015

    fetched_companions: List[RetrievedChunk] = []
    for (kb_id, ver), pairs in targets_by_scope.items():
        target_vals = [t for _, t in pairs]
        source_by_target_lower = {t.lower(): s for s, t in pairs}
        rows = await runtime.vector_store.fetch_chunks_by_metadata_values(
            workspace_id=state.workspace_id,
            kb_id=kb_id,
            index_version=ver,
            metadata_keys=cfg.id_metadata_keys,
            values=target_vals,
            limit=cfg.max_companions,
            metadata_filter=merged_filter,
            acl_groups=acl_groups,
            exclude_expired_documents=state.exclude_expired_documents,
        )
        for row in rows:
            if row.chunk_id in existing_chunk_ids:
                continue
            existing_chunk_ids.add(row.chunk_id)
            row_meta = dict(row.metadata or {})
            row_meta.setdefault("kb_id", kb_id)
            row_meta.setdefault("index_version", ver)
            matched_source = None
            for key in cfg.id_metadata_keys:
                val = row_meta.get(key)
                if val is not None:
                    matched_source = source_by_target_lower.get(str(val).strip().lower())
                    if matched_source:
                        break
            if matched_source:
                row_meta["_companion_of"] = matched_source
            fetched_companions.append(
                row.model_copy(
                    update={
                        "metadata": row_meta,
                        "rrf_score": companion_score,
                    }
                )
            )
            if len(fetched_companions) >= cfg.max_companions:
                break
        if len(fetched_companions) >= cfg.max_companions:
            break

    if not fetched_companions:
        return chunks

    hydrated_companions = await _hydrate_parents(fetched_companions, state, runtime)
    deduped_companions: List[RetrievedChunk] = []
    seen_after_hydrate = {c.chunk_id for c in chunks}
    for comp in hydrated_companions:
        if comp.chunk_id in seen_after_hydrate:
            continue
        seen_after_hydrate.add(comp.chunk_id)
        deduped_companions.append(comp)
    return [*chunks, *deduped_companions[: cfg.max_companions]]


class ContextExpandAndDiversifyStage(PipelineStage):
    """Hydrate parents, assemble windows/neighbors, diversify with MMR, and expand companions."""

    name = "context_expand"

    async def run(self, state: ContextState, runtime: PipelineRuntime) -> ContextState:
        if state.abstained or state.cache_hit or not state.selected_chunks:
            return state

        r_cfg = state.retrieval_config or {}
        top_k = max(1, min(30, int(r_cfg.get("top_k") or 8)))
        neighbor_window = max(0, min(2, int(r_cfg.get("neighbor_window", 0))))
        mmr_enabled = bool(r_cfg.get("mmr_enabled", False))
        mmr_lambda = max(0.0, min(1.0, float(r_cfg.get("mmr_lambda", 0.7))))
        profiles_by_slug = {
            str(p.get("slug") or "").strip(): p
            for p in (runtime.profiles or [])
            if str(p.get("slug") or "").strip()
        }

        chunks = list(state.selected_chunks)
        chunks = await _hydrate_parents(chunks, state, runtime)
        chunks = _apply_sentence_window(chunks)
        chunks = await _expand_neighbors(
            chunks,
            state,
            runtime,
            neighbor_window,
            profiles_by_slug=profiles_by_slug,
        )
        if mmr_enabled:
            chunks = _apply_mmr_diversity(chunks, top_k=top_k, mmr_lambda=mmr_lambda)
        chunks = await _expand_companion_graph(
            chunks,
            state,
            runtime,
            profiles_by_slug=profiles_by_slug,
        )

        if state.mode == "retrieve":
            citations = build_citations(chunks)
            return state.model_copy(
                update={"selected_chunks": chunks, "citations": citations}
            )
        return state.model_copy(update={"selected_chunks": chunks})
