"""Abstract port for tenant-isolated, versioned vector persistence & hybrid search."""

from __future__ import annotations

from abc import ABC, abstractmethod
from typing import Any, Dict, List, Optional

from schemas.contracts import DocumentChunk, RetrievedChunk


class BaseVectorStore(ABC):
    """Hexagonal port decoupling RAG orchestration from concrete vector DB drivers."""

    @abstractmethod
    async def upsert_chunks(self, chunks: List[DocumentChunk]) -> int:
        """Upsert embedded document chunks and return the number of rows written."""
        ...

    @abstractmethod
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
        """Run tenant-scoped hybrid semantic + lexical retrieval for an index version."""
        ...

    @abstractmethod
    async def delete_document_chunks(
        self, workspace_id: str, kb_id: str, document_id: str
    ) -> int:
        """Delete all chunks belonging to a single document within a workspace/KB."""
        ...

    @abstractmethod
    async def delete_index_version(
        self, workspace_id: str, kb_id: str, index_version: int
    ) -> int:
        """Delete all chunks for a specific KB index_version (used for swap cleanup or rollback)."""
        ...
