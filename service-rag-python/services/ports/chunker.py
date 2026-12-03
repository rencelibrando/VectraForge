"""Abstract chunking strategy port and registry."""

from __future__ import annotations

from abc import ABC, abstractmethod
from typing import Dict, List

from schemas.contracts import DocumentChunk, NormalizedDocument


class BaseChunker(ABC):
    """Strategy interface splitting a ``NormalizedDocument`` into token-budgeted chunks."""

    strategy_name: str = ""

    @abstractmethod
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
        """Split ``doc`` into ordered ``DocumentChunk`` objects preserving segment metadata."""
        ...


class ChunkerRegistry:
    """Registry mapping chunking strategy identifiers to ``BaseChunker`` implementations."""

    def __init__(self) -> None:
        self._strategies: Dict[str, BaseChunker] = {}

    def register(self, chunker: BaseChunker) -> None:
        key = (chunker.strategy_name or "").strip().lower()
        if not key:
            raise ValueError("Chunker must define a non-empty strategy_name.")
        self._strategies[key] = chunker

    def get(self, strategy_name: str) -> BaseChunker:
        key = (strategy_name or "recursive").strip().lower()
        chunker = self._strategies.get(key)
        if chunker is None:
            available = ", ".join(sorted(self._strategies.keys())) or "<none>"
            raise KeyError(f"Unknown chunking strategy '{key}'. Registered: {available}")
        return chunker

    def list_strategies(self) -> List[str]:
        return sorted(self._strategies.keys())
