"""Standalone OpenAI-compatible remote GPU embedding worker for VectraForge."""

from __future__ import annotations

import asyncio
import hmac
import logging
import math
import os
from collections import OrderedDict
from contextlib import nullcontext
from typing import Any, Callable, Dict, List, Optional, Sequence, Union

from fastapi import FastAPI, Header, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

logger = logging.getLogger("vectraforge.embedding_worker")

DEFAULT_ALLOWED_MODELS = (
    "BAAI/bge-m3,"
    "intfloat/multilingual-e5-large-instruct,"
    "intfloat/multilingual-e5-base,"
    "BAAI/bge-large-en-v1.5,"
    "BAAI/bge-base-en-v1.5,"
    "BAAI/bge-small-en-v1.5,"
    "sentence-transformers/all-MiniLM-L6-v2"
)


def _env_bool(name: str, default: bool = False) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    return raw.strip().lower() in ("1", "true", "yes", "on")


def _parse_allowed_models(raw: Optional[str] = None) -> List[str]:
    val = raw if raw is not None else os.getenv("ALLOWED_EMBEDDING_MODELS", DEFAULT_ALLOWED_MODELS)
    return [item.strip() for item in val.split(",") if item.strip()]


def _l2_normalize(vec: Sequence[float]) -> List[float]:
    floats = [float(x) for x in vec]
    norm = math.sqrt(sum(x * x for x in floats))
    if norm <= 0.0:
        return floats
    return [x / norm for x in floats]


def _resolve_device() -> str:
    raw = os.getenv("EMBEDDING_DEVICE", "auto").strip().lower()
    if raw == "auto":
        try:
            import torch

            return "cuda" if torch.cuda.is_available() else "cpu"
        except Exception:
            return "cpu"
    return raw if raw in ("cpu", "cuda", "mps") else "cpu"


def _resolve_gpu_name(device: str) -> Optional[str]:
    if not device.startswith("cuda"):
        return None
    try:
        import torch

        if torch.cuda.is_available():
            return str(torch.cuda.get_device_name(0))
    except Exception:
        return None
    return None


def _default_model_loader(
    model_name: str,
    device: str,
    trust_remote_code: bool,
) -> Any:
    os.environ.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")
    os.environ.setdefault("TQDM_DISABLE", "1")
    os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
    from sentence_transformers import SentenceTransformer

    offline = _env_bool("HF_HUB_OFFLINE", False) or _env_bool("TRANSFORMERS_OFFLINE", False)
    return SentenceTransformer(
        model_name,
        device=device,
        trust_remote_code=trust_remote_code,
        local_files_only=offline,
    )


def _encode_sync(model: Any, texts: List[str], device: str, batch_size: int) -> List[List[float]]:
    try:
        import torch

        if device.startswith("cuda") and torch.cuda.is_available():
            dtype = torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16
            ctx = torch.autocast(device_type="cuda", dtype=dtype)
        else:
            ctx = nullcontext()
        inf_ctx = torch.inference_mode()
    except Exception:
        ctx = nullcontext()
        inf_ctx = nullcontext()

    with inf_ctx:
        with ctx:
            raw = model.encode(
                texts,
                batch_size=batch_size,
                normalize_embeddings=True,
                show_progress_bar=False,
            )
    if hasattr(raw, "tolist"):
        return [[float(v) for v in row] for row in raw.tolist()]
    return [[float(v) for v in row] for row in raw]


class EmbeddingsRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    model: str = Field(min_length=1, max_length=256)
    input: Union[str, List[str]]
    dimensions: Optional[int] = Field(default=None, ge=1, le=8192)
    encoding_format: Optional[str] = "float"


class WorkerModelManager:
    """Thread/async-safe bounded LRU model cache for the standalone embedding worker."""

    def __init__(
        self,
        *,
        allowed_models: Optional[List[str]] = None,
        max_loaded_models: Optional[int] = None,
        device: Optional[str] = None,
        allow_remote_code: Optional[bool] = None,
        batch_size: Optional[int] = None,
        model_loader: Optional[Callable[[str, str, bool], Any]] = None,
    ) -> None:
        self.allowed_models = (
            list(allowed_models) if allowed_models is not None else _parse_allowed_models()
        )
        self.max_loaded_models = max(
            1,
            max_loaded_models
            if max_loaded_models is not None
            else int(os.getenv("MAX_LOADED_MODELS", "2")),
        )
        self.device = device if device is not None else _resolve_device()
        self.allow_remote_code = (
            allow_remote_code
            if allow_remote_code is not None
            else _env_bool("ALLOW_TRUST_REMOTE_CODE_MODELS", False)
        )
        self.batch_size = max(
            1,
            batch_size if batch_size is not None else int(os.getenv("EMBED_BATCH_SIZE", "64")),
        )
        self._model_loader = model_loader or _default_model_loader
        self._cache: OrderedDict[str, Any] = OrderedDict()
        self._cache_lock = asyncio.Lock()
        self._model_locks: Dict[str, asyncio.Lock] = {}

    def is_model_allowed(self, model_id: str) -> bool:
        if "*" in self.allowed_models:
            return True
        return model_id in self.allowed_models

    def loaded_models(self) -> List[str]:
        return list(self._cache.keys())

    async def get_model(self, model_id: str) -> Any:
        if not self.is_model_allowed(model_id):
            raise HTTPException(
                status_code=403,
                detail=f"Model '{model_id}' is not in ALLOWED_EMBEDDING_MODELS.",
            )

        async with self._cache_lock:
            if model_id in self._cache:
                self._cache.move_to_end(model_id)
                return self._cache[model_id]
            lock = self._model_locks.setdefault(model_id, asyncio.Lock())

        async with lock:
            async with self._cache_lock:
                if model_id in self._cache:
                    self._cache.move_to_end(model_id)
                    return self._cache[model_id]

            model = await asyncio.to_thread(
                self._model_loader,
                model_id,
                self.device,
                self.allow_remote_code,
            )

            async with self._cache_lock:
                while len(self._cache) >= self.max_loaded_models:
                    evicted_name, evicted = self._cache.popitem(last=False)
                    logger.info("Evicted embedding model '%s' from worker LRU cache", evicted_name)
                    del evicted
                    if self.device.startswith("cuda"):
                        try:
                            import torch

                            torch.cuda.empty_cache()
                        except Exception:
                            pass
                self._cache[model_id] = model
                return model

    async def encode(
        self,
        model_id: str,
        texts: List[str],
        *,
        dimensions: Optional[int] = None,
    ) -> List[List[float]]:
        model = await self.get_model(model_id)
        vectors = await asyncio.to_thread(_encode_sync, model, texts, self.device, self.batch_size)
        if dimensions is not None:
            sliced: List[List[float]] = []
            for vec in vectors:
                if len(vec) < dimensions:
                    raise HTTPException(
                        status_code=400,
                        detail=f"Requested dimensions {dimensions} exceeds model output {len(vec)}.",
                    )
                sliced.append(_l2_normalize(vec[:dimensions]) if len(vec) > dimensions else vec)
            return sliced
        return vectors


def _verify_api_key(
    authorization: Optional[str],
    x_embedding_compute_key: Optional[str],
    expected_key: str,
) -> None:
    if not expected_key:
        raise HTTPException(
            status_code=503,
            detail="Worker EMBEDDING_WORKER_API_KEY is not configured.",
        )
    candidate = ""
    if x_embedding_compute_key and x_embedding_compute_key.strip():
        candidate = x_embedding_compute_key.strip()
    elif authorization and authorization.strip():
        raw = authorization.strip()
        if raw.lower().startswith("bearer "):
            candidate = raw[7:].strip()
        else:
            candidate = raw

    if not candidate or not hmac.compare_digest(
        candidate.encode("utf-8"),
        expected_key.encode("utf-8"),
    ):
        raise HTTPException(status_code=401, detail="Invalid or missing worker API key.")


def create_worker_app(
    *,
    model_manager: Optional[WorkerModelManager] = None,
    api_key: Optional[str] = None,
) -> FastAPI:
    """Create the standalone embedding worker FastAPI application."""
    application = FastAPI(title="VectraForge Embedding Compute Worker", version="1.0.0")
    application.state.model_manager = model_manager or WorkerModelManager()
    application.state.api_key_override = api_key

    def _expected_key(req: Request) -> str:
        override = getattr(req.app.state, "api_key_override", None)
        if override is not None:
            return str(override).strip()
        return os.getenv("EMBEDDING_WORKER_API_KEY", "").strip()

    @application.get("/health")
    async def health(
        request: Request,
        authorization: Optional[str] = Header(default=None),
        x_embedding_compute_key: Optional[str] = Header(default=None, alias="X-Embedding-Compute-Key"),
    ) -> Dict[str, Any]:
        if _env_bool("REQUIRE_HEALTH_AUTH", False):
            _verify_api_key(authorization, x_embedding_compute_key, _expected_key(request))
        mgr: WorkerModelManager = request.app.state.model_manager
        return {
            "status": "ok",
            "device": mgr.device,
            "gpu_name": _resolve_gpu_name(mgr.device),
            "loaded_models": mgr.loaded_models(),
            "allowed_models": mgr.allowed_models,
        }

    @application.get("/v1/models")
    async def list_models(
        request: Request,
        authorization: Optional[str] = Header(default=None),
        x_embedding_compute_key: Optional[str] = Header(default=None, alias="X-Embedding-Compute-Key"),
    ) -> Dict[str, Any]:
        _verify_api_key(authorization, x_embedding_compute_key, _expected_key(request))
        mgr: WorkerModelManager = request.app.state.model_manager
        loaded = set(mgr.loaded_models())
        return {
            "object": "list",
            "data": [
                {
                    "id": model_id,
                    "object": "model",
                    "owned_by": "vectraforge-embedding-worker",
                    "loaded": model_id in loaded,
                }
                for model_id in mgr.allowed_models
            ],
        }

    @application.post("/v1/embeddings")
    async def create_embeddings(
        payload: EmbeddingsRequest,
        request: Request,
        authorization: Optional[str] = Header(default=None),
        x_embedding_compute_key: Optional[str] = Header(default=None, alias="X-Embedding-Compute-Key"),
    ) -> Dict[str, Any]:
        _verify_api_key(authorization, x_embedding_compute_key, _expected_key(request))
        texts = [payload.input] if isinstance(payload.input, str) else list(payload.input)
        if not texts:
            raise HTTPException(status_code=400, detail="input must contain at least one text.")
        if len(texts) > 512:
            raise HTTPException(status_code=400, detail="Batch size exceeds maximum of 512 inputs.")

        mgr: WorkerModelManager = request.app.state.model_manager
        vectors = await mgr.encode(payload.model, texts, dimensions=payload.dimensions)
        approx_tokens = sum(max(1, len(t) // 4) for t in texts)
        return {
            "object": "list",
            "data": [
                {"object": "embedding", "index": idx, "embedding": vec}
                for idx, vec in enumerate(vectors)
            ],
            "model": payload.model,
            "usage": {
                "prompt_tokens": approx_tokens,
                "total_tokens": approx_tokens,
            },
        }

    return application


app = create_worker_app()
