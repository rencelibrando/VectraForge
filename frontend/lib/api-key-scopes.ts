import type { ApiKeyRecord, ApiKeyScope } from "@/types/rag-contracts";

export interface ApiKeyScopeDefinition {
  id: ApiKeyScope;
  label: string;
  category: "rag" | "documents" | "knowledge_bases" | "telemetry_ops";
  description: string;
  endpoints: string[];
}

export const API_KEY_SCOPE_DEFINITIONS: ReadonlyArray<ApiKeyScopeDefinition> = [
  {
    id: "retrieve",
    label: "retrieve",
    category: "rag",
    description:
      "Run single-KB or federated multi-KB hybrid vector + keyword retrieval with metadata and ACL filters.",
    endpoints: ["POST /v1/kbs/:kbId/retrieve", "POST /v1/retrieve"],
  },
  {
    id: "chat",
    label: "chat",
    category: "rag",
    description:
      "Stream or request grounded RAG answers with citations, conversation memory, and telemetry.",
    endpoints: ["POST /v1/kbs/:kbId/chat", "POST /v1/chat"],
  },
  {
    id: "documents:read",
    label: "documents:read",
    category: "documents",
    description:
      "List documents, poll ingestion progress/warnings, and inspect indexed chunks.",
    endpoints: [
      "GET /v1/kbs/:kbId/documents",
      "GET /v1/kbs/:kbId/documents/:documentId",
      "GET /v1/kbs/:kbId/documents/:documentId/chunks",
    ],
  },
  {
    id: "documents:write",
    label: "documents:write",
    category: "documents",
    description:
      "Upload documents, patch metadata/lifecycle tags, run bulk actions, and delete documents.",
    endpoints: [
      "POST /v1/kbs/:kbId/documents",
      "PATCH /v1/kbs/:kbId/documents/:documentId/metadata",
      "POST /v1/kbs/:kbId/documents/bulk",
      "DELETE /v1/kbs/:kbId/documents/:documentId",
    ],
  },
  {
    id: "kbs:read",
    label: "kbs:read",
    category: "knowledge_bases",
    description:
      "List authorized Knowledge Bases and inspect retrieval, prompt, guardrail, and chunking settings.",
    endpoints: ["GET /v1/kbs", "GET /v1/kbs/:kbId"],
  },
  {
    id: "kbs:write",
    label: "kbs:write",
    category: "knowledge_bases",
    description:
      "Create, update, trigger zero-downtime re-indexing, and delete Knowledge Bases.",
    endpoints: [
      "POST /v1/kbs",
      "PATCH /v1/kbs/:kbId",
      "POST /v1/kbs/:kbId/reindex",
      "DELETE /v1/kbs/:kbId",
    ],
  },
  {
    id: "analytics:read",
    label: "analytics:read",
    category: "telemetry_ops",
    description:
      "Read workspace and KB metrics, p50/p95 latencies, stage breakdowns, token consumption, and ingestion health.",
    endpoints: ["GET /v1/analytics/overview", "GET /v1/metrics"],
  },
  {
    id: "ops:read",
    label: "ops:read",
    category: "telemetry_ops",
    description:
      "Inspect pipeline ingestion/reindex jobs, semantic cache status, query traces, webhooks, and alert rules.",
    endpoints: [
      "GET /v1/jobs",
      "GET /v1/jobs/summary",
      "GET /v1/cache/summary",
      "GET /v1/traces",
      "GET /v1/webhooks",
      "GET /v1/alerts",
    ],
  },
  {
    id: "ops:write",
    label: "ops:write",
    category: "telemetry_ops",
    description:
      "Cancel or retry pipeline jobs, flush semantic cache, and manage outbound webhooks and alert rules.",
    endpoints: [
      "POST /v1/jobs/:jobId/cancel",
      "POST /v1/jobs/:jobId/retry",
      "POST /v1/cache/flush",
      "POST/PATCH/DELETE /v1/webhooks*",
      "POST/PATCH/DELETE /v1/alerts*",
    ],
  },
];

export const DEFAULT_CREATE_KEY_SCOPES: ReadonlyArray<ApiKeyScope> = [
  "retrieve",
  "chat",
  "documents:read",
  "documents:write",
];

export type ApiKeyDerivedStatus = "active" | "revoked" | "expired";

export function getApiKeyStatus(key: ApiKeyRecord, nowMs = Date.now()): ApiKeyDerivedStatus {
  if (key.revoked_at) return "revoked";
  if (key.expires_at && Date.parse(key.expires_at) <= nowMs) return "expired";
  return "active";
}

export function formatApiKeyDate(iso: string | null): string {
  if (!iso) return "Never";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return "Unknown";
  return dt.toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export function formatApiKeyRelativeTime(iso: string | null, nowMs = Date.now()): string {
  if (!iso) return "Never";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "Unknown";
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return `${Math.floor(diffHr / 24)}d ago`;
}

export function formatApiKeySnippetPlaceholder(keyPrefix?: string | null): string {
  const cleaned = String(keyPrefix || "").trim();
  if (!cleaned) {
    return "rag_sk_live_YOUR_API_KEY";
  }
  return `${cleaned}YOUR_SECRET_HEX`;
}
