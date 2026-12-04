"""Tenant- and KB-scoped conversation memory backed by PostgreSQL chat_sessions/chat_messages.

All queries strictly scope by ``(workspace_id, kb_id, session_id)`` so a forged or
stale ``session_id`` can never leak conversation history across workspaces or across
knowledge bases. Uses single-connection combined reads and single-statement scoped
inserts to minimize DB round-trips per chat turn.
"""

from __future__ import annotations

import json
import logging
import uuid
from typing import Any, Dict, List, Optional, Sequence, Tuple

from psycopg2 import pool as pg_pool
from psycopg2.extras import RealDictCursor

from core.db import get_db_connection, run_db

logger = logging.getLogger(__name__)

DEFAULT_MAX_TURNS = 10
SUMMARY_MAX_CHARS = 1500


def is_valid_uuid(value: Optional[str]) -> bool:
    """Return True when value parses as a canonical UUID."""
    if not value:
        return False
    try:
        uuid.UUID(str(value).strip())
        return True
    except (ValueError, AttributeError, TypeError):
        return False


def dedupe_consecutive_user_turns(
    history: Sequence[Dict[str, str]],
) -> List[Dict[str, str]]:
    """Collapse consecutive duplicate user messages and normalize valid roles."""
    cleaned: List[Dict[str, str]] = []
    for item in history:
        role = str(item.get("role", "")).strip().lower()
        content = str(item.get("content", "")).strip()
        if role not in ("user", "assistant") or not content:
            continue
        if (
            role == "user"
            and cleaned
            and cleaned[-1]["role"] == "user"
            and cleaned[-1]["content"].strip().lower() == content.lower()
        ):
            continue
        cleaned.append({"role": role, "content": content})
    return cleaned


def resolve_history(
    client_history: Optional[Sequence[Dict[str, Any]]],
    db_history: Optional[Sequence[Dict[str, str]]],
    *,
    max_turns: int = DEFAULT_MAX_TURNS,
) -> List[Dict[str, str]]:
    """Prefer authoritative DB history when present; fall back to normalized client turns."""
    max_messages = max(0, int(max_turns)) * 2
    if max_messages == 0:
        return []

    if db_history:
        return dedupe_consecutive_user_turns(db_history)[-max_messages:]

    normalized: List[Dict[str, str]] = []
    for item in client_history or []:
        if isinstance(item, dict):
            role = str(item.get("role", "")).strip().lower()
            content = str(item.get("content", "")).strip()
        else:
            role = str(getattr(item, "role", "")).strip().lower()
            content = str(getattr(item, "content", "")).strip()
        if role in ("user", "assistant") and content:
            normalized.append({"role": role, "content": content})

    return dedupe_consecutive_user_turns(normalized)[-max_messages:]


def inject_summary_into_system_prompt(system_prompt: str, summary: Optional[str]) -> str:
    """Append a stored session summary to the system prompt when present."""
    if not summary or not summary.strip():
        return system_prompt
    return (
        f"{system_prompt}\n\n"
        "Conversation summary from earlier turns in this session:\n"
        f"{summary.strip()[:SUMMARY_MAX_CHARS]}"
    )


def _normalize_user_uuid(user_id: Optional[str]) -> Optional[str]:
    if not user_id or user_id in ("", "anon"):
        return None
    return str(user_id).strip() if is_valid_uuid(user_id) else None


def verify_session_scope_sync(
    *,
    workspace_id: str,
    kb_id: str,
    session_id: Optional[str],
    user_id: Optional[str] = None,
    connection_pool: Optional[pg_pool.ThreadedConnectionPool] = None,
) -> Optional[Dict[str, Any]]:
    """Verify that session_id exists and strictly belongs to (workspace_id, kb_id)."""
    if (
        not is_valid_uuid(workspace_id)
        or not is_valid_uuid(kb_id)
        or not is_valid_uuid(session_id)
    ):
        return None

    sql = """
        SELECT id, workspace_id, kb_id, llm_connection_id, user_id, title, summary
        FROM public.chat_sessions
        WHERE id = %s::uuid
          AND workspace_id = %s::uuid
          AND kb_id = %s::uuid
        LIMIT 1
    """
    with get_db_connection(connection_pool) as conn:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(sql, (str(session_id), str(workspace_id), str(kb_id)))
            row = cur.fetchone()
        conn.commit()

    if row is None:
        return None
    result = dict(row)
    if user_id and result.get("user_id") and str(result["user_id"]) != str(user_id):
        logger.warning(
            "Session %s user mismatch for workspace %s; ignoring session scope",
            session_id,
            workspace_id,
        )
        return None
    return result


def load_session_context_sync(
    *,
    workspace_id: str,
    kb_id: str,
    session_id: Optional[str],
    max_turns: int = DEFAULT_MAX_TURNS,
    user_id: Optional[str] = None,
    connection_pool: Optional[pg_pool.ThreadedConnectionPool] = None,
) -> Tuple[List[Dict[str, str]], Optional[str]]:
    """Load scoped session history and summary in a single pooled DB connection."""
    if (
        not is_valid_uuid(workspace_id)
        or not is_valid_uuid(kb_id)
        or not is_valid_uuid(session_id)
    ):
        return [], None

    max_messages = max(0, int(max_turns)) * 2
    session_sql = """
        SELECT id, user_id, summary
        FROM public.chat_sessions
        WHERE id = %s::uuid
          AND workspace_id = %s::uuid
          AND kb_id = %s::uuid
        LIMIT 1
    """
    messages_sql = """
        SELECT role, content
        FROM (
            SELECT role, content, created_at
            FROM public.chat_messages
            WHERE session_id = %s::uuid
              AND content IS NOT NULL
              AND content <> ''
            ORDER BY created_at DESC
            LIMIT %s
        ) recent
        ORDER BY created_at ASC
    """
    with get_db_connection(connection_pool) as conn:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(session_sql, (str(session_id), str(workspace_id), str(kb_id)))
            sess_row = cur.fetchone()
            if sess_row is None:
                conn.commit()
                return [], None
            if user_id and sess_row.get("user_id") and str(sess_row["user_id"]) != str(user_id):
                logger.warning(
                    "Session %s user mismatch for workspace %s; ignoring session scope",
                    session_id,
                    workspace_id,
                )
                conn.commit()
                return [], None

            raw_summary = sess_row.get("summary")
            summary = (
                str(raw_summary).strip()
                if raw_summary and str(raw_summary).strip()
                else None
            )

            rows: List[Dict[str, Any]] = []
            if max_messages > 0:
                cur.execute(messages_sql, (str(session_id), max_messages))
                rows = [dict(r) for r in cur.fetchall()]
        conn.commit()

    messages = [
        {"role": str(r["role"]), "content": str(r["content"])}
        for r in rows
        if r.get("role") in ("user", "assistant") and str(r.get("content") or "").strip()
    ]
    return dedupe_consecutive_user_turns(messages), summary


def load_session_history_sync(
    *,
    workspace_id: str,
    kb_id: str,
    session_id: Optional[str],
    max_turns: int = DEFAULT_MAX_TURNS,
    user_id: Optional[str] = None,
    connection_pool: Optional[pg_pool.ThreadedConnectionPool] = None,
) -> List[Dict[str, str]]:
    """Load newest max_turns*2 messages oldest-first scoped strictly to (workspace_id, kb_id)."""
    if max(0, int(max_turns)) == 0:
        return []
    messages, _ = load_session_context_sync(
        workspace_id=workspace_id,
        kb_id=kb_id,
        session_id=session_id,
        max_turns=max_turns,
        user_id=user_id,
        connection_pool=connection_pool,
    )
    return messages


def load_session_summary_sync(
    *,
    workspace_id: str,
    kb_id: str,
    session_id: Optional[str],
    user_id: Optional[str] = None,
    connection_pool: Optional[pg_pool.ThreadedConnectionPool] = None,
) -> Optional[str]:
    """Load chat_sessions.summary strictly scoped to (workspace_id, kb_id, session_id)."""
    _, summary = load_session_context_sync(
        workspace_id=workspace_id,
        kb_id=kb_id,
        session_id=session_id,
        max_turns=0,
        user_id=user_id,
        connection_pool=connection_pool,
    )
    return summary


def save_user_message_sync(
    *,
    workspace_id: str,
    kb_id: str,
    session_id: Optional[str],
    content: str,
    user_id: Optional[str] = None,
    connection_pool: Optional[pg_pool.ThreadedConnectionPool] = None,
) -> bool:
    """Idempotently persist a user turn with single-connection atomic scope verification."""
    text = (content or "").strip()
    if (
        not text
        or not is_valid_uuid(workspace_id)
        or not is_valid_uuid(kb_id)
        or not is_valid_uuid(session_id)
    ):
        return False

    user_uuid = _normalize_user_uuid(user_id)
    with get_db_connection(connection_pool) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", (str(session_id),))
            cur.execute(
                """
                INSERT INTO public.chat_messages (session_id, role, content)
                SELECT s.id, 'user', %s
                FROM public.chat_sessions s
                WHERE s.id = %s::uuid
                  AND s.workspace_id = %s::uuid
                  AND s.kb_id = %s::uuid
                  AND (%s::uuid IS NULL OR s.user_id IS NULL OR s.user_id = %s::uuid)
                  AND NOT EXISTS (
                      SELECT 1
                      FROM public.chat_messages m
                      WHERE m.session_id = s.id
                        AND m.role = 'user'
                        AND btrim(m.content) = %s
                        AND m.created_at > NOW() - INTERVAL '15 seconds'
                  )
                """,
                (
                    text,
                    str(session_id),
                    str(workspace_id),
                    str(kb_id),
                    user_uuid,
                    user_uuid,
                    text,
                ),
            )
            inserted = cur.rowcount > 0
        conn.commit()
    return inserted


def save_assistant_message_sync(
    *,
    workspace_id: str,
    kb_id: str,
    session_id: Optional[str],
    content: str,
    citations: Optional[List[Dict[str, Any]]] = None,
    rag_analytics: Optional[Dict[str, Any]] = None,
    user_id: Optional[str] = None,
    connection_pool: Optional[pg_pool.ThreadedConnectionPool] = None,
) -> bool:
    """Persist an assistant reply with single-statement atomic scope verification."""
    text = (content or "").strip()
    if (
        not text
        or not is_valid_uuid(workspace_id)
        or not is_valid_uuid(kb_id)
        or not is_valid_uuid(session_id)
    ):
        return False

    user_uuid = _normalize_user_uuid(user_id)
    with get_db_connection(connection_pool) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO public.chat_messages (
                    session_id,
                    role,
                    content,
                    citations,
                    rag_analytics
                )
                SELECT s.id, 'assistant', %s, %s::jsonb, %s::jsonb
                FROM public.chat_sessions s
                WHERE s.id = %s::uuid
                  AND s.workspace_id = %s::uuid
                  AND s.kb_id = %s::uuid
                  AND (%s::uuid IS NULL OR s.user_id IS NULL OR s.user_id = %s::uuid)
                """,
                (
                    text,
                    json.dumps(citations) if citations is not None else None,
                    json.dumps(rag_analytics) if rag_analytics is not None else None,
                    str(session_id),
                    str(workspace_id),
                    str(kb_id),
                    user_uuid,
                    user_uuid,
                ),
            )
            inserted = cur.rowcount > 0
        conn.commit()
    return inserted


async def load_session_context(
    *,
    workspace_id: str,
    kb_id: str,
    session_id: Optional[str],
    max_turns: int = DEFAULT_MAX_TURNS,
    user_id: Optional[str] = None,
    connection_pool: Optional[pg_pool.ThreadedConnectionPool] = None,
) -> Tuple[List[Dict[str, str]], Optional[str]]:
    """Async wrapper around load_session_context_sync."""
    return await run_db(
        load_session_context_sync,
        workspace_id=workspace_id,
        kb_id=kb_id,
        session_id=session_id,
        max_turns=max_turns,
        user_id=user_id,
        connection_pool=connection_pool,
    )


async def load_session_history(
    *,
    workspace_id: str,
    kb_id: str,
    session_id: Optional[str],
    max_turns: int = DEFAULT_MAX_TURNS,
    user_id: Optional[str] = None,
    connection_pool: Optional[pg_pool.ThreadedConnectionPool] = None,
) -> List[Dict[str, str]]:
    """Async wrapper around load_session_history_sync."""
    return await run_db(
        load_session_history_sync,
        workspace_id=workspace_id,
        kb_id=kb_id,
        session_id=session_id,
        max_turns=max_turns,
        user_id=user_id,
        connection_pool=connection_pool,
    )


async def load_session_summary(
    *,
    workspace_id: str,
    kb_id: str,
    session_id: Optional[str],
    user_id: Optional[str] = None,
    connection_pool: Optional[pg_pool.ThreadedConnectionPool] = None,
) -> Optional[str]:
    """Async wrapper around load_session_summary_sync."""
    return await run_db(
        load_session_summary_sync,
        workspace_id=workspace_id,
        kb_id=kb_id,
        session_id=session_id,
        user_id=user_id,
        connection_pool=connection_pool,
    )


async def save_user_message(
    *,
    workspace_id: str,
    kb_id: str,
    session_id: Optional[str],
    content: str,
    user_id: Optional[str] = None,
    connection_pool: Optional[pg_pool.ThreadedConnectionPool] = None,
) -> bool:
    """Async wrapper around save_user_message_sync."""
    return await run_db(
        save_user_message_sync,
        workspace_id=workspace_id,
        kb_id=kb_id,
        session_id=session_id,
        content=content,
        user_id=user_id,
        connection_pool=connection_pool,
    )


async def save_assistant_message(
    *,
    workspace_id: str,
    kb_id: str,
    session_id: Optional[str],
    content: str,
    citations: Optional[List[Dict[str, Any]]] = None,
    rag_analytics: Optional[Dict[str, Any]] = None,
    user_id: Optional[str] = None,
    connection_pool: Optional[pg_pool.ThreadedConnectionPool] = None,
) -> bool:
    """Async wrapper around save_assistant_message_sync."""
    return await run_db(
        save_assistant_message_sync,
        workspace_id=workspace_id,
        kb_id=kb_id,
        session_id=session_id,
        content=content,
        citations=citations,
        rag_analytics=rag_analytics,
        user_id=user_id,
        connection_pool=connection_pool,
    )
