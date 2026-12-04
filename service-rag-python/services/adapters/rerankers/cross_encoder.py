"""Local sentence-transformers CrossEncoder reranker behind BaseReranker."""

from __future__ import annotations

import asyncio
import logging
import os
from collections import OrderedDict
from contextlib import nullcontext
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

from core.config import MAX_LOADED_LOCAL_RERANKERS, resolve_embedding_device
from core.runtime_executors import local_cpu_inference_gate, run_cpu
from schemas.contracts import RetrievedChunk
from services.ports.reranker import BaseReranker

logger = logging.getLogger(__name__)

DEFAULT_CROSS_ENCODER_MODEL = "cross-encoder/ms-marco-MiniLM-L-6-v2"


def _is_offline_mode() -> bool:
    hf_off = os.getenv("HF_HUB_OFFLINE", "0").strip().lower() in ("1", "true", "yes")
    tr_off = os.getenv("TRANSFORMERS_OFFLINE", "0").strip().lower() in ("1", "true", "yes")
    return hf_off or tr_off


def _default_model_loader(model_name: str, device: str) -> Any:
    os.environ.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")
    os.environ.setdefault("TQDM_DISABLE", "1")
    os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
    from sentence_transformers import CrossEncoder

    return CrossEncoder(model_name, device=device, local_files_only=_is_offline_mode())


class CrossEncoderReranker(BaseReranker):
    """Lazy-loaded local CrossEncoder reranker with bounded LRU cache and CPU gating."""

    provider_name = "cross-encoder"

    def __init__(
        self,
        *,
        default_model: Optional[str] = None,
        device: Optional[str] = None,
        max_loaded_models: Optional[int] = None,
        batch_size: int = 16,
        model_loader: Optional[Callable[[str, str], Any]] = None,
    ) -> None:
        self._default_model = (
            default_model or os.getenv("CROSS_ENCODER_MODEL") or DEFAULT_CROSS_ENCODER_MODEL
        ).strip()
        self._device = device
        self._max_loaded_models = max(
            1,
            max_loaded_models
            if max_loaded_models is not None
            else int(os.getenv("MAX_LOADED_LOCAL_RERANKERS", str(MAX_LOADED_LOCAL_RERANKERS))),
        )
        self._batch_size = max(1, int(batch_size))
        self._model_loader = model_loader or _default_model_loader
        self._models: OrderedDict[str, Any] = OrderedDict()
        self._cache_lock = asyncio.Lock()
        self._locks: Dict[str, asyncio.Lock] = {}

    async def update_runtime_settings(
        self,
        *,
        device: Optional[str] = None,
        clear_cache: bool = False,
    ) -> int:
        """Hot-apply device changes and evict cached local CrossEncoder models."""
        changed = device is not None and device != self._device
        if device is not None:
            self._device = device
        evicted = 0
        if changed or clear_cache:
            async with self._cache_lock:
                evicted = len(self._models)
                self._models.clear()
        return evicted

    async def _get_model(self, model_name: str) -> Any:
        async with self._cache_lock:
            if model_name in self._models:
                self._models.move_to_end(model_name)
                return self._models[model_name]
            lock = self._locks.setdefault(model_name, asyncio.Lock())

        async with lock:
            async with self._cache_lock:
                if model_name in self._models:
                    self._models.move_to_end(model_name)
                    return self._models[model_name]

            target_device = self._device or resolve_embedding_device()
            loaded = await run_cpu(self._model_loader, model_name, target_device)

            async with self._cache_lock:
                while len(self._models) >= self._max_loaded_models:
                    evicted_name, evicted = self._models.popitem(last=False)
                    logger.info("Evicted local CrossEncoder model '%s' from LRU cache", evicted_name)
                    del evicted
                self._models[model_name] = loaded
                return loaded

    @staticmethod
    def _predict_sync(
        model: Any,
        pairs: Sequence[Tuple[str, str]],
        batch_size: int = 16,
    ) -> List[float]:
        try:
            import torch

            ctx = torch.inference_mode()
        except Exception:
            ctx = nullcontext()

        with ctx:
            try:
                raw_scores = model.predict(
                    list(pairs),
                    batch_size=batch_size,
                    show_progress_bar=False,
                )
            except TypeError:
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
        target_device = self._device or resolve_embedding_device()
        if target_device == "cpu":
            async with local_cpu_inference_gate.acquire(priority="high"):
                scores = await run_cpu(self._predict_sync, model, pairs, self._batch_size)
        else:
            scores = await run_cpu(self._predict_sync, model, pairs, self._batch_size)

        scored = [
            chunk.model_copy(update={"rerank_score": float(score)})
            for chunk, score in zip(chunks, scores)
        ]
        scored.sort(key=lambda item: float(item.rerank_score or 0.0), reverse=True)
        return scored[: min(int(top_k), len(scored))]
