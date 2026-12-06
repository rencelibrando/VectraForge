"""Pipeline stages for session pre-loading and multi-turn / multi-query rewriting."""

from __future__ import annotations

import asyncio
import json
import logging
import re
from typing import Any, Dict, List, Optional

from schemas.contracts import ContextState, StatusStreamEvent
from services.memory import resolve_history
from services.pipeline.base import PipelineRuntime, PipelineStage

logger = logging.getLogger(__name__)

_REWRITE_TIMEOUT_SECONDS = 4.0
_MAX_EXPANDED_QUERIES = 3
_FENCE_RE = re.compile(r"^```(?:json)?\s*|\s*```$", re.IGNORECASE)


async def _emit_status(runtime: PipelineRuntime, stage: str, message: str) -> None:
    if runtime.emit is not None:
        await runtime.emit(StatusStreamEvent(stage=stage, message=message))


def _format_recent_history(history: List[Dict[str, str]], limit: int = 6) -> str:
    if not history:
        return ""
    lines: List[str] = []
    for turn in history[-limit:]:
        role = str(turn.get("role") or "user").upper()
        content = " ".join(str(turn.get("content") or "").split()).strip()
        if len(content) > 400:
            content = content[:397].rstrip() + "..."
        if content:
            lines.append(f"{role}: {content}")
    return "\n".join(lines)


def _parse_rewrite_output(raw_text: str, multi_count: int) -> List[str]:
    cleaned = _FENCE_RE.sub("", (raw_text or "").strip()).strip()
    if not cleaned:
        return []

    candidates: List[str] = []
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start != -1 and end > start:
        try:
            parsed = json.loads(cleaned[start : end + 1])
            if isinstance(parsed, dict):
                raw_queries = parsed.get("queries")
                if isinstance(raw_queries, list):
                    candidates.extend(str(q).strip() for q in raw_queries if str(q).strip())
                rw = str(parsed.get("rewritten_query") or "").strip()
                if rw and rw not in candidates:
                    candidates.insert(0, rw)
        except Exception:
            candidates = []

    if not candidates:
        for line in cleaned.splitlines():
            item = line.strip().lstrip("-*0123456789. ").strip(' "')
            if item and not item.startswith("{") and not item.endswith("}"):
                candidates.append(item)

    deduped: List[str] = []
    seen = set()
    for item in candidates:
        norm = " ".join(item.split()).strip()
        if not norm or norm.lower() in seen:
            continue
        seen.add(norm.lower())
        deduped.append(norm)
        if len(deduped) >= multi_count:
            break
    return deduped


def _build_rewrite_messages(
    *,
    query: str,
    history: List[Dict[str, str]],
    session_summary: Optional[str],
    multi_count: int,
) -> List[Dict[str, str]]:
    system_msg = (
        "You rewrite user questions into standalone search queries for a knowledge base. "
        "Resolve pronouns or implicit references using conversation context without answering "
        "the question or inventing facts. Return strictly valid JSON."
    )
    parts: List[str] = []
    if session_summary:
        parts.append(f"Conversation summary:\n{session_summary.strip()}")
    hist_block = _format_recent_history(history)
    if hist_block:
        parts.append(f"Recent turns:\n{hist_block}")
    parts.append(f"Latest user question: {query}")
    if multi_count > 1:
        parts.append(
            f'Output JSON: {{"rewritten_query": "<best standalone query>", '
            f'"queries": ["<standalone query 1>", ...]}} with up to {multi_count} diverse search queries.'
        )
    else:
        parts.append('Output JSON: {"rewritten_query": "<standalone query>"}')
    return [
        {"role": "system", "content": system_msg},
        {"role": "user", "content": "\n\n".join(parts)},
    ]


class SessionLoadStage(PipelineStage):
    """Pre-load scoped chat history and summary before query rewriting and caching."""

    name = "session_load"

    async def run(self, state: ContextState, runtime: PipelineRuntime) -> ContextState:
        if state.mode != "chat" or state.abstained or state.session_loaded:
            return state

        gen_cfg = state.generation_config or {}
        memory_enabled = bool(gen_cfg.get("memory_enabled", True))
        memory_max_turns = max(0, min(20, int(gen_cfg.get("memory_max_turns", 10))))

        db_history: List[Dict[str, str]] = []
        session_summary: Optional[str] = state.session_summary
        if memory_enabled and memory_max_turns > 0 and state.session_id:
            scoped_uid = runtime.user_id if runtime.user_id not in ("", "anon") else None
            if runtime.session_context_loader is not None:
                db_history, session_summary = await runtime.session_context_loader(
                    state.workspace_id,
                    state.kb_id,
                    state.session_id,
                    memory_max_turns,
                    scoped_uid,
                )
            else:
                if runtime.memory_loader is not None:
                    db_history = await runtime.memory_loader(
                        state.workspace_id,
                        state.kb_id,
                        state.session_id,
                        memory_max_turns,
                        scoped_uid,
                    )
                if runtime.summary_loader is not None:
                    session_summary = await runtime.summary_loader(
                        state.workspace_id,
                        state.kb_id,
                        state.session_id,
                        scoped_uid,
                    )

        effective_history = (
            resolve_history(runtime.client_history, db_history, max_turns=memory_max_turns)
            if memory_enabled and memory_max_turns > 0
            else []
        )
        return state.model_copy(
            update={
                "history": effective_history,
                "session_summary": session_summary,
                "session_loaded": True,
            }
        )


class QueryRewriteStage(PipelineStage):
    """Condense multi-turn follow-ups and optionally expand search into up to 3 sub-queries."""

    name = "query_rewrite"

    async def _invoke_llm(self, llm: Any, messages: List[Dict[str, str]]) -> str:
        pieces: List[str] = []
        async for chunk in llm.stream_chat(
            messages,
            temperature=0.0,
            max_tokens=160,
        ):
            if chunk.text:
                pieces.append(chunk.text)
        return "".join(pieces)

    async def run(self, state: ContextState, runtime: PipelineRuntime) -> ContextState:
        if state.abstained:
            return state

        qr_cfg = (state.retrieval_config or {}).get("query_rewrite") or {}
        if not isinstance(qr_cfg, dict) or not bool(qr_cfg.get("enabled", False)):
            return state

        multi_count = max(1, min(_MAX_EXPANDED_QUERIES, int(qr_cfg.get("multi_query_count", 1))))
        needs_condense = state.mode == "chat" and len(state.history) >= 2
        if not needs_condense and multi_count <= 1:
            return state

        llm = runtime.rewrite_llm or runtime.primary_llm
        if llm is None:
            return state

        await _emit_status(runtime, "rewriting", "Refining search query...")
        messages = _build_rewrite_messages(
            query=state.query,
            history=state.history,
            session_summary=state.session_summary,
            multi_count=multi_count,
        )

        try:
            raw = await asyncio.wait_for(
                self._invoke_llm(llm, messages),
                timeout=_REWRITE_TIMEOUT_SECONDS,
            )
            queries = _parse_rewrite_output(raw, multi_count)
        except asyncio.TimeoutError:
            logger.warning("Query rewrite timed out after %.1fs; falling back to original query", _REWRITE_TIMEOUT_SECONDS)
            return state
        except Exception as exc:
            logger.warning("Query rewrite failed (%s); falling back to original query", exc)
            return state

        if not queries:
            return state

        rewritten = queries[0]
        expanded = queries if multi_count > 1 and len(queries) > 1 else [rewritten]
        return state.model_copy(
            update={
                "rewritten_query": rewritten,
                "expanded_queries": expanded,
            }
        )
