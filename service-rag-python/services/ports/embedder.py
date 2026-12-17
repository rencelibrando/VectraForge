"""Abstract port for local, cloud, and custom embedding engines."""

from __future__ import annotations

from abc import ABC, abstractmethod
from typing import Dict, List, Literal, Optional

from schemas.contracts import EmbeddingExecutionPolicy, EmbeddingModelSpec


class BaseEmbedder(ABC):
    """Hexagonal port decoupling ingestion and retrieval from embedding providers."""

    def resolve_execution_policy(
        self,
        spec: EmbeddingModelSpec,
        *,
        workspace_id: Optional[str] = None,
    ) -> EmbeddingExecutionPolicy:
        """Describe whether ``spec`` runs locally or remotely and its batching concurrency."""
        is_remote = spec.deployment_type != "local"
        return EmbeddingExecutionPolicy(
            is_remote=is_remote,
            execution_mode="local",
            max_batch_size=64 if is_remote else 16,
            max_concurrent_requests=3 if is_remote else 1,
        )

    @abstractmethod
    async def embed(
        self,
        texts: List[str],
        spec: EmbeddingModelSpec,
        *,
        mode: Literal["query", "passage"] = "passage",
        workspace_id: Optional[str] = None,
        target_dim: Optional[int] = None,
        api_key: Optional[str] = None,
        base_url: Optional[str] = None,
        auth_header_name: str = "Authorization",
        auth_header_prefix: str = "Bearer ",
        custom_headers: Optional[Dict[str, str]] = None,
    ) -> List[List[float]]:
        """Generate L2-normalized embeddings for ``texts`` according to ``spec``."""
        ...

    async def embed_query(
        self,
        text: str,
        spec: EmbeddingModelSpec,
        *,
        workspace_id: Optional[str] = None,
        target_dim: Optional[int] = None,
        api_key: Optional[str] = None,
        base_url: Optional[str] = None,
        auth_header_name: str = "Authorization",
        auth_header_prefix: str = "Bearer ",
        custom_headers: Optional[Dict[str, str]] = None,
    ) -> List[float]:
        """Generate a single query embedding; adapters may apply tenant-scoped caching."""
        vectors = await self.embed(
            [text],
            spec,
            mode="query",
            workspace_id=workspace_id,
            target_dim=target_dim,
            api_key=api_key,
            base_url=base_url,
            auth_header_name=auth_header_name,
            auth_header_prefix=auth_header_prefix,
            custom_headers=custom_headers,
        )
        return vectors[0] if vectors else []
