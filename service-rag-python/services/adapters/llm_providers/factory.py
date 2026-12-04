"""Extensible Factory/Registry mapping provider identifiers to BaseLLMProvider adapters."""

from __future__ import annotations

import os
from typing import Any, Dict, List, Optional, Type

import httpx

from services.adapters.llm_providers.anthropic import AnthropicProvider
from services.adapters.llm_providers.custom_http import CustomHTTPProvider
from services.adapters.llm_providers.gemini import GeminiProvider
from services.adapters.llm_providers.openai_compat import OpenAICompatProvider
from services.ports.llm import BaseLLMProvider, LLMConnectionConfig, LLMProviderError

PLATFORM_LLM_KEY_ENV_MAP: Dict[str, str] = {
    "openai": "PLATFORM_OPENAI_API_KEY",
    "anthropic": "PLATFORM_ANTHROPIC_API_KEY",
    "google_gemini": "PLATFORM_GEMINI_API_KEY",
    "openrouter": "PLATFORM_OPENROUTER_API_KEY",
    "groq": "PLATFORM_GROQ_API_KEY",
    "together": "PLATFORM_TOGETHER_API_KEY",
    "mistral": "PLATFORM_MISTRAL_API_KEY",
    "cohere": "PLATFORM_COHERE_API_KEY",
}


def resolve_platform_llm_api_key(provider: str) -> Optional[str]:
    """Return optional platform-managed fallback API key for a cloud LLM provider."""
    env_name = PLATFORM_LLM_KEY_ENV_MAP.get((provider or "").strip().lower())
    if not env_name:
        return None
    val = os.getenv(env_name, "").strip()
    return val or None


class LLMProviderFactory:
    """OCP-compliant registry and factory for BaseLLMProvider adapters."""

    def __init__(
        self,
        initial: Optional[Dict[str, Type[BaseLLMProvider]]] = None,
        *,
        default_http_client: Optional[httpx.AsyncClient] = None,
    ) -> None:
        self._registry: Dict[str, Type[BaseLLMProvider]] = {}
        self._default_http_client = default_http_client
        if initial:
            for name, provider_cls in initial.items():
                self.register(name, provider_cls)

    def set_default_http_client(self, http_client: Optional[httpx.AsyncClient]) -> None:
        """Bind or clear a shared SSRF-safe httpx.AsyncClient injected into created adapters."""
        self._default_http_client = http_client

    def register(self, provider_name: str, provider_cls: Type[BaseLLMProvider]) -> None:
        """Register a concrete BaseLLMProvider class under a string identifier."""
        key = (provider_name or "").strip().lower()
        if not key:
            raise ValueError("provider_name must be a non-empty string.")
        if not issubclass(provider_cls, BaseLLMProvider):
            raise TypeError("provider_cls must subclass BaseLLMProvider.")
        self._registry[key] = provider_cls

    def is_registered(self, provider_name: str) -> bool:
        return (provider_name or "").strip().lower() in self._registry

    def list_providers(self) -> List[str]:
        return sorted(self._registry.keys())

    def create(self, config: LLMConnectionConfig, **kwargs: Any) -> BaseLLMProvider:
        """Instantiate the registered BaseLLMProvider adapter for config.provider."""
        key = (config.provider or "").strip().lower()
        provider_cls = self._registry.get(key)
        if provider_cls is None:
            raise LLMProviderError(
                "PROVIDER_UNSUPPORTED",
                f"Unsupported chat LLM provider '{config.provider}'.",
                status_code=400,
            )
        if (
            "http_client" not in kwargs
            and "transport" not in kwargs
            and self._default_http_client is not None
            and not self._default_http_client.is_closed
        ):
            kwargs["http_client"] = self._default_http_client
        return provider_cls(config, **kwargs)


def build_default_llm_provider_factory(
    *, default_http_client: Optional[httpx.AsyncClient] = None
) -> LLMProviderFactory:
    """Build the default factory pre-populated with all v1 chat LLM adapters."""
    factory = LLMProviderFactory(default_http_client=default_http_client)
    for openai_compat_name in (
        "openai",
        "openrouter",
        "groq",
        "together",
        "mistral",
        "azure_openai",
        "lmstudio",
        "ollama",
        "vllm",
        "custom_openai",
    ):
        factory.register(openai_compat_name, OpenAICompatProvider)
    factory.register("anthropic", AnthropicProvider)
    factory.register("google_gemini", GeminiProvider)
    factory.register("custom_http", CustomHTTPProvider)
    return factory


default_llm_provider_factory = build_default_llm_provider_factory()


def create_llm_provider(config: LLMConnectionConfig, **kwargs: Any) -> BaseLLMProvider:
    """Instantiate a concrete BaseLLMProvider from the default factory."""
    return default_llm_provider_factory.create(config, **kwargs)
