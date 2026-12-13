"""Model discovery adapters implementing BaseModelDiscoverer."""

from services.adapters.model_discovery.anthropic import AnthropicModelDiscoverer
from services.adapters.model_discovery.cohere import CohereModelDiscoverer
from services.adapters.model_discovery.gemini import GeminiModelDiscoverer
from services.adapters.model_discovery.openai_compat import OpenAICompatModelDiscoverer
from services.adapters.model_discovery.registry import (
    build_default_model_discovery_registry,
    default_model_discovery_registry,
)
from services.adapters.model_discovery.unsupported import UnsupportedModelDiscoverer

__all__ = [
    "AnthropicModelDiscoverer",
    "CohereModelDiscoverer",
    "GeminiModelDiscoverer",
    "OpenAICompatModelDiscoverer",
    "UnsupportedModelDiscoverer",
    "build_default_model_discovery_registry",
    "default_model_discovery_registry",
]
