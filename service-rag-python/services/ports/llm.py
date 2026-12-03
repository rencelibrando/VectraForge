"""Abstract Universal LLM & Custom Model API (BYOM) port."""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any, AsyncIterator, Dict, List, Optional

from schemas.contracts import StreamChunk


@dataclass
class LLMConnectionConfig:
    """In-memory connection configuration passed to a ``BaseLLMProvider`` adapter.

    ``api_key`` exists in memory only and must never be logged or serialized in errors.
    """

    id: str
    workspace_id: str
    provider: str
    model_id: str
    base_url: Optional[str] = None
    api_key: Optional[str] = None
    auth_header_name: str = "Authorization"
    auth_header_prefix: str = "Bearer "
    custom_headers: Dict[str, str] = field(default_factory=dict)
    request_adapter: Dict[str, Any] = field(default_factory=dict)
    default_params: Dict[str, Any] = field(default_factory=dict)
    context_window_tokens: int = 8192


class LLMProviderError(Exception):
    """Standardized provider failure mapped to clean SSE/HTTP codes."""

    def __init__(self, code: str, message: str, status_code: int = 502) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code


class BaseLLMProvider(ABC):
    """Hexagonal port decoupling generation & NLI from concrete LLM HTTP protocols."""

    def __init__(self, config: LLMConnectionConfig) -> None:
        self.config = config

    @abstractmethod
    async def stream_chat(
        self,
        messages: List[Dict[str, str]],
        *,
        temperature: float = 0.2,
        max_tokens: int = 2048,
        top_p: Optional[float] = None,
    ) -> AsyncIterator[StreamChunk]:
        """Yield incremental ``StreamChunk`` tokens and final usage counts."""
        ...

    @abstractmethod
    async def complete_chat(
        self,
        messages: List[Dict[str, str]],
        *,
        temperature: float = 0.0,
        max_tokens: int = 1024,
        top_p: Optional[float] = None,
    ) -> str:
        """Execute a non-streaming completion and return the full response text."""
        ...

    @abstractmethod
    async def test_connection(self) -> Dict[str, Any]:
        """Perform a lightweight probe and return {ok, latency_ms, models, error_code, error}."""
        ...
