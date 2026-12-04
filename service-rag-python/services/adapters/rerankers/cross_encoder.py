"""Local sentence-transformers CrossEncoder reranker behind BaseReranker."""

from __future__ import annotations

import asyncio
import os
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

from core.config import resolve_embedding_device
from schemas.contracts import RetrievedChunk
from services.ports.reranker import BaseReranker

DEFAULT_CROSS_ENCODER_MODEL = "cross-encoder/ms-marco-MiniLM-L-6-v2"


def _default_model_loader(model_name: str, device: str) -> Any:
    from sentence_transformers import CrossEncoder

    return CrossEncoder(model_name, device=device)


class CrossEncoderReranker(BaseReranker):
    """Lazy-loaded local CrossEncoder reranker respecting EMBEDDING_DEVICE."""

    provider_name = "cross-encoder"

    def __init__(
        self,
        *,
        default_model: Optional[str] = None,
        device: Optional[str] = None,
        model_loader: Optional[Callable[[str, str], Any]] = None,
    ) -> None:
        self._default_model = (
            default_model or os.getenv("CROSS_ENCODER_MODEL") or DEFAULT_CROSS_ENCODER_MODEL
        ).strip()
        self._device = device
        self._model_loader = model_loader or _default_model_loader
        self._models: Dict[str, Any] = {}
        self._locks: Dict[str, asyncio.Lock] = {}

    async def _get_model(self, model_name: str) -> Any:
        if model_name in self._models:
            return self._models[model_name]

        lock = self._locks.setdefault(model_name, asyncio.Lock())
        async with lock:
            if model_name in self._models:
                return self._models[model_name]
            target_device = self._device or resolve_embedding_device()
            loaded = await asyncio.to_thread(self._model_loader, model_name, target_device)
            self._models[model_name] = loaded
            return loaded

    @staticmethod
    def _predict_sync(model: Any, pairs: Sequence[Tuple[str, str]]) -> List[float]:
        raw_scores = model.predict(list(pairs))
        return [float(score) for score in raw_scores]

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

        effective_model = (model_id or self._default_model).strip()
        model = await self._get_model(effective_model)
        pairs = [(query, chunk.content) for chunk in chunks]
        scores = await asyncio.to_thread(self._predict_sync, model, pairs)

        scored = [
            chunk.model_copy(deep=True, update={"rerank_score": float(score)})
            for chunk, score in zip(chunks, scores)
        ]
        scored.sort(key=lambda item: float(item.rerank_score or 0.0), reverse=True)
        return scored[: min(int(top_k), len(scored))]
