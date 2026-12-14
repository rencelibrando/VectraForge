import type {
  CompanionGraphConfig,
  ExactMatchConfig,
  ExactMatchPreset,
  LexicalQueryMode,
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

export const DEFAULT_EXACT_MATCH_CONFIG: ExactMatchConfig = {
  enabled: false,
  weight: 2.5,
  presets: ["legal_citations", "codes_and_ids"],
  metadata_keys: [
    "identifier",
    "article_id",
    "article_number",
    "gr_number",
    "case_uid",
    "code",
  ],
  custom_patterns: [],
  max_terms: 12,
};

export const DEFAULT_COMPANION_GRAPH_CONFIG: CompanionGraphConfig = {
  enabled: false,
  id_metadata_keys: ["identifier", "article_id", "code"],
  link_metadata_key: "related_ids",
  edges: {},
  seed_top_n: 4,
  max_companions: 4,
};

export const LEXICAL_QUERY_MODE_OPTIONS: Array<{ value: LexicalQueryMode; label: string }> = [
  { value: "websearch", label: "Websearch (Strict AND)" },
  { value: "auto", label: "Auto Fallback (Strict -> Relaxed OR)" },
  { value: "relaxed_or", label: "Relaxed OR (Stopwords Stripped)" },
];

export const EXACT_MATCH_PRESET_OPTIONS: Array<{ value: ExactMatchPreset; label: string }> = [
  { value: "legal_citations", label: "Legal Citations (Art., Sec., R.A., G.R.)" },
  { value: "codes_and_ids", label: "Codes & IDs (ISO-27001, RFC, ERR)" },
];

export function normalizeLexicalQueryMode(raw?: unknown): LexicalQueryMode {
  const mode = String(raw || "").trim().toLowerCase();
  if (mode === "relaxed_or" || mode === "auto") return mode;
  return "websearch";
}

export function normalizeExactMatchConfig(raw?: Partial<ExactMatchConfig> | null): ExactMatchConfig {
  const weight = Number(raw?.weight ?? DEFAULT_EXACT_MATCH_CONFIG.weight);
  const maxTerms = Number(raw?.max_terms ?? DEFAULT_EXACT_MATCH_CONFIG.max_terms);
  const presets = Array.isArray(raw?.presets)
    ? raw.presets.filter(
        (p): p is ExactMatchPreset => p === "legal_citations" || p === "codes_and_ids"
      )
    : [...DEFAULT_EXACT_MATCH_CONFIG.presets];
  const metadataKeys = Array.isArray(raw?.metadata_keys)
    ? raw.metadata_keys.map((k) => String(k || "").trim()).filter(Boolean)
    : [...DEFAULT_EXACT_MATCH_CONFIG.metadata_keys];
  const customPatterns = Array.isArray(raw?.custom_patterns)
    ? raw.custom_patterns
        .filter((r) => r && typeof r.label === "string" && typeof r.pattern === "string")
        .map((r) => ({ label: r.label.trim(), pattern: r.pattern }))
        .slice(0, 10)
    : [];

  return {
    enabled: Boolean(raw?.enabled ?? false),
    weight: Number.isFinite(weight) ? Math.max(0, Math.min(5, Number(weight.toFixed(2)))) : 2.5,
    presets: [...new Set(presets)],
    metadata_keys: [...new Set(metadataKeys)].slice(0, 16),
    custom_patterns: customPatterns,
    max_terms: Number.isFinite(maxTerms) ? Math.max(1, Math.min(30, Math.round(maxTerms))) : 12,
  };
}

export function normalizeCompanionGraphConfig(
  raw?: Partial<CompanionGraphConfig> | null
): CompanionGraphConfig {
  const seedTopN = Number(raw?.seed_top_n ?? DEFAULT_COMPANION_GRAPH_CONFIG.seed_top_n);
  const maxCompanions = Number(
    raw?.max_companions ?? DEFAULT_COMPANION_GRAPH_CONFIG.max_companions
  );
  const idKeys = Array.isArray(raw?.id_metadata_keys)
    ? raw.id_metadata_keys.map((k) => String(k || "").trim()).filter(Boolean)
    : [...DEFAULT_COMPANION_GRAPH_CONFIG.id_metadata_keys];
  const linkKey =
    typeof raw?.link_metadata_key === "string" && raw.link_metadata_key.trim()
      ? raw.link_metadata_key.trim()
      : DEFAULT_COMPANION_GRAPH_CONFIG.link_metadata_key;
  const edges: Record<string, string[]> = {};
  if (raw?.edges && typeof raw.edges === "object" && !Array.isArray(raw.edges)) {
    for (const [src, targets] of Object.entries(raw.edges)) {
      const cleanSrc = src.trim();
      if (!cleanSrc || !Array.isArray(targets)) continue;
      const cleanTargets = [
        ...new Set(targets.map((t) => String(t || "").trim()).filter((t) => t && t !== cleanSrc)),
      ].slice(0, 20);
      if (cleanTargets.length > 0) {
        edges[cleanSrc] = cleanTargets;
      }
    }
  }

  return {
    enabled: Boolean(raw?.enabled ?? false),
    id_metadata_keys: idKeys.length > 0 ? [...new Set(idKeys)].slice(0, 8) : ["identifier"],
    link_metadata_key: linkKey,
    edges,
    seed_top_n: Number.isFinite(seedTopN) ? Math.max(1, Math.min(8, Math.round(seedTopN))) : 4,
    max_companions: Number.isFinite(maxCompanions)
      ? Math.max(1, Math.min(12, Math.round(maxCompanions)))
      : 4,
  };
}

export function parseCompanionEdgesForSave(jsonText: string): Record<string, string[]> {
  const trimmed = jsonText.trim();
  if (!trimmed) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error("Companion Graph Edges JSON syntax is invalid.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error('Companion Graph Edges JSON must be an object (e.g. { "RA386-ART1191": ["RA386-ART1170"] }).');
  }
  const out: Record<string, string[]> = {};
  for (const [rawSrc, rawTargets] of Object.entries(parsed as Record<string, unknown>)) {
    const src = rawSrc.trim();
    if (!src) continue;
    if (!Array.isArray(rawTargets)) {
      throw new Error(`Companion targets for '${src}' must be a string array.`);
    }
    const cleanTargets = [
      ...new Set(rawTargets.map((t) => String(t || "").trim()).filter((t) => t && t !== src)),
    ];
    if (cleanTargets.length > 0) {
      out[src] = cleanTargets;
    }
  }
  return out;
}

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
