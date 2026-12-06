/**
 * Pure frontend helpers for Phase 14 Content Freshness, Pipeline Blueprints, and Alerts/Webhooks.
 * Kept free of Next.js/React imports so Node unit tests can import directly.
 */

export const BLUEPRINT_CATEGORY_LABELS: Record<string, string> = {
  general: "General",
  support: "Support",
  legal: "Legal",
  engineering: "Engineering",
  compliance: "Compliance",
  hr: "HR",
};

export const WEBHOOK_EVENT_LABELS: Record<string, string> = {
  "document.ready": "Document Ready",
  "document.failed": "Document Failed",
  "kb.reindexed": "KB Re-Indexed",
  "eval.completed": "Eval Completed",
  "eval.regressed": "Eval Regressed",
  "alert.triggered": "Alert Triggered",
  "webhook.test": "Webhook Test",
};

export const SUBSCRIBABLE_WEBHOOK_EVENTS: Array<{ value: string; label: string }> = [
  { value: "document.ready", label: "Document Ready" },
  { value: "document.failed", label: "Document Failed" },
  { value: "kb.reindexed", label: "KB Re-Indexed" },
  { value: "eval.completed", label: "Eval Completed" },
  { value: "eval.regressed", label: "Eval Regressed" },
  { value: "alert.triggered", label: "Alert Triggered" },
];

export const ALERT_RULE_TYPE_LABELS: Record<string, string> = {
  document_failed: "Document Ingestion Failure",
  document_expiring: "Document Expiring Soon",
  eval_regressed: "Evaluation Regression",
  kb_reindexed: "KB Re-Index Completed",
  rate_limit_spike: "API Rate Limit Spike",
};

export const ALERT_CHANNEL_LABELS: Record<string, string> = {
  webhook: "Outbound Webhook",
  slack: "Slack",
  teams: "Microsoft Teams",
  discord: "Discord",
  email: "Email",
};

export interface FreshnessBadgeMeta {
  label: string;
  tone: "ok" | "warn" | "danger" | "muted";
}

export function formatFreshnessBadge(status: string | null | undefined): FreshnessBadgeMeta {
  switch (String(status || "").toLowerCase()) {
    case "expiring_soon":
      return { label: "Expiring Soon", tone: "warn" };
    case "expired":
      return { label: "Expired", tone: "danger" };
    case "archived":
      return { label: "Archived", tone: "muted" };
    default:
      return { label: "Active", tone: "ok" };
  }
}

export function formatConfigDiffValue(value: unknown, maxLen = 120): string {
  if (value === null || value === undefined) return "unset";
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  let text: string;
  if (typeof value === "string") {
    text = value;
  } else if (Array.isArray(value)) {
    text = value.length === 0 ? "[]" : value.map((item) => String(item)).join(", ");
  } else {
    try {
      text = JSON.stringify(value);
    } catch {
      text = String(value);
    }
  }
  if (text.length > maxLen) {
    return `${text.slice(0, maxLen)}...`;
  }
  return text;
}

export function formatWebhookEventLabel(eventType: string): string {
  return WEBHOOK_EVENT_LABELS[eventType] || eventType;
}

export function formatAlertRuleSummary(
  ruleType: string,
  thresholdConfig: Record<string, unknown> | null | undefined
): string {
  const cfg = thresholdConfig && typeof thresholdConfig === "object" ? thresholdConfig : {};
  switch (ruleType) {
    case "eval_regressed": {
      const drop = Number(cfg.min_drop_pct ?? 5);
      const metric = String(cfg.metric || "faithfulness");
      return `Drop >= ${Number.isFinite(drop) ? drop : 5}% on ${metric}`;
    }
    case "document_expiring": {
      const days = Number(cfg.days_before ?? 14);
      return `Within ${Number.isFinite(days) ? days : 14} days of expiry`;
    }
    case "document_failed":
      return "On any document ingestion error";
    case "kb_reindexed":
      return "On Knowledge Base re-index completion";
    case "rate_limit_spike": {
      const threshold = Number(cfg.min_429_per_min ?? 10);
      return `>= ${Number.isFinite(threshold) ? threshold : 10} rate-limited requests/min`;
    }
    default:
      return "Custom workspace rule";
  }
}

export function parseCsvList(raw: string | null | undefined): string[] {
  const parts = String(raw || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return Array.from(new Set(parts));
}
