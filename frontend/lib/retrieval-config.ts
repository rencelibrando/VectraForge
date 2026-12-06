import type {
  MetadataFilterExpr,
  MetadataFilterOperator,
  QueryRewriteConfig,
  SemanticCacheConfig,
} from "@/types/rag-contracts";

export interface MetadataFilterRowDraft {
  key: string;
  op: MetadataFilterOperator;
  value: string;
}

export const FILTER_OPERATOR_OPTIONS: Array<{ value: MetadataFilterOperator; label: string }> = [
  { value: "$eq", label: "equals (=)" },
  { value: "$ne", label: "not equals (!=)" },
  { value: "$in", label: "in list (csv)" },
  { value: "$nin", label: "not in (csv)" },
  { value: "$gte", label: ">= (num / date)" },
  { value: "$lte", label: "<= (num / date)" },
  { value: "$contains", label: "contains" },
];

export const DEFAULT_QUERY_REWRITE_CONFIG: QueryRewriteConfig = {
  enabled: false,
  multi_query_count: 1,
  llm_connection_id: null,
};

export const DEFAULT_SEMANTIC_CACHE_CONFIG: SemanticCacheConfig = {
  enabled: false,
  similarity_threshold: 0.96,
  ttl_seconds: 3600,
  cache_multi_turn: false,
};

export function normalizeQueryRewriteConfig(raw?: Partial<QueryRewriteConfig> | null): QueryRewriteConfig {
  const count = Number(raw?.multi_query_count ?? 1);
  return {
    enabled: Boolean(raw?.enabled ?? false),
    multi_query_count: Number.isFinite(count) ? Math.max(1, Math.min(3, Math.round(count))) : 1,
    llm_connection_id:
      typeof raw?.llm_connection_id === "string" && raw.llm_connection_id.trim()
        ? raw.llm_connection_id.trim()
        : null,
  };
}

export function normalizeSemanticCacheConfig(
  raw?: Partial<SemanticCacheConfig> | null
): SemanticCacheConfig {
  const threshold = Number(raw?.similarity_threshold ?? 0.96);
  const ttl = Number(raw?.ttl_seconds ?? 3600);
  return {
    enabled: Boolean(raw?.enabled ?? false),
    similarity_threshold: Number.isFinite(threshold)
      ? Math.max(0.9, Math.min(0.999, Number(threshold.toFixed(3))))
      : 0.96,
    ttl_seconds: Number.isFinite(ttl) ? Math.max(60, Math.min(604800, Math.round(ttl))) : 3600,
    cache_multi_turn: Boolean(raw?.cache_multi_turn ?? false),
  };
}

export function normalizeNeighborWindow(val: unknown): 0 | 1 | 2 {
  const num = Number(val ?? 0);
  if (num === 1 || num === 2) return num;
  return 0;
}

function parseFilterScalar(raw: string): string | number | boolean {
  const trimmed = raw.trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (/^[+-]?\d+(\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isFinite(num)) return num;
  }
  return trimmed;
}

export function parseMetadataFilterToUiState(
  raw: MetadataFilterExpr | null | undefined
): {
  mode: "builder" | "json";
  rows: MetadataFilterRowDraft[];
  jsonText: string;
} {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).length === 0) {
    return { mode: "builder", rows: [], jsonText: "" };
  }

  const rows: MetadataFilterRowDraft[] = [];
  for (const [key, val] of Object.entries(raw)) {
    if (key.startsWith("$")) {
      return { mode: "json", rows: [], jsonText: JSON.stringify(raw, null, 2) };
    }
    if (val !== null && typeof val === "object" && !Array.isArray(val)) {
      const opEntries = Object.entries(val as Record<string, unknown>);
      if (opEntries.length === 0) {
        return { mode: "json", rows: [], jsonText: JSON.stringify(raw, null, 2) };
      }
      for (const [op, opVal] of opEntries) {
        if (!FILTER_OPERATOR_OPTIONS.some((opt) => opt.value === op)) {
          return { mode: "json", rows: [], jsonText: JSON.stringify(raw, null, 2) };
        }
        const formatted = Array.isArray(opVal) ? opVal.join(", ") : String(opVal ?? "");
        rows.push({ key, op: op as MetadataFilterOperator, value: formatted });
      }
    } else {
      rows.push({ key, op: "$eq", value: String(val ?? "") });
    }
  }
  return { mode: "builder", rows, jsonText: JSON.stringify(raw, null, 2) };
}

export function buildMetadataFilterFromRows(
  rows: MetadataFilterRowDraft[]
): MetadataFilterExpr | null {
  const out: Record<string, unknown> = {};
  for (const row of rows) {
    const key = row.key.trim();
    const valStr = row.value.trim();
    if (!key || !valStr) continue;
    const op = row.op || "$eq";
    const parsedVal =
      op === "$in" || op === "$nin"
        ? valStr
            .split(",")
            .map((part) => part.trim())
            .filter(Boolean)
            .map(parseFilterScalar)
        : parseFilterScalar(valStr);

    if (op === "$eq") {
      if (key in out && typeof out[key] === "object" && out[key] !== null) {
        (out[key] as Record<string, unknown>).$eq = parsedVal;
      } else {
        out[key] = parsedVal;
      }
    } else {
      const existing =
        key in out && typeof out[key] === "object" && out[key] !== null
          ? (out[key] as Record<string, unknown>)
          : {};
      existing[op] = parsedVal;
      out[key] = existing;
    }
  }
  return Object.keys(out).length > 0 ? out : null;
}

export function resolveMetadataFilterForSave(
  mode: "builder" | "json",
  rows: MetadataFilterRowDraft[],
  jsonText: string
): MetadataFilterExpr | null {
  if (mode === "json") {
    const trimmed = jsonText.trim();
    if (!trimmed) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error("Metadata Filter JSON syntax is invalid.");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Metadata Filter JSON must be an object (e.g. { \"$and\": [...] }).");
    }
    return Object.keys(parsed).length > 0 ? (parsed as MetadataFilterExpr) : null;
  }
  return buildMetadataFilterFromRows(rows);
}
