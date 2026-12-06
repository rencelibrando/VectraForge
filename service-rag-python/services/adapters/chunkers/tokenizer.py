"""Shared ``tiktoken`` tokenization helpers and chunk builder utilities."""

from __future__ import annotations

from functools import lru_cache
from typing import Any, Dict, List, Optional

import tiktoken

from schemas.contracts import (
    ChunkRole,
    DocumentChunk,
    ExtractedSegment,
    NormalizedDocument,
)

DEFAULT_ENCODING_NAME = "cl100k_base"


@lru_cache(maxsize=4)
def get_tokenizer(encoding_name: str = DEFAULT_ENCODING_NAME) -> tiktoken.Encoding:
    return tiktoken.get_encoding(encoding_name)


def encode_tokens(text: str) -> List[int]:
    if not text:
        return []
    return get_tokenizer().encode(text, disallowed_special=())


def decode_tokens(tokens: List[int]) -> str:
    if not tokens:
        return ""
    return get_tokenizer().decode(tokens)


def count_tokens(text: str) -> int:
    return len(encode_tokens(text))


def validate_chunk_params(chunk_size: int, chunk_overlap: int) -> None:
    if chunk_size < 1:
        raise ValueError(f"chunk_size must be >= 1, got {chunk_size}.")
    if chunk_overlap < 0:
        raise ValueError(f"chunk_overlap must be >= 0, got {chunk_overlap}.")
    if chunk_overlap >= chunk_size:
        raise ValueError(
            f"chunk_overlap ({chunk_overlap}) must be strictly less than chunk_size ({chunk_size})."
        )


def slice_by_tokens(text: str, chunk_size: int, chunk_overlap: int) -> List[str]:
    """Fallback token-exact windowing when a single unit exceeds ``chunk_size``."""
    tokens = encode_tokens(text)
    if not tokens:
        return []
    step = max(1, chunk_size - chunk_overlap)
    pieces: List[str] = []
    for start in range(0, len(tokens), step):
        window = tokens[start : start + chunk_size]
        decoded = decode_tokens(window).strip()
        if decoded:
            pieces.append(decoded)
        if start + chunk_size >= len(tokens):
            break
    return pieces


def iter_effective_segments(doc: NormalizedDocument) -> List[ExtractedSegment]:
    """Return non-empty segments, synthesizing one from ``full_text`` if needed."""
    valid = [s for s in doc.segments if (s.text or "").strip()]
    if valid:
        return valid
    if (doc.full_text or "").strip():
        return [ExtractedSegment(text=doc.full_text.strip(), metadata={})]
    return []


def build_document_chunk(
    *,
    doc: NormalizedDocument,
    chunk_index: int,
    content: str,
    metadata: Dict[str, Any],
    index_version: int,
    embedding_model_id: str,
    embedding_dim: int,
    token_count: int | None = None,
    chunk_role: ChunkRole = "standard",
    parent_chunk_id: Optional[str] = None,
    embed_content: Optional[str] = None,
    content_hash: Optional[str] = None,
    chunk_id: Optional[str] = None,
) -> DocumentChunk:
    clean_content = content.strip()
    clean_embed = embed_content.strip() if isinstance(embed_content, str) and embed_content.strip() else None
    meta = dict(metadata)
    if doc.filename and "filename" not in meta:
        meta["filename"] = doc.filename

    resolved_tokens = (
        max(0, int(token_count))
        if token_count is not None
        else count_tokens(clean_content)
    )

    return DocumentChunk(
        chunk_id=chunk_id or f"{doc.document_id}_v{index_version}_c{chunk_index}",
        workspace_id=doc.workspace_id,
        kb_id=doc.kb_id,
        document_id=doc.document_id,
        index_version=index_version,
        chunk_index=chunk_index,
        chunk_role=chunk_role,
        parent_chunk_id=parent_chunk_id,
        content=clean_content,
        embed_content=clean_embed,
        content_hash=content_hash,
        token_count=resolved_tokens,
        metadata=meta,
        embedding_model_id=embedding_model_id,
        embedding_dim=embedding_dim,
        embedding=None,
    )
