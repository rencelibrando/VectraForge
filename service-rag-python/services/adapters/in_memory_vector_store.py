"""In-memory reference adapter implementing ``BaseVectorStore``.

Used by shared contract tests and isolated unit tests to verify behavioral parity
with ``PgVectorStore`` (tenant isolation, index_version scoping, JSONB ``@>``
metadata containment, multi-dimension embeddings, hybrid RRF fusion, and cleanup).
"""

from __future__ import annotations

import math
import re
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

from schemas.contracts import (
    SUPPORTED_EMBEDDING_DIMS,
    DocumentChunk,
    RetrievedChunk,
)
from services.metadata_filter_dsl import matches_metadata_filter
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
        self._document_lifecycle: Dict[str, Dict[str, Any]] = {}
        self._disabled_chunks: Set[str] = set()

    def register_disabled_chunk(self, chunk_id: str, disabled: bool = True) -> None:
        """Toggle chunk-level soft suppression in memory to mirror ``document_chunks.is_disabled``."""
        if disabled:
            self._disabled_chunks.add(chunk_id)
        else:
            self._disabled_chunks.discard(chunk_id)

    def register_document_filename(self, document_id: str, filename: str) -> None:
        """Associate a document_id with a filename (mirrors ``kb_documents.filename``)."""
        self._document_filenames[document_id] = filename

    def register_document_lifecycle(
        self,
        document_id: str,
        *,
        lifecycle_status: str = "active",
        expires_at: Optional[Any] = None,
    ) -> None:
        """Register in-memory lifecycle metadata for expiry and archive parity testing."""
        self._document_lifecycle[document_id] = {
            "lifecycle_status": lifecycle_status,
            "expires_at": expires_at,
        }

    def _is_doc_active_for_search(
        self, document_id: str, exclude_expired_documents: bool
    ) -> bool:
        from datetime import datetime, timezone

        info = self._document_lifecycle.get(document_id)
        if not info:
            return True
        if info.get("lifecycle_status", "active") != "active":
            return False
        if not exclude_expired_documents:
            return True
        exp = info.get("expires_at")
        if exp is None:
            return True
        if isinstance(exp, str):
            norm = exp[:-1] + "+00:00" if exp.endswith("Z") else exp
            exp_dt = datetime.fromisoformat(norm)
        else:
            exp_dt = exp
        if exp_dt.tzinfo is None:
            exp_dt = exp_dt.replace(tzinfo=timezone.utc)
        return exp_dt > datetime.now(timezone.utc)

    async def upsert_chunks(self, chunks: List[DocumentChunk]) -> int:
        if not chunks:
            return 0

        deduped: Dict[str, DocumentChunk] = {}
        for chunk in chunks:
            if chunk.embedding is None:
                if chunk.chunk_role != "parent":
                    raise ValueError(
                        f"Chunk '{chunk.chunk_id}' is missing an embedding vector."
                    )
                deduped[chunk.chunk_id] = chunk.model_copy(update={"embedding": None})
            else:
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
        acl_groups: Optional[List[str]] = None,
        exclude_expired_documents: bool = True,
    ) -> List[RetrievedChunk]:
        if index_version < 1:
            raise ValueError("index_version must be >= 1")
        if top_k < 1:
            raise ValueError("top_k must be >= 1")
        if rrf_k < 1:
            raise ValueError("rrf_k must be >= 1")

        # Validate DSL and ACLs eagerly even when store has zero chunks
        matches_metadata_filter({}, metadata_filter, acl_groups=acl_groups)
        qvec = _validate_vector(query_embedding, embedding_dim)
        candidate_limit = max(top_k * 5, 40)

        eligible = [
            c
            for c in self._chunks.values()
            if c.workspace_id == workspace_id
            and c.kb_id == kb_id
            and c.index_version == index_version
            and c.embedding_dim == embedding_dim
            and c.chunk_role in ("standard", "child")
            and c.embedding is not None
            and c.chunk_id not in self._disabled_chunks
            and not c.metadata.get("_disabled", False)
            and self._is_doc_active_for_search(c.document_id, exclude_expired_documents)
            and matches_metadata_filter(c.metadata, metadata_filter, acl_groups=acl_groups)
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

        # Lexical FTS ranking (AND semantics over simple tokens, matching COALESCE(embed_content, content))
        q_tokens: Set[str] = set(_tokenize_simple(query_text))
        fts_scored: List[tuple[str, float]] = []
        if q_tokens:
            for c in eligible:
                doc_tokens = _tokenize_simple(c.embed_content or c.content)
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
                    chunk_role=chunk.chunk_role,
                    parent_chunk_id=chunk.parent_chunk_id,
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

    async def lookup_embeddings_by_hashes(
        self,
        *,
        workspace_id: str,
        kb_id: str,
        embedding_model_id: str,
        embedding_dim: int,
        content_hashes: Sequence[str],
    ) -> Dict[str, List[float]]:
        wanted = {h for h in content_hashes if h}
        if not wanted:
            return {}
        found: Dict[str, List[float]] = {}
        for c in self._chunks.values():
            if (
                c.workspace_id == workspace_id
                and c.kb_id == kb_id
                and c.embedding_model_id == embedding_model_id
                and c.embedding_dim == embedding_dim
                and c.content_hash in wanted
                and c.embedding is not None
                and c.content_hash not in found
            ):
                found[c.content_hash] = list(c.embedding)
        return found

    async def fetch_chunks_by_ids(
        self,
        *,
        workspace_id: str,
        kb_id: str,
        index_version: int,
        chunk_ids: Sequence[str],
    ) -> Dict[str, DocumentChunk]:
        wanted = {cid for cid in chunk_ids if cid}
        if not wanted:
            return {}
        return {
            c.chunk_id: c.model_copy(deep=True)
            for c in self._chunks.values()
            if c.workspace_id == workspace_id
            and c.kb_id == kb_id
            and c.index_version == index_version
            and c.chunk_id not in self._disabled_chunks
            and not c.metadata.get("_disabled", False)
            and c.chunk_id in wanted
        }

    async def fetch_neighbor_chunks(
        self,
        *,
        workspace_id: str,
        kb_id: str,
        index_version: int,
        pairs: Sequence[Tuple[str, int]],
    ) -> Dict[Tuple[str, int], DocumentChunk]:
        wanted = {(str(doc_id), int(idx)) for doc_id, idx in pairs if int(idx) >= 0}
        if not wanted:
            return {}
        out: Dict[Tuple[str, int], DocumentChunk] = {}
        for c in self._chunks.values():
            key = (c.document_id, c.chunk_index)
            if (
                c.workspace_id == workspace_id
                and c.kb_id == kb_id
                and c.index_version == index_version
                and c.chunk_role in ("standard", "child")
                and c.chunk_id not in self._disabled_chunks
                and not c.metadata.get("_disabled", False)
                and key in wanted
            ):
                out[key] = c.model_copy(deep=True)
        return out

    async def delete_stale_document_chunks(
        self,
        *,
        workspace_id: str,
        kb_id: str,
        document_id: str,
        index_version: int,
        keep_chunk_ids: Sequence[str],
    ) -> int:
        keep_set = set(keep_chunk_ids)
        to_delete = [
            cid
            for cid, c in self._chunks.items()
            if c.workspace_id == workspace_id
            and c.kb_id == kb_id
            and c.document_id == document_id
            and c.index_version == index_version
            and cid not in keep_set
        ]
        for cid in to_delete:
            del self._chunks[cid]
        return len(to_delete)
