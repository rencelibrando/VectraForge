"""Live provider model discovery service using Hexagonal ModelDiscoveryRegistry."""

from __future__ import annotations

import time
from typing import Any, Dict, Iterable, List, Optional

import httpx
from psycopg2 import pool as pg_pool

from schemas.contracts import (
    DiscoveredModelInfo,
    ModelDiscoveryRequest,
    ModelDiscoveryResponse,
)
from services.adapters.embeddings.registry import resolve_platform_api_key
from services.adapters.llm_providers import resolve_platform_llm_api_key
from services.adapters.llm_providers.base import map_transport_error, redact_secret
from services.adapters.model_discovery import default_model_discovery_registry
from services.connection_tester import _load_connection_sync, is_valid_uuid
from services.crypto import CryptoError, decrypt_secret
from services.ports.llm import LLMProviderError
from services.ports.model_discovery import (
    ModelDiscoveryConfig,
    ModelDiscoveryRegistry,
)
from services.ssrf import (
    DEFAULT_HTTP_LIMITS,
    SSRFError,
    create_ssrf_safe_async_client,
    validate_url_syntax_and_scheme,
)

DEFAULT_DISCOVERY_TIMEOUT = httpx.Timeout(8.0, connect=4.0)
_KEY_OPTIONAL_DISCOVERY_PROVIDERS = frozenset(
    {"lmstudio", "ollama", "vllm", "custom_openai", "custom_http", "openrouter", "jina"}
)


async def run_model_discovery(
    request: ModelDiscoveryRequest,
    *,
    header_workspace_id: Optional[str] = None,
    registry: Optional[ModelDiscoveryRegistry] = None,
    http_client: Optional[httpx.AsyncClient] = None,
    transport: Optional[httpx.AsyncBaseTransport] = None,
    connection_pool: Optional[pg_pool.ThreadedConnectionPool] = None,
    allow_private_urls: Optional[bool] = None,
    allowed_internal_hosts: Optional[Iterable[str]] = None,
) -> ModelDiscoveryResponse:
    """Discover available models for a saved or draft provider configuration."""
    started = time.monotonic()
    workspace_id = (request.workspace_id or header_workspace_id or "").strip()

    try:
        from core.db import run_db

        saved_row: Optional[Dict[str, Any]] = None
        decrypted_key: Optional[str] = None
        if request.connection_id:
            if not is_valid_uuid(request.connection_id):
                raise LLMProviderError(
                    "PROVIDER_BAD_REQUEST", "connection_id must be a valid UUID.", 400
                )
            if not is_valid_uuid(workspace_id):
                raise LLMProviderError(
                    "PROVIDER_BAD_REQUEST",
                    "workspace_id is required when discovering models for a saved connection.",
                    400,
                )
            saved_row = await run_db(
                _load_connection_sync,
                request.connection_id,
                workspace_id,
                connection_pool=connection_pool,
            )
            if saved_row is None:
                raise LLMProviderError(
                    "CONNECTION_NOT_FOUND",
                    "Model connection was not found in the active workspace.",
                    404,
                )
            if request.api_key is None and saved_row.get("encrypted_api_key"):
                try:
                    decrypted_key = decrypt_secret(
                        str(saved_row["encrypted_api_key"]), workspace_id
                    )
                except CryptoError as exc:
                    return ModelDiscoveryResponse(
                        ok=False,
                        provider=str(saved_row.get("provider") or ""),
                        purpose=request.purpose,
                        discovery_supported=True,
                        latency_ms=0,
                        models=[],
                        total_count=0,
                        error_code="CREDENTIAL_DECRYPT_FAILED",
                        error=f"Failed to decrypt stored API key: {exc}",
                    )
    except LLMProviderError:
        raise

    provider = (
        request.provider or (str(saved_row["provider"]) if saved_row else "")
    ).strip().lower()
    if not provider:
        raise LLMProviderError(
            "PROVIDER_BAD_REQUEST",
            "provider is required to discover models.",
            400,
        )

    effective_registry = registry or default_model_discovery_registry
    discoverer = effective_registry.get(provider)
    if discoverer is None:
        raise LLMProviderError(
            "PROVIDER_UNSUPPORTED",
            f"Unsupported provider '{provider}'.",
            400,
        )

    if not discoverer.supports_discovery:
        return ModelDiscoveryResponse(
            ok=True,
            provider=provider,
            purpose=request.purpose,
            discovery_supported=False,
            latency_ms=0,
            models=[],
            total_count=0,
            error_code=None,
            error=None,
        )

    effective_api_key = (
        request.api_key.strip()
        if isinstance(request.api_key, str) and request.api_key.strip()
        else decrypted_key
    )
    if not effective_api_key and saved_row is not None:
        effective_api_key = (
            resolve_platform_llm_api_key(provider)
            if request.purpose == "chat"
            else resolve_platform_api_key(provider)
        )
    if not effective_api_key and provider not in _KEY_OPTIONAL_DISCOVERY_PROVIDERS:
        return ModelDiscoveryResponse(
            ok=False,
            provider=provider,
            purpose=request.purpose,
            discovery_supported=True,
            latency_ms=0,
            models=[],
            total_count=0,
            error_code="API_KEY_REQUIRED",
            error=f"Enter an API key for '{provider}' to detect available models.",
        )

    config = ModelDiscoveryConfig(
        workspace_id=workspace_id or "draft",
        provider=provider,
        purpose=request.purpose,
        base_url=(
            request.base_url
            if request.base_url is not None
            else (saved_row.get("base_url") if saved_row else None)
        ),
        api_key=effective_api_key,
        auth_header_name=(
            request.auth_header_name
            if request.auth_header_name is not None
            else str((saved_row or {}).get("auth_header_name") or "Authorization")
        ),
        auth_header_prefix=(
            request.auth_header_prefix
            if request.auth_header_prefix is not None
            else str((saved_row or {}).get("auth_header_prefix") or "Bearer ")
        ),
        custom_headers=dict(
            request.custom_headers
            if request.custom_headers is not None
            else ((saved_row or {}).get("custom_headers") or {})
        ),
        request_adapter=dict(
            request.request_adapter
            if request.request_adapter is not None
            else ((saved_row or {}).get("request_adapter") or {})
        ),
    )

    owns_client = False
    client = http_client
    if client is None or client.is_closed or transport is not None:
        owns_client = True
        client = create_ssrf_safe_async_client(
            timeout=DEFAULT_DISCOVERY_TIMEOUT,
            limits=DEFAULT_HTTP_LIMITS,
            allow_private=allow_private_urls,
            allowed_hosts=allowed_internal_hosts,
            transport=transport,
            validate_url_before_send=True,
            block_redirects=True,
        )

    def _validate_url(url: str) -> str:
        try:
            cleaned, _, _, _, _ = validate_url_syntax_and_scheme(
                url,
                allow_private=allow_private_urls,
                allowed_hosts=allowed_internal_hosts,
            )
            return cleaned
        except SSRFError as exc:
            raise map_transport_error(exc, provider=provider, api_key=effective_api_key) from exc

    try:
        models: List[DiscoveredModelInfo] = await discoverer.discover(
            config,
            http_client=client,
            timeout=DEFAULT_DISCOVERY_TIMEOUT,
            validate_url_fn=_validate_url,
        )
        elapsed = max(0, int((time.monotonic() - started) * 1000))
        return ModelDiscoveryResponse(
            ok=True,
            provider=provider,
            purpose=request.purpose,
            discovery_supported=True,
            latency_ms=elapsed,
            models=models,
            total_count=len(models),
            error_code=None,
            error=None,
        )
    except (LLMProviderError, SSRFError, Exception) as exc:
        mapped = (
            exc
            if isinstance(exc, LLMProviderError)
            else map_transport_error(exc, provider=provider, api_key=effective_api_key)
        )
        return ModelDiscoveryResponse(
            ok=False,
            provider=provider,
            purpose=request.purpose,
            discovery_supported=True,
            latency_ms=max(0, int((time.monotonic() - started) * 1000)),
            models=[],
            total_count=0,
            error_code=mapped.code,
            error=redact_secret(mapped.message, effective_api_key),
        )
    finally:
        if owns_client and not client.is_closed:
            await client.aclose()
