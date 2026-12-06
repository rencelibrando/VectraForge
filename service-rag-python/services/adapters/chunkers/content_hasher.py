"""I4: Deterministic chunk-level content hashing for vector reuse across updates and re-indexes."""

from __future__ import annotations

import hashlib
from typing import List

from schemas.contracts import DocumentChunk


def compute_chunk_content_hash(
    embed_text: str,
    embedding_model_id: str,
    embedding_dim: int,
) -> str:
    """Compute canonical SHA-256 over ``(model_id, dim, embed_text)`` for reuse lookup."""
    payload = f"{embedding_model_id.strip()}|{int(embedding_dim)}|{(embed_text or '').strip()}"
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def attach_content_hashes(
    chunks: List[DocumentChunk],
    *,
    embedding_model_id: str,
    embedding_dim: int,
) -> List[DocumentChunk]:
    """Return chunks with ``content_hash`` populated for all embeddable rows."""
    updated: List[DocumentChunk] = []
    for chunk in chunks:
        if chunk.chunk_role == "parent":
            updated.append(chunk.model_copy(update={"content_hash": None}))
            continue
        target_text = (chunk.embed_content or chunk.content or "").strip()
        digest = compute_chunk_content_hash(
            target_text,
            chunk.embedding_model_id or embedding_model_id,
            chunk.embedding_dim or embedding_dim,
        )
        updated.append(chunk.model_copy(update={"content_hash": digest}))
    return updated
