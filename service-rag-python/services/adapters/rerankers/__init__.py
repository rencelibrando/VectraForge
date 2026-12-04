"""Default RerankerRegistry populated with all v1 reranker adapters."""

from __future__ import annotations

from typing import Optional

import httpx

from services.adapters.rerankers.cohere import CohereReranker
from services.adapters.rerankers.cross_encoder import CrossEncoderReranker
from services.adapters.rerankers.jina import JinaReranker
from services.adapters.rerankers.noop import NoOpReranker
from services.ports.reranker import BaseReranker, RerankerRegistry


def build_default_reranker_registry(
    *, http_client: Optional[httpx.AsyncClient] = None
) -> RerankerRegistry:
    """Create a RerankerRegistry pre-populated with v1 reranker adapters."""
    registry = RerankerRegistry()
    registry.register(NoOpReranker())
    registry.register(CohereReranker(http_client=http_client))
    registry.register(JinaReranker(http_client=http_client))
    registry.register(CrossEncoderReranker())
    return registry


default_reranker_registry = build_default_reranker_registry()

__all__ = [
    "BaseReranker",
    "CohereReranker",
    "CrossEncoderReranker",
    "JinaReranker",
    "NoOpReranker",
    "RerankerRegistry",
    "build_default_reranker_registry",
    "default_reranker_registry",
]
