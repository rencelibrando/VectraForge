"""No-op reranker adapter preserving incoming retrieval order."""

from __future__ import annotations

from typing import List, Optional

from schemas.contracts import RetrievedChunk
from services.ports.reranker import BaseReranker


class NoOpReranker(BaseReranker):
    """Pass-through reranker that slices candidates to top_k without rescoring."""

    provider_name = "none"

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
        if not chunks or top_k <= 0:
            return []
        return [chunk.model_copy(deep=True) for chunk in chunks[: int(top_k)]]
