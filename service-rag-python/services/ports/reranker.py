"""Abstract reranker port and registry."""

from __future__ import annotations

from abc import ABC, abstractmethod
from typing import Dict, List, Optional

from schemas.contracts import RetrievedChunk


class BaseReranker(ABC):
    """Hexagonal port for post-retrieval chunk reranking (NoOp, Cohere, Jina, CrossEncoder)."""

    provider_name: str = ""

    @abstractmethod
    async def rerank(
        self,
        query: str,
        chunks: List[RetrievedChunk],
        *,
        top_k: int = 8,
        api_key: Optional[str] = None,
        model_id: Optional[str] = None,
        base_url: Optional[str] = None,
    ) -> List[RetrievedChunk]:
        """Score and re-order ``chunks`` for ``query``, returning up to ``top_k`` items."""
        ...


class RerankerRegistry:
    """Registry mapping reranker names ('none', 'cohere', 'jina', 'cross-encoder') to adapters."""

    def __init__(self) -> None:
        self._adapters: Dict[str, BaseReranker] = {}

    def register(self, reranker: BaseReranker) -> None:
        key = (reranker.provider_name or "").strip().lower()
        if not key:
            raise ValueError("Reranker must define a non-empty provider_name.")
        self._adapters[key] = reranker

    def get(self, provider_name: str) -> BaseReranker:
        raw_key = (provider_name or "none").strip().lower()
        key = "none" if raw_key == "noop" else raw_key
        if key == "cross_encoder":
            key = "cross-encoder"
        adapter = self._adapters.get(key)
        if adapter is None:
            available = ", ".join(sorted(self._adapters.keys())) or "<none>"
            raise KeyError(f"Unknown reranker '{key}'. Registered: {available}")
        return adapter

    def list_providers(self) -> List[str]:
        return sorted(self._adapters.keys())
