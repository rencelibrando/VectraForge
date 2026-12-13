/**
 * Pure frontend helpers for Phase 13 Team Pipeline Ops, Query Traces, and Presence.
 * Kept free of Next.js/React imports so Node unit tests can import directly.
 */

const VIEW_PREFIX_LABELS: Array<[string, string]> = [
  ["/dashboard", "Dashboard"],
  ["/knowledge-bases", "Knowledge Bases"],
  ["/playground", "Playground"],
  ["/chat", "Playground"],
  ["/jobs", "Pipelines & Jobs"],
  ["/traces", "Query Traces"],
  ["/evaluations", "Evaluations"],
  ["/documents", "Content & Freshness"],
  ["/templates", "Blueprints"],
  ["/alerts", "Alerts & Webhooks"],
  ["/models", "Models & APIs"],
  ["/api-keys", "API Keys"],
  ["/workspace", "Workspace"],
  ["/runtime", "Runtime & Backups"],
  ["/settings", "Settings"],
];

const CANONICAL_STAGE_ORDER = [
  "guardrail",
  "input_guardrail",
  "pii_redaction",
  "pii_redaction_input",
  "session_load",
  "query_rewrite",
  "embed",
  "query_embed",
  "semantic_cache",
  "semantic_cache_lookup",
  "vector_search",
  "fts_search",
  "hybrid_search",
  "similarity_filter_and_abstention",
  "rerank",
  "context_expand",
  "prompt_build",
  "context_budget_and_prompt",
  "queue_wait",
  "queue_wait_ms",
  "llm_ttft",
  "ttft_ms",
  "llm_stream",
  "pii_redaction_output",
  "nli_grounding",
  "semantic_cache_store",
];

const OVERLAPPING_SUB_METRICS = new Set([
  "queue_wait",
  "queue_wait_ms",
  "llm_ttft",
  "ttft_ms",
]);

const STAGE_LABELS: Record<string, string> = {
  guardrail: "Guardrails",
  input_guardrail: "Input Guardrails",
  pii_redaction: "PII Redaction",
  pii_redaction_input: "Input PII Redaction",
  session_load: "Session Load",
  query_rewrite: "Query Rewrite",
  embed: "Query Embedding",
  query_embed: "Query Embedding",
  semantic_cache: "Semantic Cache",
  semantic_cache_lookup: "Semantic Cache Lookup",
  vector_search: "Vector Search",
  fts_search: "Full-Text Search",
  hybrid_search: "Hybrid Search",
  similarity_filter_and_abstention: "Similarity Filter & Abstention",
  rerank: "Reranking",
  context_expand: "Context Expansion",
  prompt_build: "Prompt Assembly",
  context_budget_and_prompt: "Context Budget & Prompt",
  queue_wait: "GPU Queue Wait",
  queue_wait_ms: "GPU Queue Wait",
  llm_ttft: "LLM First Token",
  ttft_ms: "LLM First Token",
  llm_stream: "LLM Generation",
  pii_redaction_output: "Output PII Redaction",
  nli_grounding: "NLI Grounding",
  semantic_cache_store: "Semantic Cache Store",
};

export interface JobBadgeSummaryInput {
  active_count: number;
  queued_count: number;
  running_count: number;
  failed_24h_count: number;
}

export interface SidebarJobBadge {
  label: string;
  tone: "active" | "error";
}

export interface StageWaterfallBar {
  stage: string;
  label: string;
  ms: number;
  widthPct: number;
}

export function resolveSidebarViewLabel(pathname: string | null | undefined): string {
  const path = String(pathname || "").trim();
  if (!path) return "Active";
  for (const [prefix, label] of VIEW_PREFIX_LABELS) {
    if (path === prefix || path.startsWith(`${prefix}/`)) {
      return label;
    }
  }
  return "Active";
}

export function formatJobSidebarBadge(
  summary: JobBadgeSummaryInput | null | undefined
): SidebarJobBadge | null {
  if (!summary) return null;
  const active = Number(summary.active_count || 0);
  if (active > 0) {
    return { label: `${active} active`, tone: "active" };
  }
  const failed = Number(summary.failed_24h_count || 0);
  if (failed > 0) {
    return { label: `${failed} failed`, tone: "error" };
  }
  return null;
}

export function computeStageWaterfallBars(
  stageTimingsMs: Record<string, number> | null | undefined,
  totalLatencyMs?: number | null
): StageWaterfallBar[] {
  if (!stageTimingsMs || typeof stageTimingsMs !== "object") {
    return [];
  }
  const entries = Object.entries(stageTimingsMs)
    .map(([stage, raw]) => ({ stage, ms: Math.max(0, Number(raw) || 0) }))
    .filter((entry) => Number.isFinite(entry.ms));

  if (entries.length === 0) return [];

  const orderIndex = new Map<string, number>();
  CANONICAL_STAGE_ORDER.forEach((key, idx) => orderIndex.set(key, idx));

  entries.sort((a, b) => {
    const idxA = orderIndex.get(a.stage);
    const idxB = orderIndex.get(b.stage);
    if (idxA !== undefined && idxB !== undefined) return idxA - idxB;
    if (idxA !== undefined) return -1;
    if (idxB !== undefined) return 1;
    return a.stage.localeCompare(b.stage);
  });

  const sumMs = entries.reduce(
    (acc, item) => (OVERLAPPING_SUB_METRICS.has(item.stage) ? acc : acc + item.ms),
    0
  );
  const maxMs = entries.reduce((acc, item) => Math.max(acc, item.ms), 0);
  const denom = Math.max(Number(totalLatencyMs || 0), sumMs, maxMs);

  return entries.map(({ stage, ms }) => {
    const pct = denom > 0 ? Math.min(100, Math.round((ms / denom) * 1000) / 10) : 0;
    const label =
      STAGE_LABELS[stage] ||
      stage
        .replace(/_/g, " ")
        .replace(/\b\w/g, (c) => c.toUpperCase());
    return {
      stage,
      label,
      ms,
      widthPct: pct,
    };
  });
}

export function buildPlaygroundReplayHref({
  kbId,
  eventType,
  queryPreview,
}: {
  kbId: string | null | undefined;
  eventType: string | null | undefined;
  queryPreview: string | null | undefined;
}): string | null {
  const cleanKb = String(kbId || "").trim();
  const cleanQuery = String(queryPreview || "").trim();
  if (!cleanKb || !cleanQuery) return null;
  const mode = eventType === "retrieve" ? "retrieve" : "chat";
  return `/playground?kb=${encodeURIComponent(cleanKb)}&mode=${mode}&prompt=${encodeURIComponent(cleanQuery)}`;
}

export function formatDurationMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(Number(ms))) {
    return "--";
  }
  const value = Math.max(0, Number(ms));
  if (value < 1000) {
    return `${Math.round(value)}ms`;
  }
  return `${(value / 1000).toFixed(2)}s`;
}

export function getMemberInitials(fullName: string | null | undefined): string {
  const cleaned = String(fullName || "").trim();
  if (!cleaned) return "TM";
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || ""}${parts[parts.length - 1][0] || ""}`.toUpperCase();
}

export interface JobRetryabilityInput {
  status: string;
  job_type: string;
  document_id: string | null;
  document_status: string | null;
  kb_status?: string | null;
  retryable?: boolean;
}

/**
 * Determine whether a failed or cancelled pipeline job can currently be retried.
 */
export function isJobRetryable(job: JobRetryabilityInput): boolean {
  if (job.status !== "failed" && job.status !== "cancelled") {
    return false;
  }
  if (job.job_type === "run_eval") {
    return false;
  }
  if (typeof job.retryable === "boolean") {
    return job.retryable;
  }
  if (job.job_type === "ingest_document") {
    return Boolean(job.document_id) && job.document_status === "error";
  }
  if (job.job_type === "reindex_kb") {
    return !job.kb_status || job.kb_status === "ready";
  }
  return false;
}

export interface KbDisplayStatusInput {
  status?: string | null;
  reindex_progress?: number | null;
  processing_document_count?: number | null;
}

export interface KbDisplayStatus {
  state: "reindexing" | "ingesting" | "ready";
  progress: number;
  processingCount: number;
}

/**
 * Resolve the user-facing Knowledge Base status badge state, distinguishing active document ingestion from ready.
 */
export function resolveKbDisplayStatus(
  kb: KbDisplayStatusInput | null | undefined,
  inProgressDocCount = 0
): KbDisplayStatus {
  const processingCount = Math.max(
    Number(kb?.processing_document_count || 0),
    Number(inProgressDocCount || 0)
  );
  const progress = Number(kb?.reindex_progress || 0);
  if (kb?.status === "reindexing") {
    return { state: "reindexing", progress, processingCount };
  }
  if (processingCount > 0) {
    return { state: "ingesting", progress, processingCount };
  }
  return { state: "ready", progress, processingCount: 0 };
}
