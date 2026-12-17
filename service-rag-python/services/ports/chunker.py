"""Abstract chunking strategy port, async execution context, and registry."""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Dict, List, Optional

from core.runtime_executors import run_cpu
from schemas.contracts import (
    DocumentChunk,
    EmbeddingModelSpec,
    KbChunkingConfig,
    NormalizedDocument,
)

if TYPE_CHECKING:
    from services.ports.embedder import BaseEmbedder
    from services.ports.llm import BaseLLMProvider


@dataclass
class ChunkingContext:
    """Optional runtime config and service dependencies passed to chunkers."""

    chunking_config: KbChunkingConfig = field(default_factory=KbChunkingConfig)
    embedder: Optional["BaseEmbedder"] = None
    embedding_spec: Optional[EmbeddingModelSpec] = None
    target_dim: Optional[int] = None
    embed_api_key: Optional[str] = None
    embed_base_url: Optional[str] = None
    embed_auth_header_name: str = "Authorization"
    embed_auth_header_prefix: str = "Bearer "
    embed_custom_headers: Optional[Dict[str, str]] = None
    llm_provider: Optional["BaseLLMProvider"] = None
    cpu_gate: Optional[Any] = None
    chunk_id_prefix: Optional[str] = None
    workspace_id: Optional[str] = None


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
        """Async hook for strategies needing embedder/LLM I/O; defaults to off-loop ``chunk()``."""
        return await run_cpu(
            self.chunk,
            doc,
            chunk_size,
            chunk_overlap,
            index_version=index_version,
            embedding_model_id=embedding_model_id,
            embedding_dim=embedding_dim,
        )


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
