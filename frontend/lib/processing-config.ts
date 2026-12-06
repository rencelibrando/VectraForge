import type {
  DocumentQualityMetrics,
  KBDocumentStatus,
  KbProcessingConfig,
  OcrMode,
  PiiEntityType,
  TabularMode,
} from "../types/rag-contracts";

export const DEFAULT_PROCESSING_CONFIG: KbProcessingConfig = {
  text_normalization: true,
  dehyphenate_pdf: true,
  strip_headers_footers: false,
  header_footer_min_page_ratio: 0.6,
  strip_toc_lines: false,
  ingest_pii_redaction: {
    enabled: false,
    entities: ["email", "phone", "credit_card", "ssn_id"],
    custom_patterns: [],
  },
  extract_tables: true,
  tabular_mode: "markdown_table",
  ocr_mode: "scanned_only",
  skip_blank_pages: true,
  enrich_metadata: true,
  min_chunk_tokens: 15,
  min_alnum_ratio: 0.25,
  deduplicate_chunks: true,
  near_deduplicate_chunks: false,
  simhash_max_hamming_distance: 3,
};

const VALID_TABULAR_MODES = new Set<TabularMode>(["markdown_table", "row_kv_records"]);
const VALID_OCR_MODES = new Set<OcrMode>(["scanned_only", "embedded_images", "force_all"]);
const VALID_PII_ENTITIES = new Set<PiiEntityType>([
  "email",
  "phone",
  "credit_card",
  "ssn_id",
]);

/**
 * Merge partial or empty KB processing_config payloads onto safe Phase 8 defaults.
 */
export function normalizeProcessingConfig(
  raw?: Partial<KbProcessingConfig> | null
): KbProcessingConfig {
  const src = raw && typeof raw === "object" ? raw : {};
  const rawPii =
    src.ingest_pii_redaction && typeof src.ingest_pii_redaction === "object"
      ? src.ingest_pii_redaction
      : undefined;

  const entities = Array.isArray(rawPii?.entities)
    ? rawPii.entities.filter((e): e is PiiEntityType => VALID_PII_ENTITIES.has(e))
    : [...DEFAULT_PROCESSING_CONFIG.ingest_pii_redaction.entities];

  const customPatterns = Array.isArray(rawPii?.custom_patterns)
    ? rawPii.custom_patterns
        .filter(
          (r) =>
            Boolean(r) &&
            typeof r.label === "string" &&
            typeof r.pattern === "string"
        )
        .slice(0, 10)
        .map((r) => ({ label: r.label, pattern: r.pattern }))
    : [];

  const tabularMode: TabularMode =
    src.tabular_mode && VALID_TABULAR_MODES.has(src.tabular_mode)
      ? src.tabular_mode
      : DEFAULT_PROCESSING_CONFIG.tabular_mode;

  const ocrMode: OcrMode =
    src.ocr_mode && VALID_OCR_MODES.has(src.ocr_mode)
      ? src.ocr_mode
      : DEFAULT_PROCESSING_CONFIG.ocr_mode;

  return {
    text_normalization:
      typeof src.text_normalization === "boolean"
        ? src.text_normalization
        : DEFAULT_PROCESSING_CONFIG.text_normalization,
    dehyphenate_pdf:
      typeof src.dehyphenate_pdf === "boolean"
        ? src.dehyphenate_pdf
        : DEFAULT_PROCESSING_CONFIG.dehyphenate_pdf,
    strip_headers_footers:
      typeof src.strip_headers_footers === "boolean"
        ? src.strip_headers_footers
        : DEFAULT_PROCESSING_CONFIG.strip_headers_footers,
    header_footer_min_page_ratio:
      typeof src.header_footer_min_page_ratio === "number" &&
      Number.isFinite(src.header_footer_min_page_ratio)
        ? src.header_footer_min_page_ratio
        : DEFAULT_PROCESSING_CONFIG.header_footer_min_page_ratio,
    strip_toc_lines:
      typeof src.strip_toc_lines === "boolean"
        ? src.strip_toc_lines
        : DEFAULT_PROCESSING_CONFIG.strip_toc_lines,
    ingest_pii_redaction: {
      enabled:
        typeof rawPii?.enabled === "boolean"
          ? rawPii.enabled
          : DEFAULT_PROCESSING_CONFIG.ingest_pii_redaction.enabled,
      entities,
      custom_patterns: customPatterns,
    },
    extract_tables:
      typeof src.extract_tables === "boolean"
        ? src.extract_tables
        : DEFAULT_PROCESSING_CONFIG.extract_tables,
    tabular_mode: tabularMode,
    ocr_mode: ocrMode,
    skip_blank_pages:
      typeof src.skip_blank_pages === "boolean"
        ? src.skip_blank_pages
        : DEFAULT_PROCESSING_CONFIG.skip_blank_pages,
    enrich_metadata:
      typeof src.enrich_metadata === "boolean"
        ? src.enrich_metadata
        : DEFAULT_PROCESSING_CONFIG.enrich_metadata,
    min_chunk_tokens:
      typeof src.min_chunk_tokens === "number" && Number.isFinite(src.min_chunk_tokens)
        ? src.min_chunk_tokens
        : DEFAULT_PROCESSING_CONFIG.min_chunk_tokens,
    min_alnum_ratio:
      typeof src.min_alnum_ratio === "number" && Number.isFinite(src.min_alnum_ratio)
        ? src.min_alnum_ratio
        : DEFAULT_PROCESSING_CONFIG.min_alnum_ratio,
    deduplicate_chunks:
      typeof src.deduplicate_chunks === "boolean"
        ? src.deduplicate_chunks
        : DEFAULT_PROCESSING_CONFIG.deduplicate_chunks,
    near_deduplicate_chunks:
      typeof src.near_deduplicate_chunks === "boolean"
        ? src.near_deduplicate_chunks
        : DEFAULT_PROCESSING_CONFIG.near_deduplicate_chunks,
    simhash_max_hamming_distance:
      typeof src.simhash_max_hamming_distance === "number" &&
      Number.isFinite(src.simhash_max_hamming_distance)
        ? src.simhash_max_hamming_distance
        : DEFAULT_PROCESSING_CONFIG.simhash_max_hamming_distance,
  };
}

export interface QualityMetricBadge {
  key: string;
  label: string;
  tone: "neutral" | "accent" | "success" | "warning";
}

export interface QualityMetricDocInput {
  status: KBDocumentStatus | string;
  detected_language?: string | null;
  segments_storage_path?: string | null;
  quality_metrics?: DocumentQualityMetrics | null;
}

/**
 * Format compact, accessible badge descriptors for document processing telemetry.
 */
export function formatQualityMetricBadges(
  doc: QualityMetricDocInput
): QualityMetricBadge[] {
  const badges: QualityMetricBadge[] = [];
  const metrics = doc.quality_metrics || {};

  if (doc.detected_language) {
    badges.push({
      key: "lang",
      label: doc.detected_language.toUpperCase(),
      tone: "accent",
    });
  }

  if (doc.status === "ready") {
    if (doc.segments_storage_path) {
      badges.push({
        key: "segments",
        label: "Segment Cache",
        tone: "success",
      });
    } else {
      badges.push({
        key: "segments",
        label: "Legacy Text",
        tone: "warning",
      });
    }
  }

  const tables = Number(metrics.tables_extracted || 0);
  if (tables > 0) {
    badges.push({
      key: "tables",
      label: `${tables} ${tables === 1 ? "table" : "tables"}`,
      tone: "neutral",
    });
  }

  const stripped =
    Number(metrics.stripped_headers_footers_count || 0) +
    Number(metrics.stripped_toc_lines_count || 0);
  if (stripped > 0) {
    badges.push({
      key: "boilerplate",
      label: `${stripped} boilerplate stripped`,
      tone: "neutral",
    });
  }

  const piiCount = Number(metrics.pii_redacted_count || 0);
  if (piiCount > 0) {
    badges.push({
      key: "pii",
      label: `${piiCount} PII scrubbed`,
      tone: "warning",
    });
  }

  const deduped =
    Number(metrics.deduplicated_chunks || 0) +
    Number(metrics.near_deduplicated_chunks || 0);
  if (deduped > 0) {
    badges.push({
      key: "deduped",
      label: `${deduped} deduped`,
      tone: "neutral",
    });
  }

  const blankSkipped = Number(metrics.blank_pages_skipped || 0);
  if (blankSkipped > 0) {
    badges.push({
      key: "blank",
      label: `${blankSkipped} blank skipped`,
      tone: "neutral",
    });
  }

  const figOcr = Number(metrics.embedded_images_ocred || 0);
  if (figOcr > 0) {
    badges.push({
      key: "figs",
      label: `${figOcr} ${figOcr === 1 ? "fig" : "figs"} OCR'd`,
      tone: "neutral",
    });
  }

  const reused = Number(metrics.reused_chunks || 0);
  if (reused > 0) {
    badges.push({
      key: "reused",
      label: `${reused} vectors reused`,
      tone: "success",
    });
  }

  const parents = Number(metrics.parent_chunks_count || 0);
  const children = Number(metrics.child_chunks_count || 0);
  if (parents > 0 && children > 0) {
    badges.push({
      key: "hierarchy",
      label: `${parents} parent / ${children} child`,
      tone: "accent",
    });
  }

  return badges;
}
