"""Concrete ``BaseChunker`` strategy adapters and default ``ChunkerRegistry`` factory."""

from __future__ import annotations

from services.adapters.chunkers.content_hasher import (
    attach_content_hashes,
    compute_chunk_content_hash,
)
from services.adapters.chunkers.contextual_enricher import ContextualChunkEnricher
from services.adapters.chunkers.fixed_words_chunker import FixedWordsChunker
from services.adapters.chunkers.heading_chunker import HeadingChunker
from services.adapters.chunkers.hierarchical_context_chunker import HierarchicalContextChunker
from services.adapters.chunkers.parent_child_chunker import ParentChildChunker
from services.adapters.chunkers.proposition_chunker import PropositionChunker
from services.adapters.chunkers.recursive_chunker import RecursiveChunker
from services.adapters.chunkers.semantic_chunker import SemanticChunker
from services.adapters.chunkers.sentence_chunker import SentenceChunker
from services.adapters.chunkers.sentence_window_chunker import SentenceWindowChunker
from services.adapters.chunkers.structure_aware_chunker import StructureAwareChunker
from services.adapters.chunkers.tokenizer import count_tokens
from services.ports.chunker import ChunkerRegistry


def build_default_chunker_registry() -> ChunkerRegistry:
    """Instantiate a ``ChunkerRegistry`` with all 10 context-preserving strategies."""
    registry = ChunkerRegistry()
    for chunker in (
        RecursiveChunker(),
        HeadingChunker(),
        SentenceChunker(),
        FixedWordsChunker(),
        HierarchicalContextChunker(),
        ParentChildChunker(),
        SentenceWindowChunker(),
        SemanticChunker(),
        StructureAwareChunker(),
        PropositionChunker(),
    ):
        registry.register(chunker)
    return registry


__all__ = [
    "ContextualChunkEnricher",
    "FixedWordsChunker",
    "HeadingChunker",
    "HierarchicalContextChunker",
    "ParentChildChunker",
    "PropositionChunker",
    "RecursiveChunker",
    "SemanticChunker",
    "SentenceChunker",
    "SentenceWindowChunker",
    "StructureAwareChunker",
    "attach_content_hashes",
    "build_default_chunker_registry",
    "compute_chunk_content_hash",
    "count_tokens",
]
