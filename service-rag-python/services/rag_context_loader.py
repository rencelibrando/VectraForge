"""PostgreSQL context loader and usage logger for retrieval and chat routers.

Isolates all SQL reads/writes for KB configuration, encrypted credentials, and
usage_events away from thin FastAPI routers (SRP + DIP), without nested pool
checkouts or redundant per-connection queries.
"""

from __future__ import annotations

import logging
import os
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

from psycopg2 import pool as pg_pool
from psycopg2.extras import Json, RealDictCursor

from core.config import PLATFORM_LOCAL_LLM_MODEL, PLATFORM_LOCAL_LLM_URL
from core.db import get_db_connection, run_db
from schemas.contracts import EmbeddingModelSpec
from services.adapters.embeddings.registry import (
    EmbeddingCatalogRegistry,
    build_custom_embedding_spec,
    default_embedding_catalog_registry,
    resolve_platform_api_key,
)
from services.adapters.llm_providers.factory import (
    LLMProviderFactory,
    default_llm_provider_factory,
    resolve_platform_llm_api_key,
)
from services.config_resolver import resolve_effective_kb_row
from services.crypto import decrypt_secret
from services.memory import is_valid_uuid
from services.pipeline.base import PipelineInputError
from services.pipeline.pii import redact_pii
from services.ports.llm import BaseLLMProvider, LLMConnectionConfig

logger = logging.getLogger(__name__)

_LLM_CONN_COLUMNS = """
    id, workspace_id, purpose, provider, base_url, model_id,
    encrypted_api_key, auth_header_name, auth_header_prefix,
    custom_headers, request_adapter, default_params,
    context_window_tokens, embedding_dim, is_default, created_at
"""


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
    rewrite_llm: Optional[BaseLLMProvider] = None
    judge_llm: Optional[BaseLLMProvider] = None
    profiles: List[Dict[str, Any]] = field(default_factory=list)


def _deep_merge_dicts(base: Dict[str, Any], patch: Dict[str, Any]) -> Dict[str, Any]:
    merged: Dict[str, Any] = dict(base or {})
    for key, val in (patch or {}).items():
        if isinstance(val, dict) and isinstance(merged.get(key), dict):
            merged[key] = _deep_merge_dicts(merged[key], val)
        else:
            merged[key] = val
    return merged


def apply_kb_config_overrides(
    kb_row: Dict[str, Any],
    config_overrides: Optional[Dict[str, Any]] = None,
    *,
    disable_memory: bool = False,
) -> Dict[str, Any]:
    """Apply ephemeral in-memory overrides to a KB row copy without mutating Postgres."""
    cloned: Dict[str, Any] = dict(kb_row)
    for json_col in ("retrieval_config", "prompt_config", "generation_config", "guardrail_config"):
        raw = cloned.get(json_col)
        cloned[json_col] = dict(raw) if isinstance(raw, dict) else {}

    overrides = config_overrides or {}
    if overrides.get("system_prompt") is not None:
        cloned["system_prompt"] = str(overrides["system_prompt"])
    for json_col in ("retrieval_config", "prompt_config", "generation_config", "guardrail_config"):
        patch = overrides.get(json_col)
        if isinstance(patch, dict) and patch:
            cloned[json_col] = _deep_merge_dicts(cloned[json_col], patch)

    if disable_memory:
        cloned["generation_config"]["memory_enabled"] = False
    return cloned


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


def _select_workspace_connections(
    cur: Any, workspace_id: str
) -> List[Dict[str, Any]]:
    """Load all llm_connections for the workspace in a single indexed query."""
    cur.execute(
        f"""
        SELECT {_LLM_CONN_COLUMNS}
        FROM public.llm_connections
        WHERE workspace_id = %s::uuid
        ORDER BY is_default DESC, created_at ASC
        """,
        (workspace_id,),
    )
    return [dict(r) for r in cur.fetchall()]


def _resolve_kb_row_context(
    *,
    kb: Dict[str, Any],
    workspace_id: str,
    embedding_spec: EmbeddingModelSpec,
    ws_conns: List[Dict[str, Any]],
    llm_connection_id: Optional[str],
    judge_llm_connection_id: Optional[str] = None,
    reranker_override: Optional[str],
    require_chat_llm: bool,
    factory: LLMProviderFactory,
    profiles: Optional[List[Dict[str, Any]]] = None,
) -> ResolvedRagContext:
    r_cfg = dict(kb.get("retrieval_config") or {})
    qr_cfg = r_cfg.get("query_rewrite") if isinstance(r_cfg.get("query_rewrite"), dict) else {}
    reranker_name = str(reranker_override or r_cfg.get("reranker") or "none").strip().lower()
    embed_conn_id = (
        str(kb["embedding_connection_id"]) if kb.get("embedding_connection_id") else None
    )
    by_id: Dict[str, Dict[str, Any]] = {str(c["id"]): c for c in ws_conns}

    embed_conn_row: Optional[Dict[str, Any]] = (
        by_id.get(embed_conn_id) if embed_conn_id and is_valid_uuid(embed_conn_id) else None
    )
    if embed_conn_row is None and embedding_spec.deployment_type == "cloud_api":
        provider_matches = [
            c
            for c in ws_conns
            if c.get("provider") == embedding_spec.provider and c.get("encrypted_api_key")
        ]
        provider_matches.sort(key=lambda c: (0 if c.get("purpose") == "embedding" else 1))
        if provider_matches:
            embed_conn_row = provider_matches[0]

    reranker_conn_row: Optional[Dict[str, Any]] = None
    if reranker_name in ("cohere", "jina"):
        rr_matches = [c for c in ws_conns if c.get("provider") == reranker_name]
        rr_matches.sort(key=lambda c: (0 if c.get("purpose") == "rerank" else 1))
        if rr_matches:
            reranker_conn_row = rr_matches[0]

    primary_llm_row: Optional[Dict[str, Any]] = None
    fallback_llm_row: Optional[Dict[str, Any]] = None
    if require_chat_llm:
        if llm_connection_id:
            cand = by_id.get(llm_connection_id) if is_valid_uuid(llm_connection_id) else None
            if cand is None or cand.get("purpose") != "chat":
                raise PipelineInputError(
                    "LLM_CONNECTION_NOT_FOUND",
                    "Selected LLM connection was not found in this workspace.",
                    status_code=404,
                )
            primary_llm_row = cand
        elif kb.get("default_llm_connection_id"):
            cand = by_id.get(str(kb["default_llm_connection_id"]))
            if cand is not None and cand.get("purpose") == "chat":
                primary_llm_row = cand
        if primary_llm_row is None:
            for c in ws_conns:
                if c.get("purpose") == "chat":
                    primary_llm_row = c
                    break
        fallback_id = (
            str(kb["fallback_llm_connection_id"])
            if kb.get("fallback_llm_connection_id")
            else None
        )
        if fallback_id and (
            primary_llm_row is None or str(primary_llm_row["id"]) != fallback_id
        ):
            cand = by_id.get(fallback_id)
            if cand is not None and cand.get("purpose") == "chat":
                fallback_llm_row = cand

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
    judge_llm: Optional[BaseLLMProvider] = None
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
        if judge_llm_connection_id and is_valid_uuid(judge_llm_connection_id):
            judge_row = by_id.get(judge_llm_connection_id)
            if judge_row is None or judge_row.get("purpose") != "chat":
                raise PipelineInputError(
                    "JUDGE_LLM_CONNECTION_NOT_FOUND",
                    "Selected judge LLM connection was not found in this workspace.",
                    status_code=404,
                )
            judge_llm = factory.create(_row_to_llm_config(judge_row, workspace_id))
        else:
            judge_llm = primary_llm

    rewrite_llm: Optional[BaseLLMProvider] = None
    if bool(qr_cfg.get("enabled", False)):
        rw_conn_id = str(qr_cfg.get("llm_connection_id") or "").strip()
        if rw_conn_id and is_valid_uuid(rw_conn_id):
            rw_row = by_id.get(rw_conn_id)
            if rw_row is not None and rw_row.get("purpose") == "chat":
                rewrite_llm = factory.create(_row_to_llm_config(rw_row, workspace_id))
        if rewrite_llm is None and primary_llm is not None:
            rewrite_llm = primary_llm
        elif rewrite_llm is None:
            rw_row = by_id.get(str(kb.get("default_llm_connection_id") or ""))
            if rw_row is None or rw_row.get("purpose") != "chat":
                rw_row = next((c for c in ws_conns if c.get("purpose") == "chat"), None)
            rw_cfg = (
                _row_to_llm_config(rw_row, workspace_id)
                if rw_row is not None
                else _platform_fallback_llm_config(workspace_id)
            )
            if rw_cfg is not None:
                rewrite_llm = factory.create(rw_cfg)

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
        rewrite_llm=rewrite_llm,
        judge_llm=judge_llm,
        profiles=list(profiles or []),
    )


def load_rag_context_sync(
    *,
    workspace_id: str,
    kb_id: str,
    llm_connection_id: Optional[str] = None,
    judge_llm_connection_id: Optional[str] = None,
    reranker_override: Optional[str] = None,
    config_overrides: Optional[Dict[str, Any]] = None,
    disable_memory: bool = False,
    require_chat_llm: bool = False,
    embedding_registry: Optional[EmbeddingCatalogRegistry] = None,
    llm_factory: Optional[LLMProviderFactory] = None,
    connection_pool: Optional[pg_pool.ThreadedConnectionPool] = None,
) -> ResolvedRagContext:
    """Load strictly tenant-scoped KB settings, embedding spec, reranker, and LLM providers."""
    contexts = load_multi_kb_contexts_sync(
        workspace_id=workspace_id,
        kb_ids=[kb_id],
        llm_connection_id=llm_connection_id,
        judge_llm_connection_id=judge_llm_connection_id,
        reranker_override=reranker_override,
        config_overrides=config_overrides,
        disable_memory=disable_memory,
        require_chat_llm=require_chat_llm,
        embedding_registry=embedding_registry,
        llm_factory=llm_factory,
        connection_pool=connection_pool,
    )
    return contexts[0]


def load_multi_kb_contexts_sync(
    *,
    workspace_id: str,
    kb_ids: List[str],
    llm_connection_id: Optional[str] = None,
    judge_llm_connection_id: Optional[str] = None,
    reranker_override: Optional[str] = None,
    config_overrides: Optional[Dict[str, Any]] = None,
    disable_memory: bool = False,
    require_chat_llm: bool = False,
    embedding_registry: Optional[EmbeddingCatalogRegistry] = None,
    llm_factory: Optional[LLMProviderFactory] = None,
    connection_pool: Optional[pg_pool.ThreadedConnectionPool] = None,
) -> List[ResolvedRagContext]:
    """Load up to 8 tenant-scoped KB contexts cleanly in a single database checkout."""
    if not is_valid_uuid(workspace_id):
        raise PipelineInputError("INVALID_WORKSPACE_ID", "workspace_id must be a valid UUID.", 400)
    deduped_ids: List[str] = []
    seen_ids = set()
    for raw_id in kb_ids:
        cleaned = str(raw_id or "").strip()
        if not is_valid_uuid(cleaned):
            raise PipelineInputError("INVALID_KB_ID", "kb_id must be a valid UUID.", 400)
        if cleaned not in seen_ids:
            seen_ids.add(cleaned)
            deduped_ids.append(cleaned)
    if not deduped_ids or len(deduped_ids) > 8:
        raise PipelineInputError(
            "INVALID_KB_COUNT",
            "kb_ids must contain between 1 and 8 unique Knowledge Base IDs.",
            400,
        )

    emb_reg = embedding_registry or (
        EmbeddingCatalogRegistry(connection_pool=connection_pool)
        if connection_pool is not None
        else default_embedding_catalog_registry
    )
    factory = llm_factory or default_llm_provider_factory

    with get_db_connection(connection_pool) as conn:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                SELECT kb.*, ws.name AS workspace_name, ws.settings AS workspace_settings
                FROM public.knowledge_bases kb
                JOIN public.workspaces ws ON ws.id = kb.workspace_id
                WHERE kb.workspace_id = %s::uuid
                  AND kb.id = ANY(%s::uuid[])
                """,
                (workspace_id, deduped_ids),
            )
            kb_rows = {str(row["id"]): dict(row) for row in cur.fetchall()}
            if len(kb_rows) != len(deduped_ids):
                missing = [kid for kid in deduped_ids if kid not in kb_rows]
                raise PipelineInputError(
                    "KB_NOT_FOUND",
                    f"Knowledge Base(s) not found in this workspace: {', '.join(missing)}",
                    status_code=404,
                )

            specs_by_kb: Dict[str, EmbeddingModelSpec] = {}
            overrides_dict = config_overrides or {}
            effective_reranker_override = reranker_override
            if (
                effective_reranker_override is None
                and isinstance(overrides_dict.get("retrieval_config"), dict)
                and overrides_dict["retrieval_config"].get("reranker")
            ):
                effective_reranker_override = str(overrides_dict["retrieval_config"]["reranker"])
            needs_connections = bool(require_chat_llm or judge_llm_connection_id)
            for kid in deduped_ids:
                resolved_kb = resolve_effective_kb_row(
                    kb_rows[kid],
                    kb_rows[kid].get("workspace_settings"),
                )
                kb = apply_kb_config_overrides(
                    resolved_kb,
                    overrides_dict if overrides_dict else None,
                    disable_memory=disable_memory,
                )
                kb_rows[kid] = kb
                spec = emb_reg.get_spec_sync(str(kb["embedding_model_id"]), cursor=cur)
                specs_by_kb[kid] = spec
                r_cfg = dict(kb.get("retrieval_config") or {})
                qr_cfg = (
                    r_cfg.get("query_rewrite")
                    if isinstance(r_cfg.get("query_rewrite"), dict)
                    else {}
                )
                rr_name = str(effective_reranker_override or r_cfg.get("reranker") or "none").strip().lower()
                if (
                    kb.get("embedding_connection_id") is not None
                    or spec.deployment_type == "cloud_api"
                    or rr_name in ("cohere", "jina")
                    or bool(qr_cfg.get("enabled", False))
                ):
                    needs_connections = True

            cur.execute(
                """
                SELECT id, workspace_id, kb_id, slug, name, priority, is_default,
                       is_enabled, metadata_match, chunking_strategy, chunk_size,
                       chunk_overlap, chunking_config, processing_config,
                       retrieval_config, guardrail_config
                FROM public.kb_profiles
                WHERE workspace_id = %s::uuid
                  AND kb_id = ANY(%s::uuid[])
                  AND is_enabled = TRUE
                ORDER BY priority ASC, created_at ASC
                """,
                (workspace_id, deduped_ids),
            )
            profiles_by_kb: Dict[str, List[Dict[str, Any]]] = {kid: [] for kid in deduped_ids}
            for prof_row in cur.fetchall():
                p_dict = dict(prof_row)
                profiles_by_kb.setdefault(str(p_dict["kb_id"]), []).append(p_dict)

            ws_conns: List[Dict[str, Any]] = (
                _select_workspace_connections(cur, workspace_id) if needs_connections else []
            )
        conn.commit()

    return [
        _resolve_kb_row_context(
            kb=kb_rows[kid],
            workspace_id=workspace_id,
            embedding_spec=specs_by_kb[kid],
            ws_conns=ws_conns,
            llm_connection_id=llm_connection_id,
            judge_llm_connection_id=judge_llm_connection_id,
            reranker_override=effective_reranker_override,
            require_chat_llm=require_chat_llm,
            factory=factory,
            profiles=profiles_by_kb.get(kid, []),
        )
        for kid in deduped_ids
    ]


async def load_multi_kb_contexts(
    *,
    workspace_id: str,
    kb_ids: List[str],
    llm_connection_id: Optional[str] = None,
    judge_llm_connection_id: Optional[str] = None,
    reranker_override: Optional[str] = None,
    config_overrides: Optional[Dict[str, Any]] = None,
    disable_memory: bool = False,
    require_chat_llm: bool = False,
    embedding_registry: Optional[EmbeddingCatalogRegistry] = None,
    llm_factory: Optional[LLMProviderFactory] = None,
    connection_pool: Optional[pg_pool.ThreadedConnectionPool] = None,
) -> List[ResolvedRagContext]:
    """Async wrapper around load_multi_kb_contexts_sync."""
    return await run_db(
        load_multi_kb_contexts_sync,
        workspace_id=workspace_id,
        kb_ids=kb_ids,
        llm_connection_id=llm_connection_id,
        judge_llm_connection_id=judge_llm_connection_id,
        reranker_override=reranker_override,
        config_overrides=config_overrides,
        disable_memory=disable_memory,
        require_chat_llm=require_chat_llm,
        embedding_registry=embedding_registry,
        llm_factory=llm_factory,
        connection_pool=connection_pool,
    )


async def load_rag_context(
    *,
    workspace_id: str,
    kb_id: str,
    llm_connection_id: Optional[str] = None,
    judge_llm_connection_id: Optional[str] = None,
    reranker_override: Optional[str] = None,
    config_overrides: Optional[Dict[str, Any]] = None,
    disable_memory: bool = False,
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
        judge_llm_connection_id=judge_llm_connection_id,
        reranker_override=reranker_override,
        config_overrides=config_overrides,
        disable_memory=disable_memory,
        require_chat_llm=require_chat_llm,
        embedding_registry=embedding_registry,
        llm_factory=llm_factory,
        connection_pool=connection_pool,
    )


GUARDRAIL_BLOCK_REASONS = frozenset({"blocked_keyword", "nli_grounding_failed"})


def truncate_trace_preview(text: Optional[str], max_chars: int = 500) -> Optional[str]:
    """Strip surrounding whitespace and cap a trace preview to max_chars."""
    if text is None:
        return None
    cleaned = str(text).strip()
    if not cleaned:
        return None
    limit = max(1, int(max_chars))
    if len(cleaned) <= limit:
        return cleaned
    if limit <= 3:
        return cleaned[:limit]
    return cleaned[: limit - 3].rstrip() + "..."


def is_guardrail_blocked(abstention_reason: Optional[str]) -> bool:
    """Return True when abstention_reason matches an active guardrail block stage."""
    return (abstention_reason or "").strip().lower() in GUARDRAIL_BLOCK_REASONS


def sanitize_trace_query_preview(
    raw_query: Optional[str],
    guardrail_config: Optional[Dict[str, Any]] = None,
) -> Optional[str]:
    """Apply KB input PII redaction (if enabled) before persisting a query trace preview."""
    if not raw_query:
        return None
    text = str(raw_query)
    pii_cfg = (
        guardrail_config.get("pii_redaction")
        if isinstance(guardrail_config, dict)
        else None
    )
    if (
        isinstance(pii_cfg, dict)
        and bool(pii_cfg.get("enabled"))
        and bool(pii_cfg.get("redact_input", True))
    ):
        entities = pii_cfg.get("entities") or ["email", "phone", "credit_card", "ssn_id"]
        try:
            text, _ = redact_pii(text, list(entities))
        except Exception:
            pass
    return truncate_trace_preview(text, max_chars=500)


def resolve_end_user_attribution(
    *,
    api_key_id: Optional[str],
    user_id: Optional[str],
    user_name: Optional[str] = None,
    user_email: Optional[str] = None,
) -> tuple[Optional[str], Optional[str], Optional[str]]:
    """Return (end_user_id, end_user_name, end_user_email) for external /v1 API callers."""
    clean_uid = (user_id or "").strip()
    is_external = bool(api_key_id) or (
        bool(clean_uid) and clean_uid != "anon" and not is_valid_uuid(clean_uid)
    )
    if not is_external:
        return None, None, None
    end_uid = clean_uid[:128] if (clean_uid and clean_uid != "anon") else None
    end_name = (user_name or "").strip()[:120] or None
    end_email = (user_email or "").strip()[:254] or None
    return end_uid, end_name, end_email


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
    stage_timings_ms: Optional[Dict[str, int]] = None,
    cache_hit: bool = False,
    queried_kb_ids: Optional[List[str]] = None,
    query_preview: Optional[str] = None,
    response_preview: Optional[str] = None,
    abstained: bool = False,
    guardrail_blocked: bool = False,
    abstention_reason: Optional[str] = None,
    error_code: Optional[str] = None,
    session_id: Optional[str] = None,
    user_id: Optional[str] = None,
    end_user_id: Optional[str] = None,
    end_user_name: Optional[str] = None,
    end_user_email: Optional[str] = None,
    citations_count: int = 0,
    connection_pool: Optional[pg_pool.ThreadedConnectionPool] = None,
) -> None:
    """Insert a usage_events telemetry row for retrieve or chat_completion."""
    if not is_valid_uuid(workspace_id) or not is_valid_uuid(kb_id):
        return
    valid_key_id = api_key_id if is_valid_uuid(api_key_id) else None
    valid_session_id = session_id if is_valid_uuid(session_id) else None
    valid_user_id = user_id if is_valid_uuid(user_id) else None
    valid_queried_ids = (
        [kid for kid in queried_kb_ids if is_valid_uuid(kid)]
        if queried_kb_ids
        else None
    )
    safe_query_preview = truncate_trace_preview(query_preview, max_chars=500)
    safe_response_preview = truncate_trace_preview(response_preview, max_chars=500)
    safe_abstention_reason = (
        str(abstention_reason).strip()[:120] if abstention_reason else None
    )
    safe_error_code = str(error_code).strip()[:120] if error_code else None
    safe_end_user_id = str(end_user_id).strip()[:128] if end_user_id else None
    safe_end_user_name = str(end_user_name).strip()[:120] if end_user_name else None
    safe_end_user_email = str(end_user_email).strip()[:254] if end_user_email else None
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
            grounding_score,
            stage_timings_ms,
            cache_hit,
            queried_kb_ids,
            query_preview,
            response_preview,
            abstained,
            guardrail_blocked,
            abstention_reason,
            error_code,
            session_id,
            user_id,
            citations_count,
            end_user_id,
            end_user_name,
            end_user_email
        )
        VALUES (
            %s::uuid, %s::uuid, %s::uuid, %s, %s, %s, %s, %s, %s, %s,
            %s::jsonb, %s, %s::uuid[], %s, %s, %s, %s, %s, %s, %s::uuid, %s::uuid,
            %s, %s, %s, %s
        )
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
                        Json(stage_timings_ms) if stage_timings_ms is not None else None,
                        bool(cache_hit),
                        valid_queried_ids or None,
                        safe_query_preview,
                        safe_response_preview,
                        bool(abstained),
                        bool(guardrail_blocked),
                        safe_abstention_reason or None,
                        safe_error_code or None,
                        valid_session_id,
                        valid_user_id,
                        max(0, int(citations_count)),
                        safe_end_user_id or None,
                        safe_end_user_name or None,
                        safe_end_user_email or None,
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
    stage_timings_ms: Optional[Dict[str, int]] = None,
    cache_hit: bool = False,
    queried_kb_ids: Optional[List[str]] = None,
    query_preview: Optional[str] = None,
    response_preview: Optional[str] = None,
    abstained: bool = False,
    guardrail_blocked: bool = False,
    abstention_reason: Optional[str] = None,
    error_code: Optional[str] = None,
    session_id: Optional[str] = None,
    user_id: Optional[str] = None,
    end_user_id: Optional[str] = None,
    end_user_name: Optional[str] = None,
    end_user_email: Optional[str] = None,
    citations_count: int = 0,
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
        stage_timings_ms=stage_timings_ms,
        cache_hit=cache_hit,
        queried_kb_ids=queried_kb_ids,
        query_preview=query_preview,
        response_preview=response_preview,
        abstained=abstained,
        guardrail_blocked=guardrail_blocked,
        abstention_reason=abstention_reason,
        error_code=error_code,
        session_id=session_id,
        user_id=user_id,
        end_user_id=end_user_id,
        end_user_name=end_user_name,
        end_user_email=end_user_email,
        citations_count=citations_count,
        connection_pool=connection_pool,
    )
