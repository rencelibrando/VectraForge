"""Cohere Rerank v2 adapter behind BaseReranker with shared HTTP client and SSRF protection."""

from __future__ import annotations

import asyncio
import os
import random
from typing import Any, Dict, List, Optional

import httpx

from schemas.contracts import RetrievedChunk
from services.adapters.llm_providers.base import map_http_status_error, redact_secret
from services.ports.llm import LLMProviderError
from services.ports.reranker import BaseReranker
from services.ssrf import (
    SSRFError,
    SSRFSafeTransport,
    create_ssrf_safe_async_client,
    validate_outbound_url,
    validate_url_syntax_and_scheme,
)

DEFAULT_COHERE_BASE_URL = "https://api.cohere.com/v2"
DEFAULT_COHERE_RERANK_MODEL = "rerank-v3.5"
_TRANSIENT_STATUSES = frozenset({429, 502, 503, 504})
_RETRY_DELAYS = (0.25, 0.65)


class CohereReranker(BaseReranker):
    """Calls Cohere's /v2/rerank endpoint to re-score retrieved chunks."""

    provider_name = "cohere"

    def __init__(
        self,
        *,
        http_client: Optional[httpx.AsyncClient] = None,
        timeout_seconds: float = 20.0,
    ) -> None:
        self._injected_client = http_client
        self._timeout = float(timeout_seconds)

    def _resolve_api_key(self, explicit_key: Optional[str]) -> str:
        key = (explicit_key or os.getenv("PLATFORM_COHERE_API_KEY", "")).strip()
        if not key:
            raise LLMProviderError(
                "RERANKER_AUTH_MISSING",
                "Cohere reranker requires a workspace rerank API key or PLATFORM_COHERE_API_KEY.",
                status_code=400,
            )
        return key

    async def _build_and_validate_url(self, base_url: Optional[str]) -> str:
        raw_base = (base_url or os.getenv("COHERE_RERANK_BASE_URL") or DEFAULT_COHERE_BASE_URL).strip()
        clean_base = raw_base.rstrip("/")
        url = clean_base if clean_base.endswith("/rerank") else f"{clean_base}/rerank"
        uses_ssrf_transport = self._injected_client is not None and isinstance(
            getattr(self._injected_client, "_transport", None), SSRFSafeTransport
        )
        try:
            if uses_ssrf_transport:
                validate_url_syntax_and_scheme(url)
            else:
                await asyncio.to_thread(validate_outbound_url, url)
        except SSRFError as exc:
            raise LLMProviderError("SSRF_BLOCKED", exc.message, status_code=400) from exc
        return url

    async def _post_with_retry(
        self,
        client: httpx.AsyncClient,
        url: str,
        payload: Dict[str, Any],
        headers: Dict[str, str],
        api_key: str,
    ) -> Dict[str, Any]:
        req_timeout = httpx.Timeout(connect=10.0, read=self._timeout, write=15.0, pool=10.0)
        max_attempts = 1 + len(_RETRY_DELAYS)
        resp: Optional[httpx.Response] = None
        for attempt in range(max_attempts):
            try:
                resp = await client.post(
                    url,
                    json=payload,
                    headers=headers,
                    timeout=req_timeout,
                )
            except (httpx.ConnectError, httpx.RemoteProtocolError):
                if attempt < len(_RETRY_DELAYS):
                    await asyncio.sleep(_RETRY_DELAYS[attempt] + random.uniform(0.0, 0.15))
                    continue
                raise

            if resp.status_code < 400:
                return resp.json()

            if resp.status_code in _TRANSIENT_STATUSES and attempt < len(_RETRY_DELAYS):
                await asyncio.sleep(_RETRY_DELAYS[attempt] + random.uniform(0.0, 0.15))
                continue

            raise map_http_status_error(
                resp.status_code,
                resp.text,
                provider="cohere",
                api_key=api_key,
            )

        assert resp is not None
        return resp.json()

    async def _post_rerank(
        self,
        url: str,
        payload: Dict[str, Any],
        headers: Dict[str, str],
        api_key: str,
    ) -> Dict[str, Any]:
        if self._injected_client is not None:
            return await self._post_with_retry(
                self._injected_client, url, payload, headers, api_key
            )
        timeout = httpx.Timeout(connect=10.0, read=self._timeout, write=15.0, pool=10.0)
        async with create_ssrf_safe_async_client(timeout=timeout) as client:
            return await self._post_with_retry(client, url, payload, headers, api_key)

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

        resolved_key = self._resolve_api_key(api_key)
        url = await self._build_and_validate_url(base_url)
        effective_model = (
            model_id or os.getenv("COHERE_RERANK_MODEL") or DEFAULT_COHERE_RERANK_MODEL
        ).strip()
        limit = min(int(top_k), len(chunks))

        payload = {
            "model": effective_model,
            "query": query,
            "documents": [chunk.content for chunk in chunks],
            "top_n": limit,
        }
        headers = {
            "Authorization": f"Bearer {resolved_key}",
            "Content-Type": "application/json",
            "Accept": "application/json",
        }

        try:
            data = await self._post_rerank(url, payload, headers, resolved_key)
        except LLMProviderError:
            raise
        except SSRFError as exc:
            raise LLMProviderError("SSRF_BLOCKED", exc.message, status_code=400) from exc
        except httpx.TimeoutException as exc:
            raise LLMProviderError(
                "PROVIDER_TIMEOUT",
                "Cohere rerank request timed out.",
                status_code=504,
            ) from exc
        except Exception as exc:
            raise LLMProviderError(
                "PROVIDER_UNAVAILABLE",
                f"Cohere rerank request failed: {redact_secret(str(exc), resolved_key)}",
                status_code=502,
            ) from exc

        results = data.get("results") or []
        scored: List[RetrievedChunk] = []
        seen_indices: set[int] = set()
        for item in results:
            idx = item.get("index")
            if not isinstance(idx, int) or idx < 0 or idx >= len(chunks) or idx in seen_indices:
                continue
            seen_indices.add(idx)
            score = float(item.get("relevance_score", 0.0))
            scored.append(chunks[idx].model_copy(update={"rerank_score": score}))

        scored.sort(key=lambda item: float(item.rerank_score or 0.0), reverse=True)
        return scored[:limit]
