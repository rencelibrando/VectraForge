"""In-memory reference adapter implementing ``BaseVectorStore``.

Used by shared contract tests and isolated unit tests to verify behavioral parity
with ``PgVectorStore`` (tenant isolation, index_version scoping, JSONB ``@>``
metadata containment, multi-dimension embeddings, hybrid RRF fusion, and cleanup).
"""

from __future__ import annotations

import math
import re
from typing import Any, Dict, List, Optional, Sequence, Set

from schemas.contracts import (
    SUPPORTED_EMBEDDING_DIMS,
    DocumentChunk,
    RetrievedChunk,
)
from services.ports.vector_store import BaseVectorStore

_TOKEN_RE = re.compile(r"[a-z0-9]+", re.IGNORECASE)


def _tokenize_simple(text: str) -> List[str]:
    return [tok.lower() for tok in _TOKEN_RE.findall(text or "")]


def _cosine_similarity(a: Sequence[float], b: Sequence[float]) -> float:
    dot = 0.0
    norm_a = 0.0
    norm_b = 0.0
    for x, y in zip(a, b):
        fx = float(x)
        fy = float(y)
        dot += fx * fy
        norm_a += fx * fx
        norm_b += fy * fy
    if norm_a <= 0.0 or norm_b <= 0.0:
        return 0.0
    return dot / (math.sqrt(norm_a) * math.sqrt(norm_b))


def _jsonb_contains(container: Any, target: Any) -> bool:
    """Emulate PostgreSQL JSONB ``@>`` containment semantics."""
    if isinstance(target, dict):
        if not isinstance(container, dict):
            return False
        return all(
            key in container and _jsonb_contains(container[key], val)
            for key, val in target.items()
        )
    if isinstance(target, list):
        if not isinstance(container, list):
            return False
        return all(
            any(_jsonb_contains(item, elem) for item in container)
            for elem in target
        )
    return container == target


def _validate_vector(values: Sequence[float], expected_dim: int) -> List[float]:
    if expected_dim not in SUPPORTED_EMBEDDING_DIMS:
        raise ValueError(
            f"Unsupported embedding_dim {expected_dim}; expected one of {sorted(SUPPORTED_EMBEDDING_DIMS)}"
        )
    if len(values) != expected_dim:
        raise ValueError(
            f"Vector dimension mismatch: got {len(values)}, expected {expected_dim}"
        )
    out: List[float] = []
    for idx, raw in enumerate(values):
        val = float(raw)
        if not math.isfinite(val):
            raise ValueError(f"Non-finite vector value at index {idx}: {raw!r}")
        out.append(val)
    return out


class InMemoryVectorStore(BaseVectorStore):
    """Reference in-memory implementation of ``BaseVectorStore`` for tests."""

    def __init__(self, document_filenames: Optional[Dict[str, str]] = None) -> None:
        self._chunks: Dict[str, DocumentChunk] = {}
        self._document_filenames: Dict[str, str] = dict(document_filenames or {})

    def register_document_filename(self, document_id: str, filename: str) -> None:
        """Associate a document_id with a filename (mirrors ``kb_documents.filename``)."""
        self._document_filenames[document_id] = filename

    async def upsert_chunks(self, chunks: List[DocumentChunk]) -> int:
        if not chunks:
            return 0

        deduped: Dict[str, DocumentChunk] = {}
        for chunk in chunks:
            if chunk.embedding is None:
                raise ValueError(
                    f"Chunk '{chunk.chunk_id}' is missing an embedding vector."
                )
            validated = _validate_vector(chunk.embedding, chunk.embedding_dim)
            deduped[chunk.chunk_id] = chunk.model_copy(update={"embedding": validated})

        for chunk_id, chunk in deduped.items():
            self._chunks[chunk_id] = chunk
        return len(deduped)

    async def hybrid_search(
        self,
        *,
        workspace_id: str,
        kb_id: str,
        index_version: int,
        embedding_dim: int,
        query_embedding: List[float],
        query_text: str,
        top_k: int = 8,
        vector_weight: float = 1.0,
        fts_weight: float = 0.7,
        rrf_k: int = 60,
        metadata_filter: Optional[Dict[str, Any]] = None,
    ) -> List[RetrievedChunk]:
        if index_version < 1:
            raise ValueError("index_version must be >= 1")
        if top_k < 1:
            raise ValueError("top_k must be >= 1")
        if rrf_k < 1:
            raise ValueError("rrf_k must be >= 1")

        qvec = _validate_vector(query_embedding, embedding_dim)
        candidate_limit = max(top_k * 5, 40)

        eligible = [
            c
            for c in self._chunks.values()
            if c.workspace_id == workspace_id
            and c.kb_id == kb_id
            and c.index_version == index_version
            and c.embedding_dim == embedding_dim
            and (metadata_filter is None or _jsonb_contains(c.metadata, metadata_filter))
        ]
        if not eligible:
            return []

        # Vector ranking (sorted by cosine similarity desc)
        vec_scored = [
            (c.chunk_id, _cosine_similarity(c.embedding or [], qvec)) for c in eligible
        ]
        vec_scored.sort(key=lambda item: item[1], reverse=True)
        vec_top = vec_scored[:candidate_limit]
        vec_map: Dict[str, tuple[float, int]] = {
            cid: (sim, rank) for rank, (cid, sim) in enumerate(vec_top, start=1)
        }

        # Lexical FTS ranking (AND semantics over simple tokens, mirroring websearch_to_tsquery)
        q_tokens: Set[str] = set(_tokenize_simple(query_text))
        fts_scored: List[tuple[str, float]] = []
        if q_tokens:
            for c in eligible:
                doc_tokens = _tokenize_simple(c.content)
                doc_set = set(doc_tokens)
                if q_tokens.issubset(doc_set):
                    hits = sum(doc_tokens.count(tok) for tok in q_tokens)
                    score = hits / max(len(doc_tokens), 1)
                    fts_scored.append((c.chunk_id, float(score)))
            fts_scored.sort(key=lambda item: item[1], reverse=True)
        fts_top = fts_scored[:candidate_limit]
        fts_map: Dict[str, tuple[float, int]] = {
            cid: (score, rank) for rank, (cid, score) in enumerate(fts_top, start=1)
        }

        fused_ids = set(vec_map.keys()) | set(fts_map.keys())
        results: List[RetrievedChunk] = []
        for cid in fused_ids:
            chunk = self._chunks[cid]
            v_sim, v_rank = vec_map.get(cid, (0.0, 0))
            f_score, f_rank = fts_map.get(cid, (0.0, 0))
            rrf = (
                (vector_weight / (rrf_k + v_rank) if v_rank else 0.0)
                + (fts_weight / (rrf_k + f_rank) if f_rank else 0.0)
            )
            filename = self._document_filenames.get(
                chunk.document_id,
                str(chunk.metadata.get("filename") or chunk.document_id),
            )
            results.append(
                RetrievedChunk(
                    chunk_id=chunk.chunk_id,
                    document_id=chunk.document_id,
                    filename=filename,
                    chunk_index=chunk.chunk_index,
                    content=chunk.content,
                    metadata=dict(chunk.metadata or {}),
                    vector_similarity=float(v_sim),
                    fts_rank=float(f_score),
                    rrf_score=float(rrf),
                    rerank_score=None,
                )
            )

        results.sort(key=lambda r: (r.rrf_score, r.vector_similarity), reverse=True)
        return results[:top_k]

    async def delete_document_chunks(
        self, workspace_id: str, kb_id: str, document_id: str
    ) -> int:
        to_delete = [
            cid
            for cid, c in self._chunks.items()
            if c.workspace_id == workspace_id
            and c.kb_id == kb_id
            and c.document_id == document_id
        ]
        for cid in to_delete:
            del self._chunks[cid]
        return len(to_delete)

    async def delete_index_version(
        self, workspace_id: str, kb_id: str, index_version: int
    ) -> int:
        if index_version < 1:
            raise ValueError("index_version must be >= 1")
        to_delete = [
            cid
            for cid, c in self._chunks.items()
            if c.workspace_id == workspace_id
            and c.kb_id == kb_id
            and c.index_version == index_version
        ]
        for cid in to_delete:
            del self._chunks[cid]
        return len(to_delete)
