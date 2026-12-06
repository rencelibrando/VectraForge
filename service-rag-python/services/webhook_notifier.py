"""Best-effort internal event emitter from Python worker to Node webhook/alert dispatcher."""

from __future__ import annotations

import logging
import os
from typing import Any, Dict, List, Optional

import httpx

logger = logging.getLogger(__name__)

_REGRESSION_METRICS = (
    "recall_at_k",
    "mrr",
    "ndcg",
    "faithfulness",
    "answer_relevancy",
    "answer_correctness",
)

_webhook_client: Optional[httpx.AsyncClient] = None


def _get_webhook_client() -> httpx.AsyncClient:
    global _webhook_client
    if _webhook_client is None or _webhook_client.is_closed:
        _webhook_client = httpx.AsyncClient(follow_redirects=False)
    return _webhook_client


def _resolve_gateway_config() -> tuple[str, str]:
    gateway_url = (os.getenv("NODE_GATEWAY_URL") or "").strip()
    secret = (os.getenv("INTERNAL_SERVICE_SECRET") or "").strip()
    if not secret:
        try:
            from core.config import settings

            secret = str(getattr(settings, "INTERNAL_SERVICE_SECRET", "") or "").strip()
        except Exception:
            secret = ""
    if not gateway_url:
        gateway_url = "http://127.0.0.1:4000"
    return gateway_url.rstrip("/"), secret


def detect_eval_regression(
    baseline_metrics: Optional[Dict[str, Any]],
    current_metrics: Optional[Dict[str, Any]],
    *,
    threshold: float = 0.05,
) -> List[Dict[str, Any]]:
    """Return a list of metrics that regressed below baseline by at least threshold."""
    if not isinstance(baseline_metrics, dict) or not isinstance(current_metrics, dict):
        return []
    drops: List[Dict[str, Any]] = []
    min_drop = max(0.0, float(threshold))
    for metric in _REGRESSION_METRICS:
        base_raw = baseline_metrics.get(metric)
        curr_raw = current_metrics.get(metric)
        if base_raw is None or curr_raw is None:
            continue
        try:
            base_val = float(base_raw)
            curr_val = float(curr_raw)
        except (TypeError, ValueError):
            continue
        delta = round(curr_val - base_val, 4)
        if delta < 0 and delta <= -min_drop:
            drops.append(
                {
                    "metric": metric,
                    "baseline": round(base_val, 4),
                    "current": round(curr_val, 4),
                    "delta": delta,
                }
            )
    return drops


async def emit_workspace_webhook_event(
    *,
    workspace_id: str,
    event_type: str,
    title: Optional[str] = None,
    summary: Optional[str] = None,
    data: Optional[Dict[str, Any]] = None,
    timeout_seconds: float = 3.0,
) -> bool:
    """Emit a workspace lifecycle event to Node /api/webhooks/internal/dispatch without raising."""
    gateway_url, secret = _resolve_gateway_config()
    if not gateway_url or not secret or not workspace_id or not event_type:
        return False

    endpoint = f"{gateway_url}/api/webhooks/internal/dispatch"
    payload = {
        "workspace_id": workspace_id,
        "event_type": event_type,
        "title": title or event_type,
        "summary": summary or "",
        "data": data or {},
    }
    try:
        client = _get_webhook_client()
        resp = await client.post(
            endpoint,
            json=payload,
            headers={"X-Internal-Service-Key": secret},
            timeout=timeout_seconds,
        )
        return resp.status_code < 400
    except Exception as exc:
        logger.debug("Best-effort webhook event emit (%s) skipped: %s", event_type, exc)
        return False
