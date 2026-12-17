"""Hardened multi-provider ``EmbeddingRouter`` implementing ``BaseEmbedder``.

Safeguards:
- Device policy via ``EMBEDDING_DEVICE`` (default ``cpu``, supports ``auto``/``cuda``/``mps``)
- Dedicated bounded CPU executor, ``torch.inference_mode()``, and priority CPU inference gate
- Per-model ``asyncio.Lock`` loading so downloading Model A never blocks cached Model B
- Bounded LRU local model cache (``MAX_LOADED_LOCAL_EMBEDDERS``)
- Bounded tenant-scoped LRU+TTL query-embedding cache (keyed by workspace, model, dim, text)
- ``ALLOW_TRUST_REMOTE_CODE_MODELS`` safety guard
- Provider-specific sub-batching, token budget splitting, and jittered transient retry backoff
- Header-only API key transport (Google Gemini uses ``x-goog-api-key``, never ``?key=``)
- SSRF-safe pooled ``httpx.AsyncClient`` with DNS pinning and ``follow_redirects=False``
- Extensible provider handler registry (OCP: register new cloud providers without editing ``embed()``)
"""

from __future__ import annotations

import asyncio
import logging
import math
import os
import random
import time
from collections import OrderedDict
from contextlib import nullcontext
from typing import Any, Awaitable, Callable, Dict, List, Literal, Optional, Sequence, Tuple

import httpx

from core.config import (
    QUERY_EMBED_CACHE_MAXSIZE,
    QUERY_EMBED_CACHE_TTL_SECONDS,
    resolve_embedding_device,
)
from core.runtime_executors import (
    LocalCpuInferenceGate,
    local_cpu_inference_gate,
    run_cpu,
)
from schemas.contracts import (
    SUPPORTED_EMBEDDING_DIMS,
    EmbeddingExecutionPolicy,
    EmbeddingModelSpec,
)
from services.adapters.embeddings.registry import (
    is_remote_code_allowed,
    resolve_platform_api_key,
)
from services.embedding_compute_manager import EmbeddingComputeManager
from services.ports.embedder import BaseEmbedder
from services.ports.embedding_compute import (
    EmbeddingComputeError,
    EmbeddingComputeUnavailableError,
    EmbeddingDimensionMismatchError,
)
from services.ssrf import (
    SSRFSafeTransport,
    create_ssrf_safe_async_client,
    resolve_and_validate_url_async,
    validate_url_syntax_and_scheme,
)

logger = logging.getLogger(__name__)

PROVIDER_MAX_BATCH: Dict[str, int] = {
    "openai": 256,
    "cohere": 96,
    "google_gemini": 100,
    "voyage": 128,
    "jina": 128,
    "mistral": 128,
    "custom_openai": 64,
    "ollama": 64,
    "lmstudio": 64,
    "vllm": 64,
}

# Approximate per-request token limits to avoid cloud API payload rejections
PROVIDER_MAX_BATCH_TOKENS: Dict[str, int] = {
    "openai": 250_000,
    "voyage": 100_000,
}

DEFAULT_OPENAI_COMPAT_BASES: Dict[str, str] = {
    "openai": "https://api.openai.com/v1",
    "mistral": "https://api.mistral.ai/v1",
    "jina": "https://api.jina.ai/v1",
    "ollama": "http://localhost:11434/v1",
    "lmstudio": "http://localhost:1234/v1",
    "vllm": "http://localhost:8001/v1",
}

RETRYABLE_STATUS_CODES = frozenset({429, 502, 503, 504})
_RETRYABLE_TRANSPORT_ERRORS = (
    httpx.ConnectError,
    httpx.ReadTimeout,
    httpx.RemoteProtocolError,
)


def _l2_normalize(vec: Sequence[float]) -> List[float]:
    floats = [float(x) for x in vec]
    norm = math.sqrt(sum(x * x for x in floats))
    if norm <= 0.0:
        return floats
    return [x / norm for x in floats]


def _maybe_l2_normalize(vec: Sequence[float], *, already_normalized: bool) -> List[float]:
    if already_normalized:
        floats = [float(x) for x in vec]
        norm_sq = sum(x * x for x in floats)
        if abs(norm_sq - 1.0) <= 1e-3:
            return floats
        if norm_sq <= 0.0:
            return floats
        norm = math.sqrt(norm_sq)
        return [x / norm for x in floats]
    return _l2_normalize(vec)


def _estimate_tokens(text: str) -> int:
    # Fast conservative token estimate (~3 chars/token) for batch size budgeting
    return max(1, (len(text) + 2) // 3)


def _split_batches(texts: List[str], provider: str) -> List[List[str]]:
    max_items = PROVIDER_MAX_BATCH.get(provider, 64)
    max_tokens = PROVIDER_MAX_BATCH_TOKENS.get(provider)

    if not max_tokens:
        return [texts[i : i + max_items] for i in range(0, len(texts), max_items)]

    batches: List[List[str]] = []
    current: List[str] = []
    current_tokens = 0
    for text in texts:
        t_est = _estimate_tokens(text)
        if current and (len(current) >= max_items or current_tokens + t_est > max_tokens):
            batches.append(current)
            current = []
            current_tokens = 0
        current.append(text)
        current_tokens += t_est
    if current:
        batches.append(current)
    return batches


def is_hf_offline_mode() -> bool:
    """Return True when either HF_HUB_OFFLINE or TRANSFORMERS_OFFLINE is enabled."""
    hf_off = os.getenv("HF_HUB_OFFLINE", "0").strip().lower() in ("1", "true", "yes")
    tr_off = os.getenv("TRANSFORMERS_OFFLINE", "0").strip().lower() in ("1", "true", "yes")
    return hf_off or tr_off


def _default_local_model_loader(
    model_name: str,
    device: str,
    trust_remote_code: bool,
    local_files_only: Optional[bool] = None,
) -> Any:
    os.environ.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")
    os.environ.setdefault("TQDM_DISABLE", "1")
    os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
    from sentence_transformers import SentenceTransformer

    offline = is_hf_offline_mode() if local_files_only is None else bool(local_files_only)
    return SentenceTransformer(
        model_name,
        device=device,
        trust_remote_code=trust_remote_code,
        local_files_only=offline,
    )


def _encode_local_sync(model: Any, prepared: List[str], batch_size: int = 16) -> Any:
    try:
        import torch

        ctx = torch.inference_mode()
    except Exception:
        ctx = nullcontext()

    with ctx:
        return model.encode(
            prepared,
            batch_size=batch_size,
            normalize_embeddings=True,
            show_progress_bar=False,
        )


ProviderBatchHandler = Callable[..., Awaitable[List[List[float]]]]
QueryCacheKey = Tuple[str, str, int, str, str]


class EmbeddingRouter(BaseEmbedder):
    """Concrete ``BaseEmbedder`` routing local, offloaded, cloud API, and custom BYOM embeddings."""

    def __init__(
        self,
        *,
        max_local_models: Optional[int] = None,
        device: Optional[str] = None,
        allow_remote_code: Optional[bool] = None,
        http_client: Optional[httpx.AsyncClient] = None,
        local_model_loader: Optional[Callable[[str, str, bool], Any]] = None,
        sleep_fn: Optional[Callable[[float], Awaitable[None]]] = None,
        max_retries: int = 4,
        query_cache_maxsize: Optional[int] = None,
        query_cache_ttl_seconds: Optional[float] = None,
        cpu_gate: Optional[LocalCpuInferenceGate] = None,
        compute_manager: Optional[EmbeddingComputeManager] = None,
    ) -> None:
        self.max_local_models = max(
            1,
            max_local_models
            if max_local_models is not None
            else int(os.getenv("MAX_LOADED_LOCAL_EMBEDDERS", "1")),
        )
        self.device = device if device is not None else resolve_embedding_device()
        self._allow_remote_code_override = allow_remote_code
        self._local_model_loader = local_model_loader or _default_local_model_loader
        self._sleep_fn = sleep_fn or asyncio.sleep
        self._max_retries = max(1, int(max_retries))
        self._cpu_gate = cpu_gate or local_cpu_inference_gate
        self._compute_manager = compute_manager

        self._cache: OrderedDict[str, Any] = OrderedDict()
        self._cache_lock = asyncio.Lock()
        self._model_locks: Dict[str, asyncio.Lock] = {}

        self._query_cache_maxsize = (
            max(0, int(query_cache_maxsize))
            if query_cache_maxsize is not None
            else max(
                0,
                int(os.getenv("QUERY_EMBED_CACHE_MAXSIZE", str(QUERY_EMBED_CACHE_MAXSIZE))),
            )
        )
        self._query_cache_ttl = (
            max(0.0, float(query_cache_ttl_seconds))
            if query_cache_ttl_seconds is not None
            else max(
                0.0,
                float(
                    os.getenv(
                        "QUERY_EMBED_CACHE_TTL_SECONDS",
                        str(QUERY_EMBED_CACHE_TTL_SECONDS),
                    )
                ),
            )
        )
        self._query_cache: OrderedDict[QueryCacheKey, Tuple[List[float], float]] = OrderedDict()

        self._owns_http = http_client is None
        self._http = http_client or create_ssrf_safe_async_client(
            timeout=httpx.Timeout(connect=10.0, read=60.0, write=30.0, pool=10.0),
        )
        self._uses_ssrf_transport = isinstance(
            getattr(self._http, "_transport", None), SSRFSafeTransport
        )

        # Extensible provider dispatch table (OCP)
        self._provider_handlers: Dict[str, ProviderBatchHandler] = {
            "openai": self._embed_openai_compat,
            "mistral": self._embed_openai_compat,
            "jina": self._embed_openai_compat,
            "custom_openai": self._embed_openai_compat,
            "ollama": self._embed_openai_compat,
            "lmstudio": self._embed_openai_compat,
            "vllm": self._embed_openai_compat,
            "cohere": self._embed_cohere,
            "voyage": self._embed_voyage,
            "google_gemini": self._embed_google_gemini,
        }

    @property
    def allow_remote_code(self) -> bool:
        if self._allow_remote_code_override is not None:
            return self._allow_remote_code_override
        return is_remote_code_allowed()

    def register_provider_handler(
        self, provider: str, handler: ProviderBatchHandler
    ) -> None:
        """Register an additional cloud/custom embedding provider handler (OCP)."""
        key = (provider or "").strip().lower()
        if not key:
            raise ValueError("Provider name must be non-empty.")
        self._provider_handlers[key] = handler

    def clear_query_cache(self) -> None:
        """Clear all tenant-scoped query embeddings from memory."""
        self._query_cache.clear()

    @property
    def compute_manager(self) -> Optional[EmbeddingComputeManager]:
        return self._compute_manager

    def set_compute_manager(self, manager: Optional[EmbeddingComputeManager]) -> None:
        """Attach or replace the Platform Owner compute offload manager and clear query cache."""
        self._compute_manager = manager
        self._query_cache.clear()

    def resolve_execution_policy(
        self,
        spec: EmbeddingModelSpec,
        *,
        workspace_id: Optional[str] = None,
    ) -> EmbeddingExecutionPolicy:
        """Resolve whether ``spec`` executes locally or via a remote compute offload target."""
        if self._compute_manager is not None:
            return self._compute_manager.resolve_execution_policy(spec, workspace_id=workspace_id)
        return super().resolve_execution_policy(spec, workspace_id=workspace_id)

    async def update_runtime_settings(
        self,
        *,
        device: Optional[str] = None,
        allow_remote_code: Optional[bool] = None,
        clear_local_cache: bool = False,
    ) -> int:
        """Hot-apply embedding device and remote-code policy, evicting cached models when needed."""
        evicted_count = 0
        device_changed = False
        if device is not None and device != self.device:
            self.device = device
            device_changed = True
        if allow_remote_code is not None:
            self._allow_remote_code_override = bool(allow_remote_code)

        if device_changed or clear_local_cache:
            async with self._cache_lock:
                evicted_count = len(self._cache)
                self._cache.clear()
            self._query_cache.clear()
            try:
                import torch

                if torch.cuda.is_available():
                    torch.cuda.empty_cache()
            except Exception:
                pass
            if evicted_count > 0:
                logger.info(
                    "Evicted %d cached local embedding model(s) after runtime config change (device=%s)",
                    evicted_count,
                    self.device,
                )
        return evicted_count

    async def evict_local_model(self, model_name: str) -> bool:
        """Evict a single cached local embedding model from memory if loaded."""
        clean = (model_name or "").strip()
        if not clean:
            return False
        async with self._cache_lock:
            removed = self._cache.pop(clean, None) is not None
        if removed:
            self._query_cache.clear()
            logger.info("Evicted local embedding model '%s' from memory cache", clean)
        return removed

    async def aclose(self) -> None:
        """Close the owned HTTP client and release cached local model references."""
        if self._owns_http and not self._http.is_closed:
            await self._http.aclose()
        self._query_cache.clear()
        async with self._cache_lock:
            self._cache.clear()

    async def _validate_provider_url_async(self, url: str) -> None:
        if self._uses_ssrf_transport:
            validate_url_syntax_and_scheme(url)
        else:
            await resolve_and_validate_url_async(url)

    async def _get_local_model(self, spec: EmbeddingModelSpec) -> Any:
        if spec.requires_remote_code and not self.allow_remote_code:
            raise ValueError(
                f"Model '{spec.id}' requires trust_remote_code=True, which is disabled "
                "(set ALLOW_TRUST_REMOTE_CODE_MODELS=true to permit)."
            )

        async with self._cache_lock:
            if spec.model_name in self._cache:
                self._cache.move_to_end(spec.model_name)
                return self._cache[spec.model_name]
            load_lock = self._model_locks.setdefault(spec.model_name, asyncio.Lock())

        # Per-model lock: downloading/loading Model A never blocks already-cached Model B
        async with load_lock:
            async with self._cache_lock:
                if spec.model_name in self._cache:
                    self._cache.move_to_end(spec.model_name)
                    return self._cache[spec.model_name]

            logger.info(
                "Loading local embedding model '%s' on device=%s (trust_remote_code=%s)",
                spec.model_name,
                self.device,
                spec.requires_remote_code,
            )
            model = await run_cpu(
                self._local_model_loader,
                spec.model_name,
                self.device,
                spec.requires_remote_code,
            )

            async with self._cache_lock:
                while len(self._cache) >= self.max_local_models:
                    evicted_name, evicted = self._cache.popitem(last=False)
                    logger.info("Evicted local embedding model '%s' from LRU cache", evicted_name)
                    del evicted
                    if self.device == "cuda":
                        try:
                            import torch

                            torch.cuda.empty_cache()
                        except Exception:
                            pass
                self._cache[spec.model_name] = model
                return model

    async def _post_with_retry(
        self,
        url: str,
        *,
        json_body: Dict[str, Any],
        headers: Dict[str, str],
    ) -> httpx.Response:
        last_resp: Optional[httpx.Response] = None
        last_exc: Optional[Exception] = None
        for attempt in range(self._max_retries):
            try:
                resp = await self._http.post(
                    url,
                    json=json_body,
                    headers=headers,
                    timeout=httpx.Timeout(connect=10.0, read=60.0, write=30.0, pool=10.0),
                )
            except _RETRYABLE_TRANSPORT_ERRORS as exc:
                last_exc = exc
                if attempt == self._max_retries - 1:
                    raise
                delay = 0.5 * (2**attempt) + random.uniform(0.0, 0.25)
                await self._sleep_fn(min(delay, 10.0))
                continue

            last_resp = resp
            if resp.status_code not in RETRYABLE_STATUS_CODES:
                resp.raise_for_status()
                return resp

            if attempt == self._max_retries - 1:
                resp.raise_for_status()

            retry_after = resp.headers.get("Retry-After")
            delay = 0.75 * (2**attempt) + random.uniform(0.0, 0.3)
            if retry_after:
                try:
                    delay = float(retry_after.strip())
                except ValueError:
                    pass
            await self._sleep_fn(min(max(0.0, delay), 15.0))

        if last_resp is not None:
            last_resp.raise_for_status()
        if last_exc is not None:
            raise last_exc
        raise RuntimeError("Embedding API retry loop exhausted")

    def _query_cache_get(self, key: QueryCacheKey) -> Optional[List[float]]:
        if self._query_cache_maxsize <= 0 or self._query_cache_ttl <= 0.0:
            return None
        entry = self._query_cache.get(key)
        if entry is None:
            return None
        vec, expires_at = entry
        if time.monotonic() >= expires_at:
            self._query_cache.pop(key, None)
            return None
        self._query_cache.move_to_end(key)
        return list(vec)

    def _query_cache_set(self, key: QueryCacheKey, vec: List[float]) -> None:
        if self._query_cache_maxsize <= 0 or self._query_cache_ttl <= 0.0:
            return
        now = time.monotonic()
        self._query_cache[key] = (list(vec), now + self._query_cache_ttl)
        self._query_cache.move_to_end(key)
        while len(self._query_cache) > self._query_cache_maxsize:
            self._query_cache.popitem(last=False)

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
        """Embed a single query with tenant-scoped LRU+TTL caching and high-priority CPU gating."""
        dim = int(target_dim or spec.dimensions)
        ws = (workspace_id or "").strip()
        normalized_text = (text or "").strip()
        policy = self.resolve_execution_policy(spec, workspace_id=ws or None)
        target_scope = policy.target_id or "local"
        cache_key: Optional[QueryCacheKey] = (
            (ws, spec.id, dim, target_scope, normalized_text) if ws and normalized_text else None
        )
        if cache_key is not None:
            cached = self._query_cache_get(cache_key)
            if cached is not None:
                return cached

        vectors = await self.embed(
            [text],
            spec,
            mode="query",
            workspace_id=ws or None,
            target_dim=target_dim,
            api_key=api_key,
            base_url=base_url,
            auth_header_name=auth_header_name,
            auth_header_prefix=auth_header_prefix,
            custom_headers=custom_headers,
        )
        if not vectors:
            return []
        result = vectors[0]
        if cache_key is not None and result:
            self._query_cache_set(cache_key, result)
        return result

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
        if not texts:
            return []

        dim = int(target_dim or spec.dimensions)
        if dim not in SUPPORTED_EMBEDDING_DIMS:
            raise ValueError(
                f"Unsupported embedding dimension: {dim}. "
                f"Expected one of {sorted(SUPPORTED_EMBEDDING_DIMS)}."
            )

        if target_dim is not None and target_dim != spec.dimensions:
            if not spec.supports_matryoshka:
                raise ValueError(
                    f"Model '{spec.id}' does not support Matryoshka dimension reduction "
                    f"(requested {target_dim}, native {spec.dimensions})."
                )
            if spec.matryoshka_dims and target_dim not in spec.matryoshka_dims:
                raise ValueError(
                    f"Requested Matryoshka dim {target_dim} not in supported dims "
                    f"{spec.matryoshka_dims} for model '{spec.id}'."
                )

        if spec.deployment_type == "local" and self._compute_manager is not None:
            plan = self._compute_manager.resolve_offload_plan(spec, workspace_id=workspace_id)
            if plan.should_offload:
                if plan.target is not None and plan.remote_model_id is not None:
                    try:
                        return await self._compute_manager.embed_with_target(
                            texts,
                            spec,
                            mode=mode,
                            dim=dim,
                            target=plan.target,
                            remote_model_id=plan.remote_model_id,
                            circuit_scope_key=plan.circuit_scope_key,
                        )
                    except EmbeddingComputeError as exc:
                        if (
                            plan.fallback_policy == "fallback_to_local"
                            and not isinstance(exc, EmbeddingDimensionMismatchError)
                        ):
                            logger.warning(
                                "Remote embedding compute failed for model '%s' on target '%s' (%s); "
                                "falling back to local execution.",
                                spec.id,
                                plan.target.name,
                                exc.code,
                            )
                            self._compute_manager.record_fallback_activation()
                        else:
                            raise
                else:
                    if plan.fallback_policy == "fallback_to_local":
                        logger.warning(
                            "Remote embedding compute unavailable for model '%s' (%s); "
                            "falling back to local execution.",
                            spec.id,
                            plan.unavailable_reason,
                        )
                        self._compute_manager.record_fallback_activation()
                    else:
                        raise EmbeddingComputeUnavailableError(
                            plan.unavailable_reason
                            or f"Remote embedding compute target for '{spec.id}' is unavailable.",
                            target_id=plan.target_id_hint,
                        )

        prefix = spec.query_prefix if mode == "query" else spec.passage_prefix
        prepared = [f"{prefix}{t}" if prefix else t for t in texts]

        if spec.deployment_type == "local":
            model = await self._get_local_model(spec)
            priority: Literal["high", "low"] = "high" if mode == "query" else "low"
            if self.device == "cpu":
                async with self._cpu_gate.acquire(priority=priority):
                    raw_vecs = await run_cpu(_encode_local_sync, model, prepared, 16)
            else:
                raw_vecs = await run_cpu(_encode_local_sync, model, prepared, 16)

            vecs: List[List[float]] = (
                raw_vecs.tolist() if hasattr(raw_vecs, "tolist") else [list(v) for v in raw_vecs]
            )
            normalized: List[List[float]] = []
            for vec in vecs:
                sliced_matryoshka = spec.supports_matryoshka and dim < len(vec)
                sliced = vec[:dim] if sliced_matryoshka else vec
                if len(sliced) != dim:
                    raise ValueError(
                        f"Local embedding model '{spec.id}' returned {len(sliced)}-d vector, expected {dim}-d."
                    )
                normalized.append(
                    _maybe_l2_normalize(sliced, already_normalized=not sliced_matryoshka)
                )
            return normalized

        resolved_api_key = api_key or resolve_platform_api_key(spec.provider)
        handler = self._provider_handlers.get(spec.provider)
        if handler is None:
            raise ValueError(f"Unsupported embedding provider: '{spec.provider}'.")

        if base_url:
            await self._validate_provider_url_async(base_url)

        batches = _split_batches(prepared, spec.provider)
        all_vectors: List[List[float]] = []
        for batch in batches:
            batch_vecs = await handler(
                batch,
                spec=spec,
                mode=mode,
                dim=dim,
                api_key=resolved_api_key,
                base_url=base_url,
                auth_header_name=auth_header_name,
                auth_header_prefix=auth_header_prefix,
                custom_headers=dict(custom_headers or {}),
            )
            for vec in batch_vecs:
                sliced = vec[:dim] if (spec.supports_matryoshka and dim < len(vec)) else vec
                if len(sliced) != dim:
                    raise ValueError(
                        f"Embedding provider '{spec.provider}' returned {len(sliced)}-d vector, expected {dim}-d."
                    )
                all_vectors.append(_l2_normalize(sliced))

        return all_vectors

    def _build_headers(
        self,
        *,
        spec: EmbeddingModelSpec,
        api_key: Optional[str],
        auth_header_name: str,
        auth_header_prefix: str,
        custom_headers: Dict[str, str],
    ) -> Dict[str, str]:
        headers: Dict[str, str] = {"Content-Type": "application/json", **custom_headers}
        if api_key and spec.provider != "google_gemini":
            headers[auth_header_name] = f"{auth_header_prefix}{api_key}"
        return headers

    async def _embed_openai_compat(
        self,
        texts: List[str],
        *,
        spec: EmbeddingModelSpec,
        mode: Literal["query", "passage"],
        dim: int,
        api_key: Optional[str],
        base_url: Optional[str],
        auth_header_name: str,
        auth_header_prefix: str,
        custom_headers: Dict[str, str],
    ) -> List[List[float]]:
        resolved_base = base_url or DEFAULT_OPENAI_COMPAT_BASES.get(spec.provider)
        if not resolved_base:
            raise ValueError(
                f"base_url is required for embedding provider '{spec.provider}'."
            )
        if not base_url:
            await self._validate_provider_url_async(resolved_base)

        url = f"{resolved_base.rstrip('/')}/embeddings"
        headers = self._build_headers(
            spec=spec,
            api_key=api_key,
            auth_header_name=auth_header_name,
            auth_header_prefix=auth_header_prefix,
            custom_headers=custom_headers,
        )
        payload: Dict[str, Any] = {"model": spec.model_name, "input": texts}
        if spec.provider == "openai" and spec.supports_matryoshka:
            payload["dimensions"] = dim
        elif spec.provider == "jina":
            payload["task"] = "retrieval.query" if mode == "query" else "retrieval.passage"
            payload["dimensions"] = dim

        resp = await self._post_with_retry(url, json_body=payload, headers=headers)
        body = resp.json()
        data = list(body["data"])
        data.sort(key=lambda item: item.get("index", 0))
        return [item["embedding"] for item in data]

    async def _embed_cohere(
        self,
        texts: List[str],
        *,
        spec: EmbeddingModelSpec,
        mode: Literal["query", "passage"],
        dim: int,
        api_key: Optional[str],
        base_url: Optional[str],
        auth_header_name: str,
        auth_header_prefix: str,
        custom_headers: Dict[str, str],
    ) -> List[List[float]]:
        resolved_base = (base_url or "https://api.cohere.com/v2").rstrip("/")
        url = f"{resolved_base}/embed"
        headers = self._build_headers(
            spec=spec,
            api_key=api_key,
            auth_header_name=auth_header_name,
            auth_header_prefix=auth_header_prefix,
            custom_headers=custom_headers,
        )
        payload: Dict[str, Any] = {
            "model": spec.model_name,
            "texts": texts,
            "input_type": "search_query" if mode == "query" else "search_document",
            "embedding_types": ["float"],
        }
        if spec.supports_matryoshka:
            payload["output_dimension"] = dim

        resp = await self._post_with_retry(url, json_body=payload, headers=headers)
        body = resp.json()
        embeddings = body["embeddings"]
        if isinstance(embeddings, dict):
            return list(embeddings["float"])
        return list(embeddings)

    async def _embed_voyage(
        self,
        texts: List[str],
        *,
        spec: EmbeddingModelSpec,
        mode: Literal["query", "passage"],
        dim: int,
        api_key: Optional[str],
        base_url: Optional[str],
        auth_header_name: str,
        auth_header_prefix: str,
        custom_headers: Dict[str, str],
    ) -> List[List[float]]:
        resolved_base = (base_url or "https://api.voyageai.com/v1").rstrip("/")
        url = f"{resolved_base}/embeddings"
        headers = self._build_headers(
            spec=spec,
            api_key=api_key,
            auth_header_name=auth_header_name,
            auth_header_prefix=auth_header_prefix,
            custom_headers=custom_headers,
        )
        payload: Dict[str, Any] = {
            "model": spec.model_name,
            "input": texts,
            "input_type": "query" if mode == "query" else "document",
        }
        if spec.supports_matryoshka:
            payload["output_dimension"] = dim

        resp = await self._post_with_retry(url, json_body=payload, headers=headers)
        body = resp.json()
        data = list(body["data"])
        data.sort(key=lambda item: item.get("index", 0))
        return [item["embedding"] for item in data]

    async def _embed_google_gemini(
        self,
        texts: List[str],
        *,
        spec: EmbeddingModelSpec,
        mode: Literal["query", "passage"],
        dim: int,
        api_key: Optional[str],
        base_url: Optional[str],
        auth_header_name: str,
        auth_header_prefix: str,
        custom_headers: Dict[str, str],
    ) -> List[List[float]]:
        resolved_base = (
            base_url or "https://generativelanguage.googleapis.com/v1beta"
        ).rstrip("/")
        # Header-only auth: never pass API key in URL query string
        url = f"{resolved_base}/models/{spec.model_name}:batchEmbedContents"
        headers: Dict[str, str] = {"Content-Type": "application/json", **custom_headers}
        if api_key:
            headers["x-goog-api-key"] = api_key

        task = "RETRIEVAL_QUERY" if mode == "query" else "RETRIEVAL_DOCUMENT"
        reqs = [
            {
                "model": f"models/{spec.model_name}",
                "content": {"parts": [{"text": t}]},
                "taskType": task,
                "outputDimensionality": dim,
            }
            for t in texts
        ]
        resp = await self._post_with_retry(
            url, json_body={"requests": reqs}, headers=headers
        )
        body = resp.json()
        return [item["values"] for item in body["embeddings"]]
