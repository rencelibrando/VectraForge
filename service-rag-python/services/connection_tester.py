"""Model catalog readiness and live connection probing for chat, embedding, and rerank endpoints."""

from __future__ import annotations

import os
import threading
import time
import uuid
from typing import Any, Dict, List, Literal, Optional, Tuple
from urllib.parse import quote

import httpx
from psycopg2 import pool as pg_pool
from psycopg2.extras import RealDictCursor
from pydantic import BaseModel, ConfigDict, Field

from core.config import EMBEDDING_CATALOG_TTL_SECONDS, resolve_embedding_device
from core.db import get_db_connection, run_db
from schemas.contracts import SUPPORTED_EMBEDDING_DIMS, EmbeddingModelSpec
from services.adapters.embeddings.registry import (
    is_hf_model_cached,
    is_hf_offline_mode,
    is_remote_code_allowed,
    resolve_platform_api_key,
)
from services.adapters.embeddings.router import DEFAULT_OPENAI_COMPAT_BASES
from services.embedding_compute_manager import EmbeddingComputeManager
from services.adapters.llm_providers import (
    create_llm_provider,
    extract_by_path,
    resolve_platform_llm_api_key,
    substitute_template_ast,
)
from services.adapters.llm_providers.base import (
    map_http_status_error,
    map_transport_error,
    redact_secret,
    sanitize_custom_headers,
)
from services.crypto import CryptoError, decrypt_secret
from services.ports.llm import LLMConnectionConfig, LLMProviderError
from services.ssrf import (
    SSRFError,
    create_ssrf_safe_async_client,
    resolve_and_validate_url_async,
)

PROBE_TEXT = "dimension probe"
DEFAULT_PROBE_TIMEOUT = httpx.Timeout(10.0, connect=5.0)
DEFAULT_AZURE_EMBED_API_VERSION = "2024-10-21"

_CATALOG_ROWS_LOCK = threading.Lock()
_CATALOG_ROWS_CACHE: Optional[Tuple[float, List[Dict[str, Any]]]] = None


def invalidate_embedding_catalog_rows_cache() -> None:
    """Clear the cached static embedding_models catalog rows."""
    global _CATALOG_ROWS_CACHE
    with _CATALOG_ROWS_LOCK:
        _CATALOG_ROWS_CACHE = None


class ConnectionTestRequest(BaseModel):
    """Validated payload for POST /models/test-connection."""

    model_config = ConfigDict(extra="forbid")

    connection_id: Optional[str] = None
    workspace_id: Optional[str] = None
    purpose: Optional[Literal["chat", "embedding", "rerank"]] = None
    provider: Optional[str] = None
    model_id: Optional[str] = None
    base_url: Optional[str] = None
    api_key: Optional[str] = None
    auth_header_name: Optional[str] = None
    auth_header_prefix: Optional[str] = None
    custom_headers: Optional[Dict[str, str]] = None
    request_adapter: Optional[Dict[str, Any]] = None
    default_params: Optional[Dict[str, Any]] = None
    context_window_tokens: Optional[int] = Field(default=None, ge=1024)
    persist_result: bool = True


class ConnectionTestResponse(BaseModel):
    """Standardized response returned by POST /models/test-connection."""

    model_config = ConfigDict(extra="forbid")

    ok: bool
    latency_ms: int = Field(ge=0)
    models: List[str] = Field(default_factory=list)
    discovered_dimensions: Optional[int] = None
    error_code: Optional[str] = None
    error: Optional[str] = None


def is_valid_uuid(value: Optional[str]) -> bool:
    if not value or not isinstance(value, str):
        return False
    try:
        uuid.UUID(value.strip())
        return True
    except (ValueError, AttributeError):
        return False


def list_embedding_models_sync(
    workspace_id: Optional[str] = None,
    *,
    connection_pool: Optional[pg_pool.ThreadedConnectionPool] = None,
    compute_manager: Optional[EmbeddingComputeManager] = None,
) -> Dict[str, Any]:
    """Load enabled catalog embedding models merged with workspace custom embedding connections."""
    allow_remote = is_remote_code_allowed()
    offline_mode = is_hf_offline_mode()
    if compute_manager is None:
        compute_manager = EmbeddingComputeManager(connection_pool=connection_pool)
        compute_manager.load_from_db_sync()

    catalog_sql = """
        SELECT
            id,
            provider,
            model_name,
            display_name,
            dimensions,
            max_tokens,
            deployment_type,
            languages,
            query_prefix,
            passage_prefix,
            supports_matryoshka,
            matryoshka_dims,
            requires_api_key,
            requires_remote_code,
            estimated_cost_per_1m_tokens,
            recommended_for,
            is_enabled,
            metadata
        FROM public.embedding_models
        WHERE is_enabled = TRUE
        ORDER BY
            CASE deployment_type
                WHEN 'local' THEN 1
                WHEN 'cloud_api' THEN 2
                ELSE 3
            END,
            display_name ASC
    """
    conn_sql = """
        SELECT
            id,
            name,
            purpose,
            provider,
            base_url,
            model_id,
            api_key_hint,
            embedding_dim,
            is_default,
            last_test_status
        FROM public.llm_connections
        WHERE workspace_id = %s::uuid
        ORDER BY is_default DESC, created_at ASC
    """

    global _CATALOG_ROWS_CACHE
    ttl = float(EMBEDDING_CATALOG_TTL_SECONDS)
    now = time.monotonic()
    catalog_rows: Optional[List[Dict[str, Any]]] = None
    if connection_pool is None and ttl > 0:
        with _CATALOG_ROWS_LOCK:
            if _CATALOG_ROWS_CACHE is not None and (now - _CATALOG_ROWS_CACHE[0]) < ttl:
                catalog_rows = _CATALOG_ROWS_CACHE[1]

    ws_rows: List[Dict[str, Any]] = []
    need_ws = bool(workspace_id and is_valid_uuid(workspace_id))
    if catalog_rows is None or need_ws:
        with get_db_connection(connection_pool) as conn:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                if catalog_rows is None:
                    cur.execute(catalog_sql)
                    catalog_rows = [dict(r) for r in cur.fetchall()]
                    if connection_pool is None and ttl > 0:
                        with _CATALOG_ROWS_LOCK:
                            _CATALOG_ROWS_CACHE = (time.monotonic(), catalog_rows)
                if need_ws:
                    cur.execute(conn_sql, (workspace_id.strip(),))  # type: ignore[union-attr]
                    ws_rows = [dict(r) for r in cur.fetchall()]
            conn.commit()

    provider_key_map: Dict[str, Dict[str, Any]] = {}
    for row in ws_rows:
        if not row.get("api_key_hint"):
            continue
        prov = str(row["provider"])
        existing = provider_key_map.get(prov)
        if existing is None or row.get("purpose") == "embedding":
            provider_key_map[prov] = row

    custom_embedding_conns = [row for row in ws_rows if row.get("purpose") == "embedding"]
    models: List[Dict[str, Any]] = []

    for row in catalog_rows:
        deployment_type = str(row["deployment_type"])
        is_ready = True
        is_downloaded: Optional[bool] = None
        readiness_reason: Optional[str] = None
        connected_key_hint: Optional[str] = None
        connection_id: Optional[str] = None
        execution_mode = "local"
        compute_target_id: Optional[str] = None
        compute_target_name: Optional[str] = None

        if deployment_type == "local":
            is_downloaded = is_hf_model_cached(str(row["model_name"]))
            spec = EmbeddingModelSpec(
                id=str(row["id"]),
                provider=str(row["provider"]),
                model_name=str(row["model_name"]),
                dimensions=int(row["dimensions"]),
                deployment_type="local",
                max_tokens=int(row["max_tokens"]),
                query_prefix=str(row.get("query_prefix") or ""),
                passage_prefix=str(row.get("passage_prefix") or ""),
                supports_matryoshka=bool(row.get("supports_matryoshka", False)),
                matryoshka_dims=[int(d) for d in (row.get("matryoshka_dims") or [])],
                requires_remote_code=bool(row.get("requires_remote_code", False)),
            )
            offload_plan = compute_manager.resolve_offload_plan(spec)
            if offload_plan.should_offload:
                execution_mode = "remote_compute"
                if offload_plan.target is not None:
                    compute_target_id = offload_plan.target.id
                    compute_target_name = offload_plan.target.name
                    if offload_plan.target.last_test_status == "error":
                        is_ready = False
                        readiness_reason = (
                            f"Assigned remote compute target '{offload_plan.target.name}' failed its last health probe."
                        )
                    else:
                        is_ready = True
                else:
                    is_ready = False
                    compute_target_id = offload_plan.target_id_hint
                    readiness_reason = (
                        offload_plan.unavailable_reason
                        or "Assigned remote compute target is unavailable."
                    )
            else:
                if row.get("requires_remote_code") and not allow_remote:
                    is_ready = False
                    readiness_reason = (
                        "Requires ALLOW_TRUST_REMOTE_CODE_MODELS=true on the RAG engine."
                    )
                elif offline_mode and not is_downloaded:
                    is_ready = False
                    readiness_reason = (
                        "Offline mode enabled (HF_HUB_OFFLINE=1) and model is not pre-cached locally."
                    )
        elif deployment_type == "cloud_api":
            ws_conn = provider_key_map.get(str(row["provider"]))
            if ws_conn:
                is_ready = True
                connected_key_hint = ws_conn.get("api_key_hint")
                if ws_conn.get("purpose") == "embedding":
                    connection_id = str(ws_conn["id"])
            elif resolve_platform_api_key(str(row["provider"])):
                is_ready = True
                connected_key_hint = "platform-managed"
            else:
                is_ready = False
                readiness_reason = (
                    f"Add a {row['provider']} API key in Models & APIs to enable this model."
                )
        elif deployment_type == "custom_api":
            is_ready = len(custom_embedding_conns) > 0
            if not is_ready:
                readiness_reason = "Configure a custom embedding connection in Models & APIs first."

        models.append(
            {
                "id": str(row["id"]),
                "provider": str(row["provider"]),
                "model_name": str(row["model_name"]),
                "display_name": str(row["display_name"]),
                "dimensions": int(row["dimensions"]),
                "max_tokens": int(row["max_tokens"]),
                "deployment_type": deployment_type,
                "languages": str(row["languages"]),
                "query_prefix": str(row.get("query_prefix") or ""),
                "passage_prefix": str(row.get("passage_prefix") or ""),
                "supports_matryoshka": bool(row.get("supports_matryoshka", False)),
                "matryoshka_dims": [int(d) for d in (row.get("matryoshka_dims") or [])],
                "requires_api_key": bool(row.get("requires_api_key", False)),
                "requires_remote_code": bool(row.get("requires_remote_code", False)),
                "estimated_cost_per_1m_tokens": float(
                    row.get("estimated_cost_per_1m_tokens") or 0.0
                ),
                "recommended_for": str(row.get("recommended_for") or ""),
                "is_enabled": bool(row.get("is_enabled", True)),
                "is_ready": is_ready,
                "is_downloaded": is_downloaded,
                "readiness_reason": readiness_reason,
                "connected_key_hint": connected_key_hint,
                "connection_id": connection_id,
                "execution_mode": execution_mode,
                "compute_target_id": compute_target_id,
                "compute_target_name": compute_target_name,
                "metadata": dict(row.get("metadata") or {}),
            }
        )

    for conn_row in custom_embedding_conns:
        if not conn_row.get("embedding_dim"):
            continue
        models.append(
            {
                "id": "custom/openai-compatible",
                "catalog_model_id": "custom/openai-compatible",
                "connection_id": str(conn_row["id"]),
                "provider": str(conn_row["provider"]),
                "model_name": str(conn_row["model_id"]),
                "display_name": f"{conn_row['name']} ({conn_row['model_id']})",
                "dimensions": int(conn_row["embedding_dim"]),
                "max_tokens": 8192,
                "deployment_type": "custom_api",
                "languages": "Any",
                "query_prefix": "",
                "passage_prefix": "",
                "supports_matryoshka": False,
                "matryoshka_dims": [],
                "requires_api_key": False,
                "requires_remote_code": False,
                "estimated_cost_per_1m_tokens": 0.0,
                "recommended_for": (
                    f"Workspace custom endpoint ({conn_row.get('base_url') or conn_row['provider']})"
                ),
                "is_enabled": True,
                "is_ready": conn_row.get("last_test_status") != "error",
                "readiness_reason": (
                    "Last connection probe failed; re-test in Models & APIs."
                    if conn_row.get("last_test_status") == "error"
                    else None
                ),
                "connected_key_hint": conn_row.get("api_key_hint"),
                "metadata": {
                    "is_workspace_connection": True,
                    "last_test_status": conn_row.get("last_test_status"),
                },
            }
        )

    compute_status = compute_manager.get_status_snapshot()
    return {
        "models": models,
        "runtime": {
            "embedding_device": resolve_embedding_device(),
            "allow_remote_code": allow_remote,
            "hf_hub_offline": offline_mode,
            "embedding_compute_mode": compute_status.mode,
            "embedding_compute_fallback_policy": compute_status.fallback_policy,
            "default_embedding_compute_target_id": compute_status.default_target_id,
        },
    }


def _load_connection_sync(
    connection_id: str,
    workspace_id: str,
    *,
    connection_pool: Optional[pg_pool.ThreadedConnectionPool] = None,
) -> Optional[Dict[str, Any]]:
    sql = """
        SELECT
            id,
            workspace_id,
            name,
            purpose,
            provider,
            base_url,
            model_id,
            encrypted_api_key,
            auth_header_name,
            auth_header_prefix,
            custom_headers,
            request_adapter,
            default_params,
            context_window_tokens,
            embedding_dim
        FROM public.llm_connections
        WHERE id = %s::uuid
          AND workspace_id = %s::uuid
        LIMIT 1
    """
    with get_db_connection(connection_pool) as conn:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(sql, (connection_id.strip(), workspace_id.strip()))
            row = cur.fetchone()
        conn.commit()
    return dict(row) if row is not None else None


def _persist_test_result_sync(
    *,
    connection_id: str,
    workspace_id: str,
    result: ConnectionTestResponse,
    connection_pool: Optional[pg_pool.ThreadedConnectionPool] = None,
) -> None:
    status = "ok" if result.ok else "error"
    err_text = None if result.ok else (result.error or result.error_code or "Connection test failed")[:500]
    discovered_dim = (
        result.discovered_dimensions
        if result.ok and result.discovered_dimensions in SUPPORTED_EMBEDDING_DIMS
        else None
    )

    sql = """
        UPDATE public.llm_connections
        SET
            last_tested_at = NOW(),
            last_test_status = %s,
            last_test_error = %s,
            embedding_dim = COALESCE(embedding_dim, %s)
        WHERE id = %s::uuid
          AND workspace_id = %s::uuid
    """
    with get_db_connection(connection_pool) as conn:
        with conn.cursor() as cur:
            cur.execute(
                sql,
                (
                    status,
                    err_text,
                    discovered_dim,
                    connection_id.strip(),
                    workspace_id.strip(),
                ),
            )
        conn.commit()


def _extract_embedding_vector(provider: str, body: Any, request_adapter: Dict[str, Any]) -> List[float]:
    if not isinstance(body, dict):
        raise LLMProviderError(
            "PROVIDER_UPSTREAM_ERROR",
            f"Embedding provider '{provider}' returned a non-object JSON body.",
            status_code=502,
        )

    if provider == "custom_http":
        vec_path = str(request_adapter.get("response_vector_path") or "data[0].embedding")
        vec = extract_by_path(body, vec_path)
        if not isinstance(vec, list) or not vec:
            raise LLMProviderError(
                "PROVIDER_UPSTREAM_ERROR",
                f"Custom embedding response missing vector at path '{vec_path}'.",
                status_code=502,
            )
        return [float(x) for x in vec]

    if provider == "google_gemini":
        embeddings = body.get("embeddings") or []
        if embeddings and isinstance(embeddings[0], dict) and isinstance(embeddings[0].get("values"), list):
            return [float(x) for x in embeddings[0]["values"]]
        single = (body.get("embedding") or {}).get("values")
        if isinstance(single, list) and single:
            return [float(x) for x in single]
        raise LLMProviderError(
            "PROVIDER_UPSTREAM_ERROR",
            "Gemini embedding response did not include vector values.",
            status_code=502,
        )

    if provider == "cohere":
        embeddings = body.get("embeddings")
        if isinstance(embeddings, dict) and isinstance(embeddings.get("float"), list) and embeddings["float"]:
            return [float(x) for x in embeddings["float"][0]]
        if isinstance(embeddings, list) and embeddings and isinstance(embeddings[0], list):
            return [float(x) for x in embeddings[0]]
        raise LLMProviderError(
            "PROVIDER_UPSTREAM_ERROR",
            "Cohere embedding response did not include float embeddings.",
            status_code=502,
        )

    data = body.get("data")
    if isinstance(data, list) and data and isinstance(data[0], dict) and isinstance(data[0].get("embedding"), list):
        return [float(x) for x in data[0]["embedding"]]
    raise LLMProviderError(
        "PROVIDER_UPSTREAM_ERROR",
        f"Embedding provider '{provider}' returned an unrecognized response format.",
        status_code=502,
    )


async def probe_embedding_connection(
    config: LLMConnectionConfig,
    *,
    transport: Optional[httpx.AsyncBaseTransport] = None,
    allow_private_urls: Optional[bool] = None,
    allowed_internal_hosts: Optional[List[str]] = None,
) -> ConnectionTestResponse:
    """Probe an embedding endpoint with 'dimension probe' and validate supported dimensions."""
    started = time.monotonic()
    provider = config.provider.strip().lower()
    api_key = (config.api_key or "").strip() or resolve_platform_api_key(provider)

    try:
        headers: Dict[str, str] = {"Content-Type": "application/json"}
        headers.update(sanitize_custom_headers(config.custom_headers))

        if provider == "google_gemini":
            base = (config.base_url or "https://generativelanguage.googleapis.com/v1beta").strip().rstrip("/")
            model_name = config.model_id.strip().removeprefix("models/").removeprefix("google/")
            url, _ = await resolve_and_validate_url_async(
                f"{base}/models/{quote(model_name, safe='')}:batchEmbedContents",
                allow_private=allow_private_urls,
                allowed_hosts=allowed_internal_hosts,
            )
            if api_key:
                headers["x-goog-api-key"] = api_key
            payload: Any = {
                "requests": [
                    {
                        "model": f"models/{model_name}",
                        "content": {"parts": [{"text": PROBE_TEXT}]},
                        "taskType": "RETRIEVAL_DOCUMENT",
                    }
                ]
            }
        elif provider == "cohere":
            base = (config.base_url or "https://api.cohere.com/v2").strip().rstrip("/")
            url, _ = await resolve_and_validate_url_async(
                f"{base}/embed",
                allow_private=allow_private_urls,
                allowed_hosts=allowed_internal_hosts,
            )
            if api_key:
                headers["Authorization"] = f"Bearer {api_key}"
            payload = {
                "model": config.model_id.strip(),
                "texts": [PROBE_TEXT],
                "input_type": "search_document",
                "embedding_types": ["float"],
            }
        elif provider == "voyage":
            base = (config.base_url or "https://api.voyageai.com/v1").strip().rstrip("/")
            url, _ = await resolve_and_validate_url_async(
                f"{base}/embeddings",
                allow_private=allow_private_urls,
                allowed_hosts=allowed_internal_hosts,
            )
            if api_key:
                headers["Authorization"] = f"Bearer {api_key}"
            payload = {
                "model": config.model_id.strip(),
                "input": [PROBE_TEXT],
                "input_type": "document",
            }
        elif provider == "azure_openai":
            raw_base = (config.base_url or "").strip().rstrip("/")
            if not raw_base:
                raise LLMProviderError("PROVIDER_BAD_REQUEST", "base_url is required for azure_openai.", 400)
            api_version = str(
                config.request_adapter.get("api_version") or DEFAULT_AZURE_EMBED_API_VERSION
            ).strip()
            deployment = quote(config.model_id.strip(), safe="")
            url, _ = await resolve_and_validate_url_async(
                f"{raw_base}/openai/deployments/{deployment}/embeddings?api-version={quote(api_version, safe='')}",
                allow_private=allow_private_urls,
                allowed_hosts=allowed_internal_hosts,
            )
            if api_key:
                headers["api-key"] = api_key
            payload = {"input": [PROBE_TEXT]}
        elif provider == "custom_http":
            raw_base = (config.base_url or "").strip()
            if not raw_base:
                raise LLMProviderError("PROVIDER_BAD_REQUEST", "base_url is required for custom_http.", 400)
            url, _ = await resolve_and_validate_url_async(
                raw_base,
                allow_private=allow_private_urls,
                allowed_hosts=allowed_internal_hosts,
            )
            if api_key:
                headers[(config.auth_header_name or "Authorization").strip()] = (
                    f"{config.auth_header_prefix}{api_key}"
                )
            template = config.request_adapter.get("body_template") or {
                "model": "{{model_id}}",
                "input": ["{{user_query}}"],
            }
            payload = substitute_template_ast(
                template,
                {
                    "model_id": config.model_id.strip(),
                    "user_query": PROBE_TEXT,
                    "input": [PROBE_TEXT],
                },
            )
        else:
            raw_base = (config.base_url or "").strip()
            if not raw_base:
                if provider == "lmstudio":
                    raw_base = os.getenv("PLATFORM_LOCAL_LLM_URL", "http://localhost:1234/v1").strip()
                else:
                    raw_base = DEFAULT_OPENAI_COMPAT_BASES.get(provider, "")
            if not raw_base:
                raise LLMProviderError(
                    "PROVIDER_BAD_REQUEST",
                    f"base_url is required for embedding provider '{provider}'.",
                    400,
                )
            trimmed = raw_base.rstrip("/")
            target = trimmed if trimmed.endswith("/embeddings") else f"{trimmed}/embeddings"
            url, _ = await resolve_and_validate_url_async(
                target,
                allow_private=allow_private_urls,
                allowed_hosts=allowed_internal_hosts,
            )
            if api_key:
                if provider == "custom_openai":
                    headers[(config.auth_header_name or "Authorization").strip()] = (
                        f"{config.auth_header_prefix}{api_key}"
                    )
                else:
                    headers["Authorization"] = f"Bearer {api_key}"
            payload = {"model": config.model_id.strip(), "input": [PROBE_TEXT]}

        async with create_ssrf_safe_async_client(
            timeout=DEFAULT_PROBE_TIMEOUT,
            allow_private=allow_private_urls,
            allowed_hosts=allowed_internal_hosts,
            transport=transport,
        ) as client:
            resp = await client.post(url, json=payload, headers=headers)

        if resp.status_code >= 300:
            raise map_http_status_error(
                resp.status_code,
                resp.text,
                provider=provider,
                api_key=api_key,
            )

        body = resp.json()
        vector = _extract_embedding_vector(provider, body, config.request_adapter)
        dim = len(vector)
        elapsed = max(0, int((time.monotonic() - started) * 1000))

        if dim not in SUPPORTED_EMBEDDING_DIMS:
            return ConnectionTestResponse(
                ok=False,
                latency_ms=elapsed,
                models=[config.model_id],
                discovered_dimensions=dim,
                error_code="UNSUPPORTED_EMBEDDING_DIMENSION",
                error=(
                    f"Endpoint returned {dim}-dimensional vectors, which is unsupported. "
                    f"Supported pgvector HNSW dimensions: {sorted(SUPPORTED_EMBEDDING_DIMS)}."
                ),
            )

        return ConnectionTestResponse(
            ok=True,
            latency_ms=elapsed,
            models=[config.model_id],
            discovered_dimensions=dim,
            error_code=None,
            error=None,
        )
    except (LLMProviderError, SSRFError, Exception) as exc:
        mapped = (
            exc
            if isinstance(exc, LLMProviderError)
            else map_transport_error(exc, provider=provider, api_key=api_key)
        )
        return ConnectionTestResponse(
            ok=False,
            latency_ms=max(0, int((time.monotonic() - started) * 1000)),
            models=[],
            discovered_dimensions=None,
            error_code=mapped.code,
            error=redact_secret(mapped.message, api_key),
        )


async def probe_rerank_connection(
    config: LLMConnectionConfig,
    *,
    transport: Optional[httpx.AsyncBaseTransport] = None,
    allow_private_urls: Optional[bool] = None,
    allowed_internal_hosts: Optional[List[str]] = None,
) -> ConnectionTestResponse:
    """Probe a reranker API endpoint (Cohere, Jina, or custom HTTP/OpenAI-compat)."""
    started = time.monotonic()
    provider = config.provider.strip().lower()
    api_key = (config.api_key or "").strip() or resolve_platform_api_key(provider)

    try:
        headers: Dict[str, str] = {"Content-Type": "application/json"}
        headers.update(sanitize_custom_headers(config.custom_headers))

        if provider == "cohere":
            base = (config.base_url or "https://api.cohere.com/v2").strip().rstrip("/")
            target = base if base.endswith("/rerank") else f"{base}/rerank"
        elif provider == "jina":
            base = (config.base_url or "https://api.jina.ai/v1").strip().rstrip("/")
            target = base if base.endswith("/rerank") else f"{base}/rerank"
        else:
            raw_base = (config.base_url or "").strip()
            if not raw_base:
                raise LLMProviderError(
                    "PROVIDER_BAD_REQUEST",
                    f"base_url is required for rerank provider '{provider}'.",
                    400,
                )
            target = raw_base

        url, _ = await resolve_and_validate_url_async(
            target,
            allow_private=allow_private_urls,
            allowed_hosts=allowed_internal_hosts,
        )
        if api_key:
            header_name = (
                (config.auth_header_name or "Authorization").strip()
                if provider in ("custom_openai", "custom_http")
                else "Authorization"
            )
            header_prefix = (
                config.auth_header_prefix
                if provider in ("custom_openai", "custom_http")
                else "Bearer "
            )
            headers[header_name] = f"{header_prefix}{api_key}"

        payload = {
            "model": config.model_id.strip(),
            "query": "connectivity probe",
            "documents": ["VectraForge connectivity probe document."],
            "top_n": 1,
        }

        async with create_ssrf_safe_async_client(
            timeout=DEFAULT_PROBE_TIMEOUT,
            allow_private=allow_private_urls,
            allowed_hosts=allowed_internal_hosts,
            transport=transport,
        ) as client:
            resp = await client.post(url, json=payload, headers=headers)

        if resp.status_code >= 300:
            raise map_http_status_error(
                resp.status_code,
                resp.text,
                provider=provider,
                api_key=api_key,
            )

        return ConnectionTestResponse(
            ok=True,
            latency_ms=max(0, int((time.monotonic() - started) * 1000)),
            models=[config.model_id],
            discovered_dimensions=None,
            error_code=None,
            error=None,
        )
    except (LLMProviderError, SSRFError, Exception) as exc:
        mapped = (
            exc
            if isinstance(exc, LLMProviderError)
            else map_transport_error(exc, provider=provider, api_key=api_key)
        )
        return ConnectionTestResponse(
            ok=False,
            latency_ms=max(0, int((time.monotonic() - started) * 1000)),
            models=[],
            discovered_dimensions=None,
            error_code=mapped.code,
            error=redact_secret(mapped.message, api_key),
        )


async def run_connection_test(
    request: ConnectionTestRequest,
    *,
    header_workspace_id: Optional[str] = None,
    transport: Optional[httpx.AsyncBaseTransport] = None,
    connection_pool: Optional[pg_pool.ThreadedConnectionPool] = None,
    allow_private_urls: Optional[bool] = None,
    allowed_internal_hosts: Optional[List[str]] = None,
) -> ConnectionTestResponse:
    """Test a saved or draft chat LLM, custom embedding, or rerank connection."""
    workspace_id = (request.workspace_id or header_workspace_id or "").strip()
    saved_row: Optional[Dict[str, Any]] = None
    decrypted_key: Optional[str] = None

    if request.connection_id:
        if not is_valid_uuid(request.connection_id):
            raise LLMProviderError("PROVIDER_BAD_REQUEST", "connection_id must be a valid UUID.", 400)
        if not is_valid_uuid(workspace_id):
            raise LLMProviderError(
                "PROVIDER_BAD_REQUEST",
                "workspace_id is required when testing a saved connection.",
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
                decrypted_key = decrypt_secret(str(saved_row["encrypted_api_key"]), workspace_id)
            except CryptoError as exc:
                return ConnectionTestResponse(
                    ok=False,
                    latency_ms=0,
                    models=[],
                    error_code="CREDENTIAL_DECRYPT_FAILED",
                    error=f"Failed to decrypt stored API key: {exc}",
                )

    purpose = request.purpose or (str(saved_row["purpose"]) if saved_row else "chat")
    provider = (request.provider or (str(saved_row["provider"]) if saved_row else "")).strip().lower()
    model_id = (request.model_id or (str(saved_row["model_id"]) if saved_row else "")).strip()

    if not provider or not model_id:
        raise LLMProviderError(
            "PROVIDER_BAD_REQUEST",
            "provider and model_id are required to test a connection.",
            400,
        )

    effective_api_key = request.api_key if request.api_key is not None else decrypted_key
    if not effective_api_key and purpose == "chat":
        effective_api_key = resolve_platform_llm_api_key(provider)

    config = LLMConnectionConfig(
        id=str(saved_row["id"]) if saved_row else "draft-test",
        workspace_id=workspace_id or "draft",
        provider=provider,
        model_id=model_id,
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
        default_params=dict(
            request.default_params
            if request.default_params is not None
            else ((saved_row or {}).get("default_params") or {})
        ),
        context_window_tokens=int(
            request.context_window_tokens
            if request.context_window_tokens is not None
            else ((saved_row or {}).get("context_window_tokens") or 8192)
        ),
    )

    if purpose == "embedding":
        result = await probe_embedding_connection(
            config,
            transport=transport,
            allow_private_urls=allow_private_urls,
            allowed_internal_hosts=allowed_internal_hosts,
        )
    elif purpose == "rerank":
        result = await probe_rerank_connection(
            config,
            transport=transport,
            allow_private_urls=allow_private_urls,
            allowed_internal_hosts=allowed_internal_hosts,
        )
    else:
        adapter = create_llm_provider(
            config,
            transport=transport,
            allow_private_urls=allow_private_urls,
            allowed_internal_hosts=allowed_internal_hosts,
        )
        try:
            raw_probe = await adapter.test_connection()
        finally:
            if hasattr(adapter, "aclose"):
                await adapter.aclose()  # type: ignore[attr-defined]
        result = ConnectionTestResponse(
            ok=bool(raw_probe.get("ok")),
            latency_ms=int(raw_probe.get("latency_ms") or 0),
            models=list(raw_probe.get("models") or []),
            discovered_dimensions=None,
            error_code=raw_probe.get("error_code"),
            error=redact_secret(raw_probe.get("error") or "", effective_api_key) or None,
        )

    if saved_row is not None and request.persist_result:
        await run_db(
            _persist_test_result_sync,
            connection_id=str(saved_row["id"]),
            workspace_id=workspace_id,
            result=result,
            connection_pool=connection_pool,
        )

    return result
