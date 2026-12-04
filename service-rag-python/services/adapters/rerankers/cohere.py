"""Cohere Rerank v2 adapter behind BaseReranker with SSRF protection."""

from __future__ import annotations

import os
from typing import Any, Dict, List, Optional

import httpx

from schemas.contracts import RetrievedChunk
from services.adapters.llm_providers.base import map_http_status_error, redact_secret
from services.ports.llm import LLMProviderError
from services.ports.reranker import BaseReranker
from services.ssrf import SSRFError, create_ssrf_safe_async_client, validate_outbound_url

DEFAULT_COHERE_BASE_URL = "https://api.cohere.com/v2"
DEFAULT_COHERE_RERANK_MODEL = "rerank-v3.5"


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

    def _build_url(self, base_url: Optional[str]) -> str:
        raw_base = (base_url or os.getenv("COHERE_RERANK_BASE_URL") or DEFAULT_COHERE_BASE_URL).strip()
        clean_base = raw_base.rstrip("/")
        url = clean_base if clean_base.endswith("/rerank") else f"{clean_base}/rerank"
        try:
            validate_outbound_url(url)
        except SSRFError as exc:
            raise LLMProviderError("SSRF_BLOCKED", exc.message, status_code=400) from exc
        return url

    async def _post_rerank(
        self,
        url: str,
        payload: Dict[str, Any],
        headers: Dict[str, str],
        api_key: str,
    ) -> Dict[str, Any]:
        if self._injected_client is not None:
            resp = await self._injected_client.post(url, json=payload, headers=headers)
        else:
            timeout = httpx.Timeout(self._timeout, connect=10.0)
            async with create_ssrf_safe_async_client(timeout=timeout) as client:
                resp = await client.post(url, json=payload, headers=headers)

        if resp.status_code >= 400:
            raise map_http_status_error(
                resp.status_code,
                resp.text,
                provider="cohere",
                api_key=api_key,
            )
        return resp.json()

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
        url = self._build_url(base_url)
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
            scored.append(chunks[idx].model_copy(deep=True, update={"rerank_score": score}))

        scored.sort(key=lambda item: float(item.rerank_score or 0.0), reverse=True)
        return scored[:limit]
