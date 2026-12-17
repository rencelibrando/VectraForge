"""C4: Semantic boundary chunker detecting cosine similarity drops across sentence windows."""

from __future__ import annotations

import logging
import math
from typing import Any, Dict, List, Optional, Sequence, Tuple

from schemas.contracts import DocumentChunk, KbChunkingConfig, NormalizedDocument
from services.adapters.chunkers.sentence_chunker import _split_sentences
from services.adapters.chunkers.structure_aware_chunker import split_text_structure_aware
from services.adapters.chunkers.tokenizer import (
    build_document_chunk,
    count_tokens,
    iter_effective_segments,
    validate_chunk_params,
)
from services.ports.chunker import BaseChunker, ChunkingContext

logger = logging.getLogger(__name__)

_EMBED_WINDOW_BATCH = 64


def _cosine_similarity(a: Sequence[float], b: Sequence[float]) -> float:
    dot = 0.0
    na = 0.0
    nb = 0.0
    for x, y in zip(a, b):
        fx = float(x)
        fy = float(y)
        dot += fx * fy
        na += fx * fx
        nb += fy * fy
    if na <= 0.0 or nb <= 0.0:
        return 0.0
    return dot / (math.sqrt(na) * math.sqrt(nb))


def _percentile(values: List[float], pct: int) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    if len(ordered) == 1:
        return ordered[0]
    rank = (max(0, min(100, pct)) / 100.0) * (len(ordered) - 1)
    lo = int(math.floor(rank))
    hi = min(len(ordered) - 1, lo + 1)
    frac = rank - lo
    return ordered[lo] * (1.0 - frac) + ordered[hi] * frac


class SemanticChunker(BaseChunker):
    """Splits text at embedding cosine-distance breakpoints while enforcing token bounds."""

    strategy_name: str = "semantic"

    def chunk(
        self,
        doc: NormalizedDocument,
        chunk_size: int = 512,
        chunk_overlap: int = 64,
        *,
        index_version: int = 1,
        embedding_model_id: str = "",
        embedding_dim: int = 768,
    ) -> List[DocumentChunk]:
        """Deterministic structure-aware fallback when called synchronously without an embedder."""
        validate_chunk_params(chunk_size, chunk_overlap)
        segments = iter_effective_segments(doc)
        if not segments:
            return []

        results: List[DocumentChunk] = []
        chunk_idx = 0
        for seg in segments:
            for piece, tok_count in split_text_structure_aware(
                seg.text, chunk_size, chunk_overlap
            ):
                if not piece.strip():
                    continue
                results.append(
                    build_document_chunk(
                        doc=doc,
                        chunk_index=chunk_idx,
                        content=piece,
                        metadata=dict(seg.metadata),
                        index_version=index_version,
                        embedding_model_id=embedding_model_id,
                        embedding_dim=embedding_dim,
                        token_count=tok_count,
                    )
                )
                chunk_idx += 1
        return results

    async def _embed_windows(
        self,
        windows: List[str],
        context: ChunkingContext,
        embedding_dim: int,
    ) -> List[List[float]]:
        embedder = context.embedder
        spec = context.embedding_spec
        if embedder is None or spec is None:
            return []

        all_vectors: List[List[float]] = []
        target_dim = context.target_dim or embedding_dim
        policy = embedder.resolve_execution_policy(spec, workspace_id=context.workspace_id)
        batch_size = max(1, policy.max_batch_size) if policy.is_remote else _EMBED_WINDOW_BATCH

        for start in range(0, len(windows), batch_size):
            batch = windows[start : start + batch_size]
            if not policy.is_remote and context.cpu_gate is not None:
                async with context.cpu_gate.acquire(priority="low"):
                    vecs = await embedder.embed(
                        batch,
                        spec,
                        mode="passage",
                        workspace_id=context.workspace_id,
                        target_dim=target_dim,
                        api_key=context.embed_api_key,
                        base_url=context.embed_base_url,
                        auth_header_name=context.embed_auth_header_name,
                        auth_header_prefix=context.embed_auth_header_prefix,
                        custom_headers=context.embed_custom_headers,
                    )
            else:
                vecs = await embedder.embed(
                    batch,
                    spec,
                    mode="passage",
                    workspace_id=context.workspace_id,
                    target_dim=target_dim,
                    api_key=context.embed_api_key,
                    base_url=context.embed_base_url,
                    auth_header_name=context.embed_auth_header_name,
                    auth_header_prefix=context.embed_auth_header_prefix,
                    custom_headers=context.embed_custom_headers,
                )
            all_vectors.extend(vecs)
        return all_vectors

    async def achunk(
        self,
        doc: NormalizedDocument,
        chunk_size: int = 512,
        chunk_overlap: int = 64,
        *,
        index_version: int = 1,
        embedding_model_id: str = "",
        embedding_dim: int = 768,
        context: Optional[ChunkingContext] = None,
    ) -> List[DocumentChunk]:
        validate_chunk_params(chunk_size, chunk_overlap)
        segments = iter_effective_segments(doc)
        if not segments:
            return []

        if context is None or context.embedder is None or context.embedding_spec is None:
            doc.warnings.append(
                "Semantic chunking lacked an embedder context and fell back to structure-aware splitting."
            )
            return self.chunk(
                doc,
                chunk_size,
                chunk_overlap,
                index_version=index_version,
                embedding_model_id=embedding_model_id,
                embedding_dim=embedding_dim,
            )

        cfg = context.chunking_config or KbChunkingConfig()
        min_tokens = min(int(cfg.semantic_min_chunk_tokens), max(16, chunk_size // 2))

        sentence_items: List[Tuple[str, Dict[str, Any]]] = []
        for seg in segments:
            for sent in _split_sentences(seg.text):
                if sent:
                    sentence_items.append((sent, dict(seg.metadata)))

        if len(sentence_items) <= 2:
            return self.chunk(
                doc,
                chunk_size,
                chunk_overlap,
                index_version=index_version,
                embedding_model_id=embedding_model_id,
                embedding_dim=embedding_dim,
            )

        windows = [
            " ".join(
                sentence_items[j][0]
                for j in range(max(0, i - 1), min(len(sentence_items), i + 2))
            )
            for i in range(len(sentence_items))
        ]

        try:
            vectors = await self._embed_windows(windows, context, embedding_dim)
        except Exception as exc:
            logger.warning("SemanticChunker embedding failed, falling back: %s", exc)
            doc.warnings.append(
                "Semantic boundary detection failed during embedding; fell back to structure-aware splitting."
            )
            return self.chunk(
                doc,
                chunk_size,
                chunk_overlap,
                index_version=index_version,
                embedding_model_id=embedding_model_id,
                embedding_dim=embedding_dim,
            )

        if len(vectors) != len(sentence_items):
            return self.chunk(
                doc,
                chunk_size,
                chunk_overlap,
                index_version=index_version,
                embedding_model_id=embedding_model_id,
                embedding_dim=embedding_dim,
            )

        distances = [
            1.0 - _cosine_similarity(vectors[i], vectors[i + 1])
            for i in range(len(vectors) - 1)
        ]
        threshold = _percentile(distances, int(cfg.semantic_breakpoint_percentile))

        groups: List[List[Tuple[str, Dict[str, Any]]]] = []
        current_group: List[Tuple[str, Dict[str, Any]]] = [sentence_items[0]]
        current_tokens = count_tokens(sentence_items[0][0])

        for idx in range(len(distances)):
            next_sent, next_meta = sentence_items[idx + 1]
            next_tok = count_tokens(next_sent)
            should_split = distances[idx] >= threshold and current_tokens >= min_tokens
            if should_split:
                groups.append(current_group)
                current_group = [(next_sent, next_meta)]
                current_tokens = next_tok
            else:
                current_group.append((next_sent, next_meta))
                current_tokens += next_tok + 1
        if current_group:
            groups.append(current_group)

        # Merge tiny trailing semantic block into previous block if within budget
        if len(groups) >= 2:
            tail_text = " ".join(s for s, _ in groups[-1])
            if count_tokens(tail_text) < min_tokens:
                merged_text = " ".join(s for s, _ in [*groups[-2], *groups[-1]])
                if count_tokens(merged_text) <= chunk_size:
                    groups[-2].extend(groups[-1])
                    groups.pop()

        results: List[DocumentChunk] = []
        chunk_idx = 0
        for group in groups:
            group_text = " ".join(s for s, _ in group).strip()
            group_meta = dict(group[0][1])
            for piece, tok_count in split_text_structure_aware(
                group_text, chunk_size, chunk_overlap
            ):
                clean = piece.strip()
                if not clean:
                    continue
                results.append(
                    build_document_chunk(
                        doc=doc,
                        chunk_index=chunk_idx,
                        content=clean,
                        metadata=dict(group_meta),
                        index_version=index_version,
                        embedding_model_id=embedding_model_id,
                        embedding_dim=embedding_dim,
                        token_count=tok_count,
                    )
                )
                chunk_idx += 1

        return results
