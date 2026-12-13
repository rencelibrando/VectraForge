"""Fallback adapter for providers without a standard data-plane model listing API."""

from __future__ import annotations

from typing import Any, List

import httpx

from schemas.contracts import DiscoveredModelInfo
from services.ports.model_discovery import BaseModelDiscoverer, ModelDiscoveryConfig


class UnsupportedModelDiscoverer(BaseModelDiscoverer):
    """Indicates that manual model/deployment entry is required for the provider."""

    supports_discovery: bool = False

    async def discover(
        self,
        config: ModelDiscoveryConfig,
        *,
        http_client: httpx.AsyncClient,
        timeout: httpx.Timeout,
        validate_url_fn: Any,
    ) -> List[DiscoveredModelInfo]:
        return []
