"""Concrete ``BaseChunker`` strategy adapters and default ``ChunkerRegistry`` factory."""

from __future__ import annotations

from services.adapters.chunkers.fixed_words_chunker import FixedWordsChunker
from services.adapters.chunkers.heading_chunker import HeadingChunker
from services.adapters.chunkers.recursive_chunker import RecursiveChunker
from services.adapters.chunkers.sentence_chunker import SentenceChunker
from services.adapters.chunkers.tokenizer import count_tokens
from services.ports.chunker import ChunkerRegistry


def build_default_chunker_registry() -> ChunkerRegistry:
    """Instantiate a ``ChunkerRegistry`` with all 4 v1 token-based strategies."""
    registry = ChunkerRegistry()
    for chunker in (
        RecursiveChunker(),
        HeadingChunker(),
        SentenceChunker(),
        FixedWordsChunker(),
    ):
        registry.register(chunker)
    return registry


__all__ = [
    "FixedWordsChunker",
    "HeadingChunker",
    "RecursiveChunker",
    "SentenceChunker",
    "build_default_chunker_registry",
    "count_tokens",
]
