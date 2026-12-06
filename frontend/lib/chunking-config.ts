import type {
  ChunkRole,
  ChunkingStrategy,
  KbChunkingConfig,
} from "../types/rag-contracts";

export const DEFAULT_CHUNKING_CONFIG: KbChunkingConfig = {
  parent_chunk_size: 1000,
  parent_chunk_overlap: 100,
  child_chunk_size: 200,
  child_chunk_overlap: 32,
  window_sentences_core: 2,
  window_radius: 3,
  semantic_breakpoint_percentile: 90,
  semantic_min_chunk_tokens: 64,
  proposition_llm_connection_id: null,
  proposition_batch_tokens: 800,
  contextual_enrichment: {
    enabled: false,
    llm_connection_id: null,
    max_chunks_to_enrich: 500,
  },
};

export interface ChunkingStrategyDescriptor {
  value: ChunkingStrategy;
  label: string;
  desc: string;
  usesLlm: boolean;
}

export const CHUNKING_STRATEGY_OPTIONS: ChunkingStrategyDescriptor[] = [
  {
    value: "recursive",
    label: "Recursive (Default)",
    desc: "Hierarchical headings, paragraphs, lines, and sentences.",
    usesLlm: false,
  },
  {
    value: "hierarchical_context",
    label: "Hierarchical Context (Breadcrumb)",
    desc: "Tracks H1 > H2 > H3 stack across pages and embeds document/section breadcrumbs.",
    usesLlm: false,
  },
  {
    value: "parent_child",
    label: "Parent-Child Hierarchy",
    desc: "Indexes small child chunks linked to rich parent blocks (zero extra HNSW memory).",
    usesLlm: false,
  },
  {
    value: "structure_aware",
    label: "Structure-Aware (Tables & Code)",
    desc: "Keeps fenced code blocks intact and repeats Markdown table headers across row splits.",
    usesLlm: false,
  },
  {
    value: "sentence_window",
    label: "Sentence Window",
    desc: "Embeds crisp 1-5 sentence cores and stores surrounding sentences for LLM expansion.",
    usesLlm: false,
  },
  {
    value: "semantic",
    label: "Semantic Boundary",
    desc: "Places splits where adjacent sentence embedding similarity drops below threshold.",
    usesLlm: false,
  },
  {
    value: "heading",
    label: "Heading-Aware",
    desc: "Attaches the nearest Markdown section heading to every chunk.",
    usesLlm: false,
  },
  {
    value: "sentence",
    label: "Sentence",
    desc: "Packs complete sentences with sentence-level overlap; ideal for FAQs.",
    usesLlm: false,
  },
  {
    value: "fixed_words",
    label: "Fixed Window",
    desc: "Deterministic fixed token/word window for baseline benchmarking.",
    usesLlm: false,
  },
  {
    value: "proposition",
    label: "Proposition Extraction (LLM)",
    desc: "Decomposes dense policy text into atomic, pronoun-resolved factual statements.",
    usesLlm: true,
  },
];

function finiteIntOr(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

/**
 * Merge partial or empty KB chunking_config payloads onto safe Phase 9 defaults.
 */
export function normalizeChunkingConfig(
  raw?: Partial<KbChunkingConfig> | null
): KbChunkingConfig {
  const src = raw && typeof raw === "object" ? raw : {};
  const rawEnrich =
    src.contextual_enrichment && typeof src.contextual_enrichment === "object"
      ? src.contextual_enrichment
      : undefined;

  const parentSize = finiteIntOr(
    src.parent_chunk_size,
    DEFAULT_CHUNKING_CONFIG.parent_chunk_size,
    300,
    4000
  );
  const parentOverlap = Math.min(
    parentSize - 1,
    finiteIntOr(
      src.parent_chunk_overlap,
      DEFAULT_CHUNKING_CONFIG.parent_chunk_overlap,
      0,
      1000
    )
  );
  const childSize = Math.min(
    parentSize - 1,
    finiteIntOr(
      src.child_chunk_size,
      DEFAULT_CHUNKING_CONFIG.child_chunk_size,
      64,
      512
    )
  );
  const childOverlap = Math.min(
    childSize - 1,
    finiteIntOr(
      src.child_chunk_overlap,
      DEFAULT_CHUNKING_CONFIG.child_chunk_overlap,
      0,
      256
    )
  );

  return {
    parent_chunk_size: parentSize,
    parent_chunk_overlap: parentOverlap,
    child_chunk_size: childSize,
    child_chunk_overlap: childOverlap,
    window_sentences_core: finiteIntOr(
      src.window_sentences_core,
      DEFAULT_CHUNKING_CONFIG.window_sentences_core,
      1,
      5
    ),
    window_radius: finiteIntOr(
      src.window_radius,
      DEFAULT_CHUNKING_CONFIG.window_radius,
      1,
      8
    ),
    semantic_breakpoint_percentile: finiteIntOr(
      src.semantic_breakpoint_percentile,
      DEFAULT_CHUNKING_CONFIG.semantic_breakpoint_percentile,
      70,
      98
    ),
    semantic_min_chunk_tokens: finiteIntOr(
      src.semantic_min_chunk_tokens,
      DEFAULT_CHUNKING_CONFIG.semantic_min_chunk_tokens,
      16,
      512
    ),
    proposition_llm_connection_id:
      typeof src.proposition_llm_connection_id === "string" &&
      src.proposition_llm_connection_id.trim()
        ? src.proposition_llm_connection_id.trim()
        : null,
    proposition_batch_tokens: finiteIntOr(
      src.proposition_batch_tokens,
      DEFAULT_CHUNKING_CONFIG.proposition_batch_tokens,
      200,
      2000
    ),
    contextual_enrichment: {
      enabled:
        typeof rawEnrich?.enabled === "boolean"
          ? rawEnrich.enabled
          : DEFAULT_CHUNKING_CONFIG.contextual_enrichment.enabled,
      llm_connection_id:
        typeof rawEnrich?.llm_connection_id === "string" &&
        rawEnrich.llm_connection_id.trim()
          ? rawEnrich.llm_connection_id.trim()
          : null,
      max_chunks_to_enrich: finiteIntOr(
        rawEnrich?.max_chunks_to_enrich,
        DEFAULT_CHUNKING_CONFIG.contextual_enrichment.max_chunks_to_enrich,
        1,
        2000
      ),
    },
  };
}

export function formatChunkRoleLabel(role?: ChunkRole | string | null): string {
  if (role === "parent") return "Parent";
  if (role === "child") return "Child";
  return "Standard";
}
