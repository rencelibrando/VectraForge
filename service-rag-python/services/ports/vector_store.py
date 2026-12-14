"""Abstract port for tenant-isolated, versioned vector persistence & hybrid search."""

from __future__ import annotations

from abc import ABC, abstractmethod
from typing import Any, Dict, List, Optional, Sequence, Tuple

from schemas.contracts import DocumentChunk, RetrievedChunk


class BaseVectorStore(ABC):
    """Hexagonal port decoupling RAG orchestration from concrete vector DB drivers."""

    @abstractmethod
    async def upsert_chunks(self, chunks: List[DocumentChunk]) -> int:
        """Upsert document chunks (allowing ``embedding=None`` for parent chunks) and return rows written."""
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
        acl_groups: Optional[List[str]] = None,
        exclude_expired_documents: bool = True,
        lexical_query_mode: str = "websearch",
        exact_terms: Optional[Sequence[str]] = None,
        exact_metadata_values: Optional[Sequence[str]] = None,
        exact_metadata_keys: Optional[Sequence[str]] = None,
        exact_match_weight: float = 0.0,
    ) -> List[RetrievedChunk]:
        """Run tenant-scoped hybrid semantic + lexical + exact-lookup retrieval for an index version."""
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

    @abstractmethod
    async def lookup_embeddings_by_hashes(
        self,
        *,
        workspace_id: str,
        kb_id: str,
        embedding_model_id: str,
        embedding_dim: int,
        content_hashes: Sequence[str],
    ) -> Dict[str, List[float]]:
        """Look up reusable embeddings keyed by ``content_hash`` within the same KB & model."""
        ...

    @abstractmethod
    async def fetch_chunks_by_ids(
        self,
        *,
        workspace_id: str,
        kb_id: str,
        index_version: int,
        chunk_ids: Sequence[str],
    ) -> Dict[str, DocumentChunk]:
        """Fetch stored ``DocumentChunk`` rows (e.g., parent chunks) by ID."""
        ...

    @abstractmethod
    async def fetch_neighbor_chunks(
        self,
        *,
        workspace_id: str,
        kb_id: str,
        index_version: int,
        pairs: Sequence[Tuple[str, int]],
    ) -> Dict[Tuple[str, int], DocumentChunk]:
        """Batch-fetch standard/child neighbor chunks keyed by ``(document_id, chunk_index)``."""
        ...

    @abstractmethod
    async def fetch_chunks_by_metadata_values(
        self,
        *,
        workspace_id: str,
        kb_id: str,
        index_version: int,
        metadata_keys: Sequence[str],
        values: Sequence[str],
        limit: int = 12,
        metadata_filter: Optional[Dict[str, Any]] = None,
        acl_groups: Optional[List[str]] = None,
        exclude_expired_documents: bool = True,
    ) -> List[RetrievedChunk]:
        """Fetch active chunks matching exact metadata values while enforcing tenant/ACL filters."""
        ...

    @abstractmethod
    async def delete_stale_document_chunks(
        self,
        *,
        workspace_id: str,
        kb_id: str,
        document_id: str,
        index_version: int,
        keep_chunk_ids: Sequence[str],
    ) -> int:
        """Delete old chunks for a document/version not in ``keep_chunk_ids`` after staged replacement."""
        ...
