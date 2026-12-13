"""Abstract Hexagonal port and OCP registry for live provider model discovery."""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

import httpx

from schemas.contracts import ConnectionPurpose, DiscoveredModelInfo


@dataclass
class ModelDiscoveryConfig:
    """In-memory connection parameters passed to a ``BaseModelDiscoverer`` adapter.

    ``api_key`` exists in memory only and must never be logged or serialized in errors.
    """

    workspace_id: str
    provider: str
    purpose: ConnectionPurpose = "chat"
    base_url: Optional[str] = None
    api_key: Optional[str] = None
    auth_header_name: str = "Authorization"
    auth_header_prefix: str = "Bearer "
    custom_headers: Dict[str, str] = field(default_factory=dict)
    request_adapter: Dict[str, Any] = field(default_factory=dict)


class BaseModelDiscoverer(ABC):
    """Hexagonal port decoupling model discovery from provider HTTP protocols."""

    supports_discovery: bool = True

    @abstractmethod
    async def discover(
        self,
        config: ModelDiscoveryConfig,
        *,
        http_client: httpx.AsyncClient,
        timeout: httpx.Timeout,
        validate_url_fn: Any,
    ) -> List[DiscoveredModelInfo]:
        """Query the provider and return normalized discovered models."""
        ...


class ModelDiscoveryRegistry:
    """OCP-compliant registry mapping provider identifiers to BaseModelDiscoverer instances."""

    def __init__(self) -> None:
        self._registry: Dict[str, BaseModelDiscoverer] = {}

    def register(self, provider_name: str, discoverer: BaseModelDiscoverer) -> None:
        """Register a concrete discoverer under a normalized provider identifier."""
        key = (provider_name or "").strip().lower()
        if not key:
            raise ValueError("provider_name must be a non-empty string.")
        if not isinstance(discoverer, BaseModelDiscoverer):
            raise TypeError("discoverer must be an instance of BaseModelDiscoverer.")
        self._registry[key] = discoverer

    def get(self, provider_name: str) -> Optional[BaseModelDiscoverer]:
        """Return the registered discoverer for a provider, or None if unregistered."""
        return self._registry.get((provider_name or "").strip().lower())

    def list_providers(self) -> List[str]:
        """Return sorted list of registered provider identifiers."""
        return sorted(self._registry.keys())
