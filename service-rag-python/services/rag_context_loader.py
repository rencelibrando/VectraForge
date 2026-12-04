"""PostgreSQL context loader and usage logger for retrieval and chat routers.

Isolates all SQL reads/writes for KB configuration, encrypted credentials, and
usage_events away from thin FastAPI routers (SRP + DIP).
"""

from __future__ import annotations

import logging
import os
from dataclasses import dataclass
from typing import Any, Dict, Optional

from psycopg2 import pool as pg_pool
from psycopg2.extras import RealDictCursor

from core.config import PLATFORM_LOCAL_LLM_MODEL, PLATFORM_LOCAL_LLM_URL
from core.db import get_db_connection, run_db
from schemas.contracts import EmbeddingModelSpec
from services.adapters.embeddings.registry import (
    EmbeddingCatalogRegistry,
    build_custom_embedding_spec,
    resolve_platform_api_key,
)
from services.adapters.llm_providers.factory import (
    LLMProviderFactory,
    default_llm_provider_factory,
    resolve_platform_llm_api_key,
)
from services.crypto import decrypt_secret
from services.memory import is_valid_uuid
from services.pipeline.base import PipelineInputError
from services.ports.llm import BaseLLMProvider, LLMConnectionConfig

logger = logging.getLogger(__name__)


@dataclass
class ResolvedRagContext:
    """Loaded KB configuration plus decrypted runtime credentials."""

    kb: Dict[str, Any]
    company_name: str
    embedding_spec: EmbeddingModelSpec
    embedding_api_key: Optional[str]
    embedding_base_url: Optional[str]
    embedding_auth_header_name: str
    embedding_auth_header_prefix: str
    embedding_custom_headers: Dict[str, str]
    reranker_api_key: Optional[str]
    reranker_model_id: Optional[str]
    reranker_base_url: Optional[str]
    primary_llm: Optional[BaseLLMProvider]
    fallback_llm: Optional[BaseLLMProvider]


def _row_to_llm_config(row: Dict[str, Any], workspace_id: str) -> LLMConnectionConfig:
    api_key: Optional[str] = None
    if row.get("encrypted_api_key"):
        api_key = decrypt_secret(str(row["encrypted_api_key"]), workspace_id)
    if not api_key:
        api_key = resolve_platform_llm_api_key(str(row.get("provider") or ""))

    return LLMConnectionConfig(
        id=str(row["id"]),
        workspace_id=workspace_id,
        provider=str(row["provider"]),
        model_id=str(row["model_id"]),
        base_url=str(row["base_url"]) if row.get("base_url") else None,
        api_key=api_key,
        auth_header_name=str(row.get("auth_header_name") or "Authorization"),
        auth_header_prefix=str(
            row["auth_header_prefix"] if row.get("auth_header_prefix") is not None else "Bearer "
        ),
        custom_headers={
            str(k): str(v) for k, v in (row.get("custom_headers") or {}).items()
        },
        request_adapter=dict(row.get("request_adapter") or {}),
        default_params=dict(row.get("default_params") or {}),
        context_window_tokens=int(row.get("context_window_tokens") or 8192),
    )


def _platform_fallback_llm_config(workspace_id: str) -> Optional[LLMConnectionConfig]:
    local_url = (os.getenv("PLATFORM_LOCAL_LLM_URL") or PLATFORM_LOCAL_LLM_URL or "").strip()
    local_model = (os.getenv("PLATFORM_LOCAL_LLM_MODEL") or PLATFORM_LOCAL_LLM_MODEL or "").strip()
    if local_url and local_model:
        return LLMConnectionConfig(
            id="platform-local-default",
            workspace_id=workspace_id,
            provider="lmstudio",
            model_id=local_model,
            base_url=local_url,
            context_window_tokens=8192,
        )
    return None


def _load_connection_by_id(
    cur: Any,
    workspace_id: str,
    connection_id: Optional[str],
    *,
    purpose: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    if not connection_id or not is_valid_uuid(connection_id):
        return None
    if purpose:
        cur.execute(
            """
            SELECT *
            FROM public.llm_connections
            WHERE id = %s::uuid
              AND workspace_id = %s::uuid
              AND purpose = %s
            LIMIT 1
            """,
            (connection_id, workspace_id, purpose),
        )
    else:
        cur.execute(
            """
            SELECT *
            FROM public.llm_connections
            WHERE id = %s::uuid
              AND workspace_id = %s::uuid
            LIMIT 1
            """,
            (connection_id, workspace_id),
        )
    row = cur.fetchone()
    return dict(row) if row else None


def load_rag_context_sync(
    *,
    workspace_id: str,
    kb_id: str,
    llm_connection_id: Optional[str] = None,
    reranker_override: Optional[str] = None,
    require_chat_llm: bool = False,
    embedding_registry: Optional[EmbeddingCatalogRegistry] = None,
    llm_factory: Optional[LLMProviderFactory] = None,
    connection_pool: Optional[pg_pool.ThreadedConnectionPool] = None,
) -> ResolvedRagContext:
    """Load strictly tenant-scoped KB settings, embedding spec, reranker, and LLM providers."""
    if not is_valid_uuid(workspace_id):
        raise PipelineInputError("INVALID_WORKSPACE_ID", "workspace_id must be a valid UUID.", 400)
    if not is_valid_uuid(kb_id):
        raise PipelineInputError("INVALID_KB_ID", "kb_id must be a valid UUID.", 400)

    emb_reg = embedding_registry or EmbeddingCatalogRegistry(connection_pool=connection_pool)
    factory = llm_factory or default_llm_provider_factory

    with get_db_connection(connection_pool) as conn:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                SELECT kb.*, ws.name AS workspace_name, ws.settings AS workspace_settings
                FROM public.knowledge_bases kb
                JOIN public.workspaces ws ON ws.id = kb.workspace_id
                WHERE kb.id = %s::uuid
                  AND kb.workspace_id = %s::uuid
                LIMIT 1
                """,
                (kb_id, workspace_id),
            )
            kb_row = cur.fetchone()
            if kb_row is None:
                raise PipelineInputError(
                    "KB_NOT_FOUND",
                    "Knowledge Base was not found in this workspace.",
                    status_code=404,
                )
            kb = dict(kb_row)

            # Resolve embedding spec and credentials
            embedding_spec = emb_reg.get_spec_sync(str(kb["embedding_model_id"]))
            embed_conn_id = (
                str(kb["embedding_connection_id"])
                if kb.get("embedding_connection_id")
                else None
            )
            embed_conn_row = _load_connection_by_id(cur, workspace_id, embed_conn_id)
            if embed_conn_row is None and embedding_spec.deployment_type == "cloud_api":
                cur.execute(
                    """
                    SELECT *
                    FROM public.llm_connections
                    WHERE workspace_id = %s::uuid
                      AND provider = %s
                      AND encrypted_api_key IS NOT NULL
                    ORDER BY (purpose = 'embedding') DESC, is_default DESC, created_at ASC
                    LIMIT 1
                    """,
                    (workspace_id, embedding_spec.provider),
                )
                found = cur.fetchone()
                if found:
                    embed_conn_row = dict(found)

            # Resolve optional reranker credentials
            r_cfg = dict(kb.get("retrieval_config") or {})
            reranker_name = str(
                reranker_override or r_cfg.get("reranker") or "none"
            ).strip().lower()
            reranker_conn_row: Optional[Dict[str, Any]] = None
            if reranker_name in ("cohere", "jina"):
                cur.execute(
                    """
                    SELECT *
                    FROM public.llm_connections
                    WHERE workspace_id = %s::uuid
                      AND provider = %s
                    ORDER BY (purpose = 'rerank') DESC, is_default DESC, created_at ASC
                    LIMIT 1
                    """,
                    (workspace_id, reranker_name),
                )
                found_rr = cur.fetchone()
                if found_rr:
                    reranker_conn_row = dict(found_rr)

            # Resolve primary & fallback chat LLMs when requested
            primary_llm_row: Optional[Dict[str, Any]] = None
            fallback_llm_row: Optional[Dict[str, Any]] = None
            if require_chat_llm:
                if llm_connection_id:
                    primary_llm_row = _load_connection_by_id(
                        cur, workspace_id, llm_connection_id, purpose="chat"
                    )
                    if primary_llm_row is None:
                        raise PipelineInputError(
                            "LLM_CONNECTION_NOT_FOUND",
                            "Selected LLM connection was not found in this workspace.",
                            status_code=404,
                        )
                elif kb.get("default_llm_connection_id"):
                    primary_llm_row = _load_connection_by_id(
                        cur,
                        workspace_id,
                        str(kb["default_llm_connection_id"]),
                        purpose="chat",
                    )

                if primary_llm_row is None:
                    cur.execute(
                        """
                        SELECT *
                        FROM public.llm_connections
                        WHERE workspace_id = %s::uuid
                          AND purpose = 'chat'
                        ORDER BY is_default DESC, created_at ASC
                        LIMIT 1
                        """,
                        (workspace_id,),
                    )
                    ws_default = cur.fetchone()
                    if ws_default:
                        primary_llm_row = dict(ws_default)

                fallback_id = (
                    str(kb["fallback_llm_connection_id"])
                    if kb.get("fallback_llm_connection_id")
                    else None
                )
                if fallback_id and (
                    primary_llm_row is None or str(primary_llm_row["id"]) != fallback_id
                ):
                    fallback_llm_row = _load_connection_by_id(
                        cur, workspace_id, fallback_id, purpose="chat"
                    )
        conn.commit()

    embed_api_key: Optional[str] = None
    embed_base_url: Optional[str] = None
    embed_auth_header = "Authorization"
    embed_auth_prefix = "Bearer "
    embed_custom_headers: Dict[str, str] = {}
    if embed_conn_row is not None:
        if embed_conn_row.get("encrypted_api_key"):
            embed_api_key = decrypt_secret(str(embed_conn_row["encrypted_api_key"]), workspace_id)
        if embed_conn_row.get("base_url"):
            embed_base_url = str(embed_conn_row["base_url"])
        if embed_conn_row.get("auth_header_name"):
            embed_auth_header = str(embed_conn_row["auth_header_name"])
        if embed_conn_row.get("auth_header_prefix") is not None:
            embed_auth_prefix = str(embed_conn_row["auth_header_prefix"])
        if isinstance(embed_conn_row.get("custom_headers"), dict):
            embed_custom_headers = {
                str(k): str(v) for k, v in embed_conn_row["custom_headers"].items()
            }
        if embedding_spec.deployment_type == "custom_api":
            embedding_spec = build_custom_embedding_spec(
                catalog_id=embedding_spec.id,
                provider=str(embed_conn_row.get("provider") or embedding_spec.provider),
                model_name=str(embed_conn_row.get("model_id") or embedding_spec.model_name),
                dimensions=int(embed_conn_row.get("embedding_dim") or kb["embedding_dim"]),
                max_tokens=embedding_spec.max_tokens,
            )
    if not embed_api_key and embedding_spec.deployment_type == "cloud_api":
        embed_api_key = resolve_platform_api_key(embedding_spec.provider)

    reranker_api_key: Optional[str] = None
    reranker_model_id: Optional[str] = None
    reranker_base_url: Optional[str] = None
    if reranker_conn_row is not None:
        if reranker_conn_row.get("encrypted_api_key"):
            reranker_api_key = decrypt_secret(
                str(reranker_conn_row["encrypted_api_key"]), workspace_id
            )
        if reranker_conn_row.get("purpose") == "rerank" and reranker_conn_row.get("model_id"):
            reranker_model_id = str(reranker_conn_row["model_id"])
        if reranker_conn_row.get("base_url"):
            reranker_base_url = str(reranker_conn_row["base_url"])

    primary_llm: Optional[BaseLLMProvider] = None
    fallback_llm: Optional[BaseLLMProvider] = None
    if require_chat_llm:
        primary_cfg = (
            _row_to_llm_config(primary_llm_row, workspace_id)
            if primary_llm_row is not None
            else _platform_fallback_llm_config(workspace_id)
        )
        if primary_cfg is not None:
            primary_llm = factory.create(primary_cfg)
        if fallback_llm_row is not None:
            fallback_llm = factory.create(_row_to_llm_config(fallback_llm_row, workspace_id))

    ws_settings = kb.get("workspace_settings") or {}
    company_name = (
        str(ws_settings.get("company_name") or "").strip()
        or str(kb.get("workspace_name") or "").strip()
    )

    return ResolvedRagContext(
        kb=kb,
        company_name=company_name,
        embedding_spec=embedding_spec,
        embedding_api_key=embed_api_key,
        embedding_base_url=embed_base_url,
        embedding_auth_header_name=embed_auth_header,
        embedding_auth_header_prefix=embed_auth_prefix,
        embedding_custom_headers=embed_custom_headers,
        reranker_api_key=reranker_api_key,
        reranker_model_id=reranker_model_id,
        reranker_base_url=reranker_base_url,
        primary_llm=primary_llm,
        fallback_llm=fallback_llm,
    )


async def load_rag_context(
    *,
    workspace_id: str,
    kb_id: str,
    llm_connection_id: Optional[str] = None,
    reranker_override: Optional[str] = None,
    require_chat_llm: bool = False,
    embedding_registry: Optional[EmbeddingCatalogRegistry] = None,
    llm_factory: Optional[LLMProviderFactory] = None,
    connection_pool: Optional[pg_pool.ThreadedConnectionPool] = None,
) -> ResolvedRagContext:
    """Async wrapper around load_rag_context_sync."""
    return await run_db(
        load_rag_context_sync,
        workspace_id=workspace_id,
        kb_id=kb_id,
        llm_connection_id=llm_connection_id,
        reranker_override=reranker_override,
        require_chat_llm=require_chat_llm,
        embedding_registry=embedding_registry,
        llm_factory=llm_factory,
        connection_pool=connection_pool,
    )


def record_usage_event_sync(
    *,
    workspace_id: str,
    kb_id: str,
    event_type: str,
    api_key_id: Optional[str] = None,
    provider: Optional[str] = None,
    model_id: Optional[str] = None,
    input_tokens: int = 0,
    output_tokens: int = 0,
    latency_ms: int = 0,
    grounding_score: Optional[float] = None,
    connection_pool: Optional[pg_pool.ThreadedConnectionPool] = None,
) -> None:
    """Insert a usage_events telemetry row for retrieve or chat_completion."""
    if not is_valid_uuid(workspace_id) or not is_valid_uuid(kb_id):
        return
    valid_key_id = api_key_id if is_valid_uuid(api_key_id) else None
    sql = """
        INSERT INTO public.usage_events (
            workspace_id,
            kb_id,
            api_key_id,
            event_type,
            provider,
            model_id,
            input_tokens,
            output_tokens,
            latency_ms,
            grounding_score
        )
        VALUES (%s::uuid, %s::uuid, %s::uuid, %s, %s, %s, %s, %s, %s, %s)
    """
    try:
        with get_db_connection(connection_pool) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    sql,
                    (
                        workspace_id,
                        kb_id,
                        valid_key_id,
                        event_type,
                        provider,
                        model_id,
                        max(0, int(input_tokens)),
                        max(0, int(output_tokens)),
                        max(0, int(latency_ms)),
                        round(float(grounding_score), 2)
                        if grounding_score is not None
                        else None,
                    ),
                )
            conn.commit()
    except Exception as exc:
        logger.warning("Failed to record usage_event (%s): %s", event_type, exc)


async def record_usage_event(
    *,
    workspace_id: str,
    kb_id: str,
    event_type: str,
    api_key_id: Optional[str] = None,
    provider: Optional[str] = None,
    model_id: Optional[str] = None,
    input_tokens: int = 0,
    output_tokens: int = 0,
    latency_ms: int = 0,
    grounding_score: Optional[float] = None,
    connection_pool: Optional[pg_pool.ThreadedConnectionPool] = None,
) -> None:
    """Async wrapper around record_usage_event_sync."""
    await run_db(
        record_usage_event_sync,
        workspace_id=workspace_id,
        kb_id=kb_id,
        event_type=event_type,
        api_key_id=api_key_id,
        provider=provider,
        model_id=model_id,
        input_tokens=input_tokens,
        output_tokens=output_tokens,
        latency_ms=latency_ms,
        grounding_score=grounding_score,
        connection_pool=connection_pool,
    )
