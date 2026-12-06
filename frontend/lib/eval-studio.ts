import type { CitationItem, EvalRun } from "@/types/rag-contracts";

export interface EvalCaseDraft {
  question: string;
  expected_answer: string;
  expected_document_ids: string[];
  expected_pages: number[];
  expect_abstention: boolean;
  tags: string[];
}

export interface EvalConfigDiffRow {
  field: string;
  valueA: string;
  valueB: string;
}

/** Format a 0..1 metric score as a clean percentage string (or `--` when null). */
export function formatMetricPercent(score: number | null | undefined): string {
  if (score === null || score === undefined || !Number.isFinite(Number(score))) {
    return "--";
  }
  return `${(Number(score) * 100).toFixed(1)}%`;
}

/** Format a metric delta (`runB - runA`) with explicit sign. */
export function formatMetricDelta(
  delta: number | null | undefined,
  kind: "percent" | "ms" | "tokens"
): string {
  if (delta === null || delta === undefined || !Number.isFinite(Number(delta))) {
    return "--";
  }
  const num = Number(delta);
  const sign = num > 0 ? "+" : "";
  if (kind === "percent") {
    return `${sign}${(num * 100).toFixed(1)}%`;
  }
  if (kind === "ms") {
    return `${sign}${Math.round(num)}ms`;
  }
  return `${sign}${Math.round(num)} tok`;
}

/** Parse comma-separated positive page integers, preserving order and uniqueness. */
export function parseCommaSeparatedInts(raw: string): number[] {
  const seen = new Set<number>();
  const out: number[] = [];
  for (const part of String(raw || "").split(/[,\s;]+/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const parsed = Number(trimmed);
    if (!Number.isInteger(parsed) || parsed < 1) continue;
    if (!seen.has(parsed)) {
      seen.add(parsed);
      out.push(parsed);
    }
  }
  return out;
}

/** Parse comma-separated tags, trimming whitespace and deduplicating. */
export function parseCommaSeparatedTags(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of String(raw || "").split(",")) {
    const trimmed = part.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/** Build a golden evaluation case draft from a Playground assistant turn. */
export function buildEvalCaseDraftFromAssistantTurn(input: {
  question: string;
  answer: string;
  abstained?: boolean;
  citations?: CitationItem[];
}): EvalCaseDraft {
  const docSet = new Set<string>();
  const pageSet = new Set<number>();
  for (const citation of input.citations || []) {
    if (citation.document_id) {
      docSet.add(String(citation.document_id));
    }
    if (
      citation.page_number !== null &&
      citation.page_number !== undefined &&
      Number.isInteger(Number(citation.page_number)) &&
      Number(citation.page_number) >= 1
    ) {
      pageSet.add(Number(citation.page_number));
    }
  }
  return {
    question: String(input.question || "").trim(),
    expected_answer: String(input.answer || "").trim(),
    expected_document_ids: Array.from(docSet),
    expected_pages: Array.from(pageSet).sort((a, b) => a - b),
    expect_abstention: Boolean(input.abstained),
    tags: ["playground"],
  };
}

function asRecord(val: unknown): Record<string, unknown> {
  return val && typeof val === "object" && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : {};
}

/** Extract differing configuration fields between Run A and Run B snapshots. */
export function diffEvalConfigSnapshots(
  runA: Pick<EvalRun, "llm_connection_name" | "config_snapshot"> & { mode?: string },
  runB: Pick<EvalRun, "llm_connection_name" | "config_snapshot"> & { mode?: string }
): EvalConfigDiffRow[] {
  const snapA = asRecord(runA.config_snapshot);
  const snapB = asRecord(runB.config_snapshot);
  const retA = asRecord(snapA.effective_retrieval_config);
  const retB = asRecord(snapB.effective_retrieval_config);
  const genA = asRecord(snapA.effective_generation_config);
  const genB = asRecord(snapB.effective_generation_config);
  const qrA = asRecord(retA.query_rewrite);
  const qrB = asRecord(retB.query_rewrite);
  const ovA = asRecord(snapA.config_overrides);
  const ovB = asRecord(snapB.config_overrides);

  const candidates: Array<[string, string, string]> = [
    ["Mode", String(runA.mode || "--"), String(runB.mode || "--")],
    [
      "Generation LLM",
      String(runA.llm_connection_name || "Workspace Default"),
      String(runB.llm_connection_name || "Workspace Default"),
    ],
    ["Top K", String(retA.top_k ?? "--"), String(retB.top_k ?? "--")],
    ["Min Similarity", String(retA.min_similarity ?? "--"), String(retB.min_similarity ?? "--")],
    ["Reranker", String(retA.reranker ?? "none"), String(retB.reranker ?? "none")],
    ["Neighbor Window", String(retA.neighbor_window ?? 0), String(retB.neighbor_window ?? 0)],
    ["MMR Diversity", String(Boolean(retA.mmr_enabled)), String(Boolean(retB.mmr_enabled))],
    [
      "NLI Grounding",
      String(Boolean(retA.nli_grounding_enabled)),
      String(Boolean(retB.nli_grounding_enabled)),
    ],
    ["Query Rewrite", String(Boolean(qrA.enabled)), String(Boolean(qrB.enabled))],
    ["Temperature", String(genA.temperature ?? "--"), String(genB.temperature ?? "--")],
    [
      "System Prompt Override",
      ovA.system_prompt ? "Custom" : "KB Default",
      ovB.system_prompt ? "Custom" : "KB Default",
    ],
  ];

  return candidates
    .filter(([, a, b]) => a !== b)
    .map(([field, valueA, valueB]) => ({ field, valueA, valueB }));
}
