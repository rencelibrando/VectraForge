"""Deterministic fixed-window word chunker with exact ``tiktoken`` token counts."""

from __future__ import annotations

from typing import List

from schemas.contracts import DocumentChunk, NormalizedDocument
from services.adapters.chunkers.tokenizer import (
    build_document_chunk,
    count_tokens,
    iter_effective_segments,
    slice_by_tokens,
    validate_chunk_params,
)
from services.ports.chunker import BaseChunker


class FixedWordsChunker(BaseChunker):
    """Fixed word-window strategy for deterministic baseline benchmarking."""

    strategy_name: str = "fixed_words"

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
        validate_chunk_params(chunk_size, chunk_overlap)
        segments = iter_effective_segments(doc)
        if not segments:
            return []

        results: List[DocumentChunk] = []
        chunk_idx = 0
        step = max(1, chunk_size - chunk_overlap)

        for seg in segments:
            words = seg.text.split()
            if not words:
                continue

            for start in range(0, len(words), step):
                window_words = words[start : start + chunk_size]
                piece = " ".join(window_words).strip()
                if not piece:
                    continue

                # Enforce strict token cap even if words contain multi-token symbols/URLs
                if count_tokens(piece) > chunk_size:
                    sub_pieces = slice_by_tokens(piece, chunk_size, 0)
                else:
                    sub_pieces = [piece]

                for sub in sub_pieces:
                    results.append(
                        build_document_chunk(
                            doc=doc,
                            chunk_index=chunk_idx,
                            content=sub,
                            metadata=dict(seg.metadata),
                            index_version=index_version,
                            embedding_model_id=embedding_model_id,
                            embedding_dim=embedding_dim,
                        )
                    )
                    chunk_idx += 1

                if start + chunk_size >= len(words):
                    break

        return results
