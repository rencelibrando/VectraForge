"""Shared HTTP, normalization, and filtering helpers for model discovery adapters."""

from __future__ import annotations

from typing import Any, Dict, List, Optional

import httpx

from schemas.contracts import DiscoveredModelInfo
from services.adapters.llm_providers.base import (
    map_http_status_error,
    map_transport_error,
)

MAX_DISCOVERED_MODELS = 500
_ENDPOINT_SUFFIXES = ("/chat/completions", "/embeddings", "/rerank", "/messages")


def strip_endpoint_suffix(raw_url: str) -> str:
    """Normalize a provider base URL by stripping endpoint-specific path suffixes."""
    cleaned = (raw_url or "").strip().rstrip("/")
    for suffix in _ENDPOINT_SUFFIXES:
        if cleaned.endswith(suffix):
            cleaned = cleaned[: -len(suffix)].rstrip("/")
            break
    return cleaned


def parse_positive_int(value: Any) -> Optional[int]:
    """Convert a provider-supplied context window value to a positive int or None."""
    if value is None or isinstance(value, bool):
        return None
    try:
        parsed = int(value)
        return parsed if parsed > 0 else None
    except (TypeError, ValueError):
        return None


def dedupe_models(models: List[DiscoveredModelInfo]) -> List[DiscoveredModelInfo]:
    """Deduplicate discovered models by ID while preserving order and capping size."""
    seen: set[str] = set()
    unique: List[DiscoveredModelInfo] = []
    for item in models:
        if item.id in seen:
            continue
        seen.add(item.id)
        unique.append(item)
        if len(unique) >= MAX_DISCOVERED_MODELS:
            break
    return unique


async def fetch_json_get(
    *,
    http_client: httpx.AsyncClient,
    url: str,
    headers: Dict[str, str],
    timeout: httpx.Timeout,
    provider: str,
    api_key: Optional[str],
    params: Optional[Dict[str, Any]] = None,
) -> httpx.Response:
    """Execute an SSRF-validated GET request and normalize transport/HTTP errors."""
    try:
        response = await http_client.get(
            url,
            headers=headers,
            params=params,
            timeout=timeout,
        )
    except Exception as exc:
        raise map_transport_error(exc, provider=provider, api_key=api_key) from exc

    if response.status_code >= 300:
        raise map_http_status_error(
            response.status_code,
            response.text,
            provider=provider,
            api_key=api_key,
        )
    return response
