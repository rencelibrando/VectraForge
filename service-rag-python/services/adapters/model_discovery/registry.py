"""Default ModelDiscoveryRegistry pre-populated with all v1 provider discoverers."""

from __future__ import annotations

from services.adapters.model_discovery.anthropic import AnthropicModelDiscoverer
from services.adapters.model_discovery.cohere import CohereModelDiscoverer
from services.adapters.model_discovery.gemini import GeminiModelDiscoverer
from services.adapters.model_discovery.openai_compat import OpenAICompatModelDiscoverer
from services.adapters.model_discovery.unsupported import UnsupportedModelDiscoverer
from services.ports.model_discovery import ModelDiscoveryRegistry


def build_default_model_discovery_registry() -> ModelDiscoveryRegistry:
    """Create a registry mapping every v1 provider ID to its discovery strategy."""
    registry = ModelDiscoveryRegistry()
    openai_compat = OpenAICompatModelDiscoverer()
    for provider_name in (
        "openai",
        "openrouter",
        "groq",
        "together",
        "mistral",
        "voyage",
        "jina",
        "lmstudio",
        "ollama",
        "vllm",
        "custom_openai",
    ):
        registry.register(provider_name, openai_compat)

    registry.register("anthropic", AnthropicModelDiscoverer())
    registry.register("google_gemini", GeminiModelDiscoverer())
    registry.register("cohere", CohereModelDiscoverer())

    unsupported = UnsupportedModelDiscoverer()
    registry.register("azure_openai", unsupported)
    registry.register("custom_http", unsupported)
    return registry


default_model_discovery_registry = build_default_model_discovery_registry()
