"""Shared HTTP transport, error mapping, and vector parsing for embedding compute adapters."""

from __future__ import annotations

import asyncio
import time
from typing import Any, Awaitable, Callable, Dict, List, Optional, Sequence
from urllib.parse import urlparse

import httpx

from services.adapters.llm_providers.base import (
    TRANSIENT_HTTP_STATUSES,
    compute_retry_backoff,
    extract_error_detail,
    redact_secret,
    sanitize_custom_headers,
)
from services.ports.embedding_compute import (
    BaseEmbeddingComputeProvider,
    EmbeddingComputeError,
    EmbeddingDimensionMismatchError,
)
from services.ports.llm import LLMProviderError
from services.ssrf import (
    SSRFError,
    SSRFSafeTransport,
    create_ssrf_safe_async_client,
    resolve_and_validate_url_async,
    validate_url_syntax_and_scheme,
)
from schemas.contracts import EmbeddingComputeProbeResponse, EmbeddingComputeTargetConfig

RETRYABLE_EMBED_TRANSPORT_ERRORS = (
    httpx.ConnectError,
    httpx.ReadTimeout,
    httpx.ConnectTimeout,
    httpx.RemoteProtocolError,
)


def parse_vector_matrix(raw: Any, *, provider: str, target_id: Optional[str] = None) -> List[List[float]]:
    """Normalize common vector response shapes into ``List[List[float]]``."""
    if isinstance(raw, list):
        if raw and all(isinstance(v, (int, float)) for v in raw):
            return [[float(v) for v in raw]]
        if raw and all(isinstance(item, dict) and "embedding" in item for item in raw):
            sorted_items = sorted(
                enumerate(raw),
                key=lambda pair: int(pair[1].get("index", pair[0])),
            )
            return [[float(x) for x in pair[1]["embedding"]] for pair in sorted_items]
        if all(isinstance(item, list) for item in raw):
            return [[float(x) for x in item] for item in raw]
    if isinstance(raw, dict):
        if isinstance(raw.get("data"), list):
            return parse_vector_matrix(raw["data"], provider=provider, target_id=target_id)
        if isinstance(raw.get("embeddings"), list):
            return parse_vector_matrix(raw["embeddings"], provider=provider, target_id=target_id)
        if isinstance(raw.get("vectors"), list):
            return parse_vector_matrix(raw["vectors"], provider=provider, target_id=target_id)
    raise EmbeddingComputeError(
        "PROVIDER_BAD_RESPONSE",
        f"Unexpected embedding response format from provider '{provider}'.",
        status_code=502,
        retryable=False,
        target_id=target_id,
    )


class BaseHttpEmbeddingComputeProvider(BaseEmbeddingComputeProvider):
    """Reusable SSRF-safe HTTP client base for remote embedding compute providers."""

    def __init__(
        self,
        *,
        http_client: Optional[httpx.AsyncClient] = None,
        sleep_fn: Optional[Callable[[float], Awaitable[None]]] = None,
        max_retries: int = 3,
    ) -> None:
        self._owns_http = http_client is None
        self._http = http_client or create_ssrf_safe_async_client(
            timeout=httpx.Timeout(connect=10.0, read=120.0, write=30.0, pool=10.0)
        )
        self._uses_ssrf_transport = isinstance(
            getattr(self._http, "_transport", None), SSRFSafeTransport
        )
        self._sleep_fn = sleep_fn or asyncio.sleep
        self._max_retries = max(1, int(max_retries))

    async def aclose(self) -> None:
        if self._owns_http and not self._http.is_closed:
            await self._http.aclose()

    async def _validate_url(self, url: str, target: EmbeddingComputeTargetConfig) -> str:
        clean = (url or "").strip()
        if not clean:
            raise EmbeddingComputeError(
                "PROVIDER_BAD_REQUEST",
                "Compute target endpoint_url is required.",
                status_code=400,
                retryable=False,
                target_id=target.id,
            )
        try:
            if self._uses_ssrf_transport:
                validate_url_syntax_and_scheme(clean)
            else:
                await resolve_and_validate_url_async(clean)
        except SSRFError as exc:
            raise EmbeddingComputeError(
                "SSRF_BLOCKED",
                str(exc),
                status_code=400,
                retryable=False,
                target_id=target.id,
            ) from exc
        parsed = urlparse(clean)
        if parsed.scheme not in ("http", "https"):
            raise EmbeddingComputeError(
                "SSRF_BLOCKED",
                f"Unsupported URL scheme '{parsed.scheme}'.",
                status_code=400,
                retryable=False,
                target_id=target.id,
            )
        return clean

    def _build_headers(self, target: EmbeddingComputeTargetConfig) -> Dict[str, str]:
        try:
            custom = sanitize_custom_headers(target.custom_headers)
        except LLMProviderError as exc:
            raise EmbeddingComputeError(
                exc.code,
                exc.message,
                status_code=exc.status_code,
                retryable=False,
                target_id=target.id,
            ) from exc
        headers: Dict[str, str] = {"Content-Type": "application/json", **custom}
        api_key = (target.api_key or "").strip()
        if api_key:
            header_name = (target.auth_header_name or "Authorization").strip() or "Authorization"
            prefix = target.auth_header_prefix if target.auth_header_prefix is not None else "Bearer "
            headers[header_name] = f"{prefix}{api_key}"
        return headers

    def _build_timeout(self, target: EmbeddingComputeTargetConfig) -> httpx.Timeout:
        return httpx.Timeout(
            connect=float(target.connect_timeout_seconds),
            read=float(target.read_timeout_seconds),
            write=30.0,
            pool=10.0,
        )

    def _map_http_error(
        self,
        status_code: int,
        body_text: str,
        target: EmbeddingComputeTargetConfig,
    ) -> EmbeddingComputeError:
        detail = redact_secret(extract_error_detail(body_text), target.api_key)
        if 300 <= status_code < 400:
            return EmbeddingComputeError(
                "SSRF_BLOCKED",
                f"Compute target '{target.name}' attempted an HTTP redirect ({status_code}), which is blocked.",
                status_code=400,
                retryable=False,
                target_id=target.id,
            )
        if status_code in (401, 403):
            return EmbeddingComputeError(
                "PROVIDER_AUTH_FAILED",
                f"Authentication failed for compute target '{target.name}': {detail}",
                status_code=401,
                retryable=False,
                target_id=target.id,
            )
        if status_code == 404:
            return EmbeddingComputeError(
                "PROVIDER_MODEL_NOT_FOUND",
                f"Endpoint or model not found on compute target '{target.name}': {detail}",
                status_code=404,
                retryable=False,
                target_id=target.id,
            )
        if status_code == 429:
            return EmbeddingComputeError(
                "PROVIDER_RATE_LIMITED",
                f"Rate limit exceeded on compute target '{target.name}': {detail}",
                status_code=429,
                retryable=True,
                target_id=target.id,
            )
        if status_code in (400, 413, 422):
            return EmbeddingComputeError(
                "PROVIDER_BAD_REQUEST",
                f"Compute target '{target.name}' rejected the request ({status_code}): {detail}",
                status_code=400,
                retryable=False,
                target_id=target.id,
            )
        return EmbeddingComputeError(
            "PROVIDER_UPSTREAM_ERROR",
            f"Compute target '{target.name}' returned HTTP {status_code}: {detail}",
            status_code=502,
            retryable=True,
            target_id=target.id,
        )

    async def _request_json(
        self,
        method: str,
        url: str,
        *,
        target: EmbeddingComputeTargetConfig,
        json_body: Optional[Any] = None,
        extra_headers: Optional[Dict[str, str]] = None,
        retry_on_statuses: Sequence[int] = (),
    ) -> Dict[str, Any] | List[Any]:
        validated_url = await self._validate_url(url, target)
        headers = self._build_headers(target)
        if extra_headers:
            headers.update(extra_headers)
        timeout = self._build_timeout(target)
        retry_statuses = TRANSIENT_HTTP_STATUSES | frozenset(retry_on_statuses)

        last_error: Optional[EmbeddingComputeError] = None
        for attempt in range(self._max_retries):
            try:
                if method.upper() == "GET":
                    resp = await self._http.get(
                        validated_url,
                        headers=headers,
                        timeout=timeout,
                        follow_redirects=False,
                    )
                elif method.upper() == "PUT":
                    resp = await self._http.put(
                        validated_url,
                        json=json_body,
                        headers=headers,
                        timeout=timeout,
                        follow_redirects=False,
                    )
                else:
                    resp = await self._http.post(
                        validated_url,
                        json=json_body,
                        headers=headers,
                        timeout=timeout,
                        follow_redirects=False,
                    )
            except SSRFError as exc:
                raise EmbeddingComputeError(
                    "SSRF_BLOCKED",
                    str(exc),
                    status_code=400,
                    retryable=False,
                    target_id=target.id,
                ) from exc
            except RETRYABLE_EMBED_TRANSPORT_ERRORS as exc:
                safe_msg = redact_secret(str(exc), target.api_key)
                last_error = EmbeddingComputeError(
                    "PROVIDER_TIMEOUT" if isinstance(exc, httpx.TimeoutException) else "PROVIDER_TRANSPORT_ERROR",
                    f"Transport error reaching compute target '{target.name}': {safe_msg}",
                    status_code=504 if isinstance(exc, httpx.TimeoutException) else 502,
                    retryable=True,
                    target_id=target.id,
                )
                if attempt == self._max_retries - 1:
                    raise last_error from exc
                await self._sleep_fn(compute_retry_backoff(0.35 * (2**attempt)))
                continue
            except httpx.HTTPError as exc:
                safe_msg = redact_secret(str(exc), target.api_key)
                raise EmbeddingComputeError(
                    "PROVIDER_TRANSPORT_ERROR",
                    f"HTTP error reaching compute target '{target.name}': {safe_msg}",
                    status_code=502,
                    retryable=True,
                    target_id=target.id,
                ) from exc

            if 200 <= resp.status_code < 300:
                try:
                    return resp.json()
                except Exception as exc:
                    raise EmbeddingComputeError(
                        "PROVIDER_BAD_RESPONSE",
                        f"Compute target '{target.name}' returned invalid JSON.",
                        status_code=502,
                        retryable=False,
                        target_id=target.id,
                    ) from exc

            mapped = self._map_http_error(resp.status_code, resp.text, target)
            if resp.status_code not in retry_statuses or attempt == self._max_retries - 1:
                raise mapped
            last_error = mapped
            await self._sleep_fn(compute_retry_backoff(0.5 * (2**attempt), resp.headers))

        if last_error is not None:
            raise last_error
        raise EmbeddingComputeError(
            "PROVIDER_UPSTREAM_ERROR",
            f"Compute target '{target.name}' failed after retries.",
            status_code=502,
            retryable=True,
            target_id=target.id,
        )

    async def probe(
        self,
        target: EmbeddingComputeTargetConfig,
        *,
        catalog_model_id: str,
        remote_model_id: str,
        expected_dim: int,
    ) -> EmbeddingComputeProbeResponse:
        started = time.monotonic()
        try:
            vectors = await self.embed_batch(
                ["dimension probe"],
                remote_model_id=remote_model_id,
                mode="passage",
                target_dim=expected_dim,
                target=target,
            )
            latency_ms = max(0, int((time.monotonic() - started) * 1000))
            if not vectors or not vectors[0]:
                raise EmbeddingComputeError(
                    "PROVIDER_BAD_RESPONSE",
                    "Remote compute endpoint returned an empty vector during probe.",
                    status_code=502,
                    retryable=False,
                    target_id=target.id,
                )
            discovered = len(vectors[0])
            matched = discovered == expected_dim
            if not matched:
                return EmbeddingComputeProbeResponse(
                    ok=False,
                    provider=target.provider,
                    catalog_model_id=catalog_model_id,
                    remote_model_id=remote_model_id,
                    latency_ms=latency_ms,
                    discovered_dimensions=discovered,
                    expected_dimensions=expected_dim,
                    dimension_match=False,
                    error_code="EMBEDDING_DIMENSION_MISMATCH",
                    error=f"Expected {expected_dim}-d vector for '{catalog_model_id}', got {discovered}-d.",
                )
            return EmbeddingComputeProbeResponse(
                ok=True,
                provider=target.provider,
                catalog_model_id=catalog_model_id,
                remote_model_id=remote_model_id,
                latency_ms=latency_ms,
                discovered_dimensions=discovered,
                expected_dimensions=expected_dim,
                dimension_match=True,
            )
        except EmbeddingDimensionMismatchError as exc:
            latency_ms = max(0, int((time.monotonic() - started) * 1000))
            return EmbeddingComputeProbeResponse(
                ok=False,
                provider=target.provider,
                catalog_model_id=catalog_model_id,
                remote_model_id=remote_model_id,
                latency_ms=latency_ms,
                expected_dimensions=expected_dim,
                dimension_match=False,
                error_code=exc.code,
                error=redact_secret(exc.message, target.api_key),
            )
        except EmbeddingComputeError as exc:
            latency_ms = max(0, int((time.monotonic() - started) * 1000))
            return EmbeddingComputeProbeResponse(
                ok=False,
                provider=target.provider,
                catalog_model_id=catalog_model_id,
                remote_model_id=remote_model_id,
                latency_ms=latency_ms,
                expected_dimensions=expected_dim,
                dimension_match=False,
                error_code=exc.code,
                error=redact_secret(exc.message, target.api_key),
            )
