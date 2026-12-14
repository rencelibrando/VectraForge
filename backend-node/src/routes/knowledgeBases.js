import express from 'express';
import { requireAuth } from '../middleware/auth.js';
import { enforceUsageRestriction } from '../middleware/usageRestrictionGuard.js';
import { isValidUuid, requireWorkspaceRole } from '../middleware/workspaceAuth.js';
import { dbPool } from '../services/db.js';
import { extractAuditActor, recordWorkspaceAuditEvent } from '../services/auditLogger.js';
import { ensureBaselineKbSnapshot, recordKbConfigVersionSnapshot } from '../services/kbVersionService.js';
import { createInternalRateLimiter } from '../services/rateLimitStore.js';
import { purgeKnowledgeBaseStorageBlobs } from '../services/workspaceCleanup.js';
import { validateMetadataFilterDsl } from '../utils/metadataFilterDsl.js';
import { cancelIngestionJobs, nudgeIngestionWorker } from '../utils/ragClient.js';

const router = express.Router();

const reindexRateLimiter = createInternalRateLimiter({
  routeKey: 'kb-reindex',
  limitRpm: Number.parseInt(process.env.API_RATE_LIMIT_REINDEX_RPM || '10', 10) || 10,
});

export const SUPPORTED_EMBEDDING_DIMS = new Set([384, 512, 768, 1024, 1536, 3072]);
export const CHUNKING_STRATEGIES = new Set([
  'recursive',
  'heading',
  'sentence',
  'fixed_words',
  'hierarchical_context',
  'parent_child',
  'sentence_window',
  'semantic',
  'structure_aware',
  'proposition',
]);

export const DEFAULT_CHUNKING_CONFIG = Object.freeze({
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
  contextual_enrichment: Object.freeze({
    enabled: false,
    llm_connection_id: null,
    max_chunks_to_enrich: 500,
  }),
});
const RERANKER_TYPES = new Set(['none', 'cohere', 'jina', 'cross-encoder']);
const PROMPT_TONES = new Set(['professional', 'friendly', 'concise', 'technical', 'formal']);
const OUTPUT_FORMATS = new Set(['markdown', 'bullet_points', 'plain_text']);
const CITATION_STYLES = new Set(['inline_brackets', 'footnotes', 'source_list_only', 'hidden']);
const PII_ENTITIES = new Set(['email', 'phone', 'credit_card', 'ssn_id']);
const NLI_ON_FAIL_ACTIONS = new Set(['warn', 'replace_with_fallback']);
export const TABULAR_MODES = new Set(['markdown_table', 'row_kv_records']);
export const OCR_MODES = new Set(['scanned_only', 'embedded_images', 'force_all']);
const CUSTOM_PII_LABEL_RE = /^[A-Za-z0-9 _-]{1,32}$/;
const BACKREF_RE = /(?<!\\)\\[1-9]/;
const BRACE_QUANT_RE = /^\{\s*\d+(?:\s*,\s*\d*)?\s*\}/;
const MAX_CUSTOM_PII_RULES = 10;
const MAX_CUSTOM_PII_PATTERN_LEN = 120;
const LEXICAL_QUERY_MODES = new Set(['websearch', 'relaxed_or', 'auto']);
const EXACT_MATCH_PRESETS = new Set(['legal_citations', 'codes_and_ids']);
const METADATA_FIELD_KEY_RE = /^[a-zA-Z0-9_.\-]{1,64}$/;
const MAX_COMPANION_GRAPH_KEYS = 500;
const MAX_COMPANION_LINKS_PER_KEY = 20;

export const DEFAULT_PROCESSING_CONFIG = Object.freeze({
  text_normalization: true,
  dehyphenate_pdf: true,
  strip_headers_footers: false,
  header_footer_min_page_ratio: 0.6,
  strip_toc_lines: false,
  ingest_pii_redaction: Object.freeze({
    enabled: false,
    entities: ['email', 'phone', 'credit_card', 'ssn_id'],
    custom_patterns: [],
  }),
  extract_tables: true,
  tabular_mode: 'markdown_table',
  ocr_mode: 'scanned_only',
  skip_blank_pages: true,
  enrich_metadata: true,
  min_chunk_tokens: 15,
  min_alnum_ratio: 0.25,
  deduplicate_chunks: true,
  near_deduplicate_chunks: false,
  simhash_max_hamming_distance: 3,
});

const DEFAULT_SYSTEM_PROMPT =
  "You are a helpful, accurate AI knowledge assistant for {{company_name}}. Answer the user's question using ONLY the provided knowledge base excerpts, and cite the source document names clearly.";

const DEFAULT_QUERY_REWRITE_CONFIG = Object.freeze({
  enabled: false,
  multi_query_count: 1,
  llm_connection_id: null,
});

const DEFAULT_SEMANTIC_CACHE_CONFIG = Object.freeze({
  enabled: false,
  similarity_threshold: 0.96,
  ttl_seconds: 3600,
  cache_multi_turn: false,
});

const DEFAULT_EXACT_MATCH_CONFIG = Object.freeze({
  enabled: false,
  weight: 2.5,
  presets: ['legal_citations', 'codes_and_ids'],
  metadata_keys: [
    'identifier',
    'article_id',
    'article_number',
    'gr_number',
    'case_uid',
    'code',
  ],
  custom_patterns: [],
  max_terms: 12,
});

const DEFAULT_COMPANION_GRAPH_CONFIG = Object.freeze({
  enabled: false,
  id_metadata_keys: ['identifier', 'article_id', 'code'],
  link_metadata_key: 'related_ids',
  edges: {},
  seed_top_n: 4,
  max_companions: 4,
});

const DEFAULT_RETRIEVAL_CONFIG = Object.freeze({
  top_k: 8,
  vector_weight: 1.0,
  fts_weight: 0.7,
  rrf_k: 60,
  min_similarity: 0.25,
  reranker: 'none',
  rerank_enabled: false,
  nli_grounding_enabled: false,
  default_metadata_filter: null,
  query_rewrite: DEFAULT_QUERY_REWRITE_CONFIG,
  semantic_cache: DEFAULT_SEMANTIC_CACHE_CONFIG,
  neighbor_window: 0,
  mmr_enabled: false,
  mmr_lambda: 0.7,
  exclude_expired_documents: true,
  lexical_query_mode: 'websearch',
  exact_match: DEFAULT_EXACT_MATCH_CONFIG,
  companion_graph: DEFAULT_COMPANION_GRAPH_CONFIG,
});

const DEFAULT_PROMPT_CONFIG = Object.freeze({
  assistant_name: 'Knowledge Assistant',
  company_name: '',
  tone: 'professional',
  output_format: 'markdown',
  response_language: 'match_user',
  citation_style: 'inline_brackets',
  disclaimer_text: '',
  starter_prompts: [],
});

const DEFAULT_GENERATION_CONFIG = Object.freeze({
  temperature: 0.2,
  max_tokens: 2048,
  top_p: 1.0,
  memory_enabled: true,
  memory_max_turns: 10,
});

const DEFAULT_GUARDRAIL_CONFIG = Object.freeze({
  strict_context_only: true,
  abstention_min_similarity: 0.28,
  fallback_message:
    'I could not find sufficient information in the knowledge base to answer that question.',
  blocked_topics: [],
  blocked_keywords: [],
  blocked_topic_response:
    "I cannot assist with that topic based on this workspace's policy.",
  prompt_injection_defense: true,
  pii_redaction: {
    enabled: false,
    redact_input: true,
    redact_output: false,
    entities: ['email', 'phone', 'credit_card', 'ssn_id'],
  },
  nli_min_score_threshold: 0.8,
  nli_on_fail_action: 'warn',
  max_query_chars: 4000,
});

const DEFAULT_PLATFORM_GUARDRAIL_LIMITS = Object.freeze({
  default_max_chunks_per_document:
    Number.parseInt(process.env.MAX_CHUNKS_PER_DOCUMENT || '2000', 10) || 2000,
  max_chunks_per_document_ceiling: 100000,
  default_max_ocr_pages: Number.parseInt(process.env.MAX_OCR_PAGES || '50', 10) || 50,
  max_ocr_pages_ceiling: 500,
});

async function loadPlatformGuardrailLimits() {
  try {
    const { rows } = await dbPool.query(
      `SELECT default_max_chunks_per_document,
              max_chunks_per_document_ceiling,
              default_max_ocr_pages,
              max_ocr_pages_ceiling
         FROM public.platform_runtime_settings
        WHERE id = 'default'
        LIMIT 1`
    );
    const row = rows[0] || {};
    const chunksCeiling = Number(
      row.max_chunks_per_document_ceiling ??
        DEFAULT_PLATFORM_GUARDRAIL_LIMITS.max_chunks_per_document_ceiling
    );
    const ocrCeiling = Number(
      row.max_ocr_pages_ceiling ?? DEFAULT_PLATFORM_GUARDRAIL_LIMITS.max_ocr_pages_ceiling
    );
    const defaultChunks = Math.min(
      chunksCeiling,
      Number(
        row.default_max_chunks_per_document ??
          DEFAULT_PLATFORM_GUARDRAIL_LIMITS.default_max_chunks_per_document
      )
    );
    const defaultOcr = Math.min(
      ocrCeiling,
      Number(
        row.default_max_ocr_pages ?? DEFAULT_PLATFORM_GUARDRAIL_LIMITS.default_max_ocr_pages
      )
    );
    return {
      default_max_chunks_per_document: defaultChunks,
      max_chunks_per_document_ceiling: chunksCeiling,
      default_max_ocr_pages: defaultOcr,
      max_ocr_pages_ceiling: ocrCeiling,
    };
  } catch {
    return { ...DEFAULT_PLATFORM_GUARDRAIL_LIMITS };
  }
}

export function mergeAndValidateIngestionConfig(existing, incoming, limits) {
  const base = isPlainObject(existing) ? { ...existing } : {};
  if (incoming === undefined || incoming === null) {
    return { config: base, warnings: [] };
  }
  if (!isPlainObject(incoming)) {
    throw badRequest('ingestion_config must be an object.');
  }

  const next = { ...base };
  const warnings = [];

  if ('max_chunks_per_document' in incoming) {
    if (incoming.max_chunks_per_document === null || incoming.max_chunks_per_document === '') {
      delete next.max_chunks_per_document;
    } else {
      const parsed = assertFiniteNumber(
        incoming.max_chunks_per_document,
        'ingestion_config.max_chunks_per_document',
        { min: 1, max: 10000000, integer: true }
      );
      if (parsed > limits.max_chunks_per_document_ceiling) {
        next.max_chunks_per_document = limits.max_chunks_per_document_ceiling;
        warnings.push({
          code: 'MAX_CHUNKS_CLAMPED_TO_CEILING',
          message: `max_chunks_per_document (${parsed}) exceeded the platform ceiling (${limits.max_chunks_per_document_ceiling}) and was clamped.`,
        });
      } else {
        next.max_chunks_per_document = parsed;
      }
    }
  }

  if ('max_ocr_pages' in incoming) {
    if (incoming.max_ocr_pages === null || incoming.max_ocr_pages === '') {
      delete next.max_ocr_pages;
    } else {
      const parsed = assertFiniteNumber(
        incoming.max_ocr_pages,
        'ingestion_config.max_ocr_pages',
        { min: 0, max: 100000, integer: true }
      );
      if (parsed > limits.max_ocr_pages_ceiling) {
        next.max_ocr_pages = limits.max_ocr_pages_ceiling;
        warnings.push({
          code: 'MAX_OCR_PAGES_CLAMPED_TO_CEILING',
          message: `max_ocr_pages (${parsed}) exceeded the platform ceiling (${limits.max_ocr_pages_ceiling}) and was clamped.`,
        });
      } else {
        next.max_ocr_pages = parsed;
      }
    }
  }

  return { config: next, warnings };
}

function badRequest(message, code = 'VALIDATION_ERROR') {
  const err = new Error(message);
  err.status = 400;
  err.code = code;
  return err;
}

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function assertFiniteNumber(val, field, { min, max, integer = false }) {
  const num = Number(val);
  if (!Number.isFinite(num)) {
    throw badRequest(`${field} must be a valid number.`);
  }
  if (integer && !Number.isInteger(num)) {
    throw badRequest(`${field} must be an integer.`);
  }
  if (min !== undefined && num < min) {
    throw badRequest(`${field} must be >= ${min}.`);
  }
  if (max !== undefined && num > max) {
    throw badRequest(`${field} must be <= ${max}.`);
  }
  return num;
}

function assertStringArray(val, field, { maxItems = 50, maxItemLen = 120 } = {}) {
  if (!Array.isArray(val)) {
    throw badRequest(`${field} must be an array of strings.`);
  }
  if (val.length > maxItems) {
    throw badRequest(`${field} cannot exceed ${maxItems} items.`);
  }
  return val
    .map((item) => {
      if (typeof item !== 'string') {
        throw badRequest(`${field} items must be strings.`);
      }
      return item.trim().slice(0, maxItemLen);
    })
    .filter(Boolean);
}

export function validateChunkConfig(chunkSize, chunkOverlap, strategy) {
  const size = assertFiniteNumber(chunkSize, 'chunk_size', { min: 100, max: 4000, integer: true });
  const overlap = assertFiniteNumber(chunkOverlap, 'chunk_overlap', { min: 0, max: 2000, integer: true });
  if (overlap >= size || overlap > Math.floor(size / 2)) {
    throw badRequest(
      `chunk_overlap (${overlap}) must be < chunk_size (${size}) and <= ${Math.floor(size / 2)}.`,
      'INVALID_CHUNK_OVERLAP'
    );
  }
  const strat = String(strategy || 'recursive').trim().toLowerCase();
  if (!CHUNKING_STRATEGIES.has(strat)) {
    throw badRequest(
      `chunking_strategy must be one of: ${[...CHUNKING_STRATEGIES].join(', ')}.`,
      'INVALID_CHUNKING_STRATEGY'
    );
  }
  return { chunk_size: size, chunk_overlap: overlap, chunking_strategy: strat };
}

export function computeChunkSizeWarnings(
  chunkSize,
  modelMaxTokens,
  strategy = 'recursive',
  chunkingConfig = null
) {
  const effectiveTokens =
    strategy === 'parent_child' && chunkingConfig?.child_chunk_size
      ? Number(chunkingConfig.child_chunk_size)
      : chunkSize;
  const warnings = [];
  if (modelMaxTokens && effectiveTokens > modelMaxTokens) {
    const recommended = Math.max(100, Math.min(512, modelMaxTokens - 32));
    warnings.push({
      code: 'CHUNK_SIZE_EXCEEDS_MODEL_MAX_TOKENS',
      message: `chunk_size (${effectiveTokens} tokens) exceeds embedding model max_tokens (${modelMaxTokens}). Chunks longer than ${modelMaxTokens} tokens will be truncated by the embedder; recommended chunk_size <= ${recommended}.`,
      recommended_chunk_size: recommended,
      model_max_tokens: modelMaxTokens,
    });
  }
  return warnings;
}

const ALLOWED_CHUNKING_KEYS = new Set(Object.keys(DEFAULT_CHUNKING_CONFIG));
const ALLOWED_CONTEXTUAL_KEYS = new Set(['enabled', 'llm_connection_id', 'max_chunks_to_enrich']);

export function mergeAndValidateChunkingConfig(current, patch) {
  const baseEnrich = {
    enabled: Boolean(current?.contextual_enrichment?.enabled ?? false),
    llm_connection_id: current?.contextual_enrichment?.llm_connection_id ?? null,
    max_chunks_to_enrich: Number(current?.contextual_enrichment?.max_chunks_to_enrich ?? 500),
  };
  const base = {
    ...DEFAULT_CHUNKING_CONFIG,
    ...(isPlainObject(current) ? current : {}),
    contextual_enrichment: baseEnrich,
  };

  if (patch === undefined) return base;
  if (!isPlainObject(patch)) {
    throw badRequest('chunking_config must be a JSON object.', 'INVALID_CHUNKING_CONFIG');
  }
  for (const key of Object.keys(patch)) {
    if (!ALLOWED_CHUNKING_KEYS.has(key)) {
      throw badRequest(`Unknown chunking_config field '${key}'.`, 'INVALID_CHUNKING_CONFIG');
    }
  }

  const next = { ...base, contextual_enrichment: { ...baseEnrich } };
  const intSpecs = {
    parent_chunk_size: { min: 300, max: 4000 },
    parent_chunk_overlap: { min: 0, max: 1000 },
    child_chunk_size: { min: 64, max: 512 },
    child_chunk_overlap: { min: 0, max: 256 },
    window_sentences_core: { min: 1, max: 5 },
    window_radius: { min: 1, max: 8 },
    semantic_breakpoint_percentile: { min: 70, max: 98 },
    semantic_min_chunk_tokens: { min: 16, max: 512 },
    proposition_batch_tokens: { min: 200, max: 2000 },
  };
  for (const [key, bounds] of Object.entries(intSpecs)) {
    if (key in patch) {
      next[key] = assertFiniteNumber(patch[key], `chunking_config.${key}`, {
        ...bounds,
        integer: true,
      });
    }
  }

  if ('proposition_llm_connection_id' in patch) {
    const raw = patch.proposition_llm_connection_id;
    if (raw === null || raw === '') {
      next.proposition_llm_connection_id = null;
    } else if (typeof raw === 'string' && isValidUuid(raw)) {
      next.proposition_llm_connection_id = raw.trim();
    } else {
      throw badRequest(
        'chunking_config.proposition_llm_connection_id must be a valid UUID or null.',
        'INVALID_CHUNKING_CONFIG'
      );
    }
  }

  if ('contextual_enrichment' in patch) {
    const rawEnrich = patch.contextual_enrichment;
    if (!isPlainObject(rawEnrich)) {
      throw badRequest(
        'chunking_config.contextual_enrichment must be a JSON object.',
        'INVALID_CHUNKING_CONFIG'
      );
    }
    for (const key of Object.keys(rawEnrich)) {
      if (!ALLOWED_CONTEXTUAL_KEYS.has(key)) {
        throw badRequest(
          `Unknown chunking_config.contextual_enrichment field '${key}'.`,
          'INVALID_CHUNKING_CONFIG'
        );
      }
    }
    const enrich = next.contextual_enrichment;
    if ('enabled' in rawEnrich) {
      if (typeof rawEnrich.enabled !== 'boolean') {
        throw badRequest(
          'chunking_config.contextual_enrichment.enabled must be a boolean.',
          'INVALID_CHUNKING_CONFIG'
        );
      }
      enrich.enabled = rawEnrich.enabled;
    }
    if ('llm_connection_id' in rawEnrich) {
      const raw = rawEnrich.llm_connection_id;
      if (raw === null || raw === '') {
        enrich.llm_connection_id = null;
      } else if (typeof raw === 'string' && isValidUuid(raw)) {
        enrich.llm_connection_id = raw.trim();
      } else {
        throw badRequest(
          'chunking_config.contextual_enrichment.llm_connection_id must be a valid UUID or null.',
          'INVALID_CHUNKING_CONFIG'
        );
      }
    }
    if ('max_chunks_to_enrich' in rawEnrich) {
      enrich.max_chunks_to_enrich = assertFiniteNumber(
        rawEnrich.max_chunks_to_enrich,
        'chunking_config.contextual_enrichment.max_chunks_to_enrich',
        { min: 1, max: 2000, integer: true }
      );
    }
  }

  if (next.parent_chunk_overlap >= next.parent_chunk_size) {
    throw badRequest(
      `chunking_config.parent_chunk_overlap (${next.parent_chunk_overlap}) must be < parent_chunk_size (${next.parent_chunk_size}).`,
      'INVALID_CHUNKING_CONFIG'
    );
  }
  if (next.child_chunk_overlap >= next.child_chunk_size) {
    throw badRequest(
      `chunking_config.child_chunk_overlap (${next.child_chunk_overlap}) must be < child_chunk_size (${next.child_chunk_size}).`,
      'INVALID_CHUNKING_CONFIG'
    );
  }
  if (next.child_chunk_size >= next.parent_chunk_size) {
    throw badRequest(
      `chunking_config.child_chunk_size (${next.child_chunk_size}) must be < parent_chunk_size (${next.parent_chunk_size}).`,
      'INVALID_CHUNKING_CONFIG'
    );
  }

  return next;
}

export function validateSystemPrompt(raw) {
  if (typeof raw !== 'string') {
    throw badRequest('system_prompt must be a string.');
  }
  const trimmed = raw.trim();
  if (trimmed.length < 10 || trimmed.length > 8000) {
    throw badRequest('system_prompt must be between 10 and 8,000 characters.');
  }
  return trimmed;
}

function validateCustomRegexRules(rawRules, fieldPath) {
  if (!Array.isArray(rawRules)) {
    throw badRequest(`${fieldPath} must be an array.`);
  }
  if (rawRules.length > MAX_CUSTOM_PII_RULES) {
    throw badRequest(`${fieldPath} cannot exceed ${MAX_CUSTOM_PII_RULES} rules.`);
  }
  const validatedRules = [];
  for (const rule of rawRules) {
    if (!isPlainObject(rule)) {
      throw badRequest(`Each rule in ${fieldPath} must be an object { label, pattern }.`);
    }
    const label = String(rule.label || '').replace(/\s+/g, ' ').trim();
    if (!CUSTOM_PII_LABEL_RE.test(label)) {
      throw badRequest(
        'Custom regex label must be 1-32 alphanumeric, space, underscore, or hyphen characters.'
      );
    }
    assertSafeCustomRegex(rule.pattern);
    validatedRules.push({ label, pattern: rule.pattern });
  }
  return validatedRules;
}

function validateMetadataFieldKeys(rawKeys, fieldPath, { maxItems = 16, minItems = 0 } = {}) {
  if (!Array.isArray(rawKeys)) {
    throw badRequest(`${fieldPath} must be an array of metadata keys.`);
  }
  if (rawKeys.length > maxItems) {
    throw badRequest(`${fieldPath} cannot exceed ${maxItems} keys.`);
  }
  const cleaned = [];
  const seen = new Set();
  for (const raw of rawKeys) {
    if (typeof raw !== 'string') {
      throw badRequest(`${fieldPath} items must be strings.`);
    }
    const key = raw.trim();
    if (!METADATA_FIELD_KEY_RE.test(key)) {
      throw badRequest(`Invalid metadata field key '${raw}' in ${fieldPath}.`);
    }
    if (!seen.has(key)) {
      seen.add(key);
      cleaned.push(key);
    }
  }
  if (cleaned.length < minItems) {
    throw badRequest(`${fieldPath} must include at least ${minItems} valid key.`);
  }
  return cleaned;
}

export function mergeAndValidateRetrievalConfig(current, patch) {
  if (patch === undefined) return current;
  if (!isPlainObject(patch)) {
    throw badRequest('retrieval_config must be a JSON object.');
  }
  const baseRewrite = {
    ...DEFAULT_QUERY_REWRITE_CONFIG,
    ...(isPlainObject(current?.query_rewrite) ? current.query_rewrite : {}),
  };
  const baseCache = {
    ...DEFAULT_SEMANTIC_CACHE_CONFIG,
    ...(isPlainObject(current?.semantic_cache) ? current.semantic_cache : {}),
  };
  const baseExact = {
    ...DEFAULT_EXACT_MATCH_CONFIG,
    ...(isPlainObject(current?.exact_match) ? current.exact_match : {}),
    presets: Array.isArray(current?.exact_match?.presets)
      ? [...current.exact_match.presets]
      : [...DEFAULT_EXACT_MATCH_CONFIG.presets],
    metadata_keys: Array.isArray(current?.exact_match?.metadata_keys)
      ? [...current.exact_match.metadata_keys]
      : [...DEFAULT_EXACT_MATCH_CONFIG.metadata_keys],
    custom_patterns: Array.isArray(current?.exact_match?.custom_patterns)
      ? current.exact_match.custom_patterns.map((r) => ({ ...r }))
      : [],
  };
  const baseCompanion = {
    ...DEFAULT_COMPANION_GRAPH_CONFIG,
    ...(isPlainObject(current?.companion_graph) ? current.companion_graph : {}),
    id_metadata_keys: Array.isArray(current?.companion_graph?.id_metadata_keys)
      ? [...current.companion_graph.id_metadata_keys]
      : [...DEFAULT_COMPANION_GRAPH_CONFIG.id_metadata_keys],
    edges: isPlainObject(current?.companion_graph?.edges)
      ? { ...current.companion_graph.edges }
      : {},
  };
  const next = {
    ...DEFAULT_RETRIEVAL_CONFIG,
    ...(current || {}),
    query_rewrite: baseRewrite,
    semantic_cache: baseCache,
    exact_match: baseExact,
    companion_graph: baseCompanion,
  };

  if ('top_k' in patch) {
    next.top_k = assertFiniteNumber(patch.top_k, 'retrieval_config.top_k', {
      min: 1,
      max: 30,
      integer: true,
    });
  }
  if ('vector_weight' in patch) {
    next.vector_weight = assertFiniteNumber(patch.vector_weight, 'retrieval_config.vector_weight', {
      min: 0,
      max: 5,
    });
  }
  if ('fts_weight' in patch) {
    next.fts_weight = assertFiniteNumber(patch.fts_weight, 'retrieval_config.fts_weight', {
      min: 0,
      max: 5,
    });
  }
  if ('rrf_k' in patch) {
    next.rrf_k = assertFiniteNumber(patch.rrf_k, 'retrieval_config.rrf_k', {
      min: 1,
      max: 200,
      integer: true,
    });
  }
  if ('min_similarity' in patch) {
    next.min_similarity = assertFiniteNumber(
      patch.min_similarity,
      'retrieval_config.min_similarity',
      { min: 0, max: 1 }
    );
  }
  if ('reranker' in patch) {
    const val = String(patch.reranker || 'none').trim().toLowerCase();
    if (!RERANKER_TYPES.has(val)) {
      throw badRequest(
        `retrieval_config.reranker must be one of: ${[...RERANKER_TYPES].join(', ')}.`
      );
    }
    next.reranker = val;
    next.rerank_enabled = val !== 'none';
  }
  if ('rerank_enabled' in patch && !('reranker' in patch)) {
    next.rerank_enabled = Boolean(patch.rerank_enabled);
  }
  if ('nli_grounding_enabled' in patch) {
    next.nli_grounding_enabled = Boolean(patch.nli_grounding_enabled);
  }
  if ('default_metadata_filter' in patch) {
    next.default_metadata_filter = validateMetadataFilterDsl(patch.default_metadata_filter);
  }
  if ('query_rewrite' in patch) {
    if (!isPlainObject(patch.query_rewrite)) {
      throw badRequest('retrieval_config.query_rewrite must be a JSON object.');
    }
    const qrPatch = patch.query_rewrite;
    const qrNext = { ...next.query_rewrite };
    if ('enabled' in qrPatch) qrNext.enabled = Boolean(qrPatch.enabled);
    if ('multi_query_count' in qrPatch) {
      qrNext.multi_query_count = assertFiniteNumber(
        qrPatch.multi_query_count,
        'retrieval_config.query_rewrite.multi_query_count',
        { min: 1, max: 3, integer: true }
      );
    }
    if ('llm_connection_id' in qrPatch) {
      if (qrPatch.llm_connection_id === null || qrPatch.llm_connection_id === '') {
        qrNext.llm_connection_id = null;
      } else if (
        typeof qrPatch.llm_connection_id === 'string' &&
        isValidUuid(qrPatch.llm_connection_id.trim())
      ) {
        qrNext.llm_connection_id = qrPatch.llm_connection_id.trim();
      } else {
        throw badRequest(
          'retrieval_config.query_rewrite.llm_connection_id must be a valid UUID or null.'
        );
      }
    }
    next.query_rewrite = qrNext;
  }
  if ('semantic_cache' in patch) {
    if (!isPlainObject(patch.semantic_cache)) {
      throw badRequest('retrieval_config.semantic_cache must be a JSON object.');
    }
    const scPatch = patch.semantic_cache;
    const scNext = { ...next.semantic_cache };
    if ('enabled' in scPatch) scNext.enabled = Boolean(scPatch.enabled);
    if ('similarity_threshold' in scPatch) {
      scNext.similarity_threshold = assertFiniteNumber(
        scPatch.similarity_threshold,
        'retrieval_config.semantic_cache.similarity_threshold',
        { min: 0.9, max: 0.999 }
      );
    }
    if ('ttl_seconds' in scPatch) {
      scNext.ttl_seconds = assertFiniteNumber(
        scPatch.ttl_seconds,
        'retrieval_config.semantic_cache.ttl_seconds',
        { min: 60, max: 604800, integer: true }
      );
    }
    if ('cache_multi_turn' in scPatch) {
      scNext.cache_multi_turn = Boolean(scPatch.cache_multi_turn);
    }
    next.semantic_cache = scNext;
  }
  if ('neighbor_window' in patch) {
    next.neighbor_window = assertFiniteNumber(
      patch.neighbor_window,
      'retrieval_config.neighbor_window',
      { min: 0, max: 2, integer: true }
    );
  }
  if ('mmr_enabled' in patch) {
    next.mmr_enabled = Boolean(patch.mmr_enabled);
  }
  if ('mmr_lambda' in patch) {
    next.mmr_lambda = assertFiniteNumber(patch.mmr_lambda, 'retrieval_config.mmr_lambda', {
      min: 0,
      max: 1,
    });
  }
  if ('exclude_expired_documents' in patch) {
    next.exclude_expired_documents = Boolean(patch.exclude_expired_documents);
  }
  if ('lexical_query_mode' in patch) {
    const mode = String(patch.lexical_query_mode || '').trim().toLowerCase();
    if (!LEXICAL_QUERY_MODES.has(mode)) {
      throw badRequest(
        `retrieval_config.lexical_query_mode must be one of: ${[...LEXICAL_QUERY_MODES].join(', ')}.`
      );
    }
    next.lexical_query_mode = mode;
  }
  if ('exact_match' in patch) {
    if (!isPlainObject(patch.exact_match)) {
      throw badRequest('retrieval_config.exact_match must be a JSON object.');
    }
    const emPatch = patch.exact_match;
    const emNext = { ...next.exact_match };
    if ('enabled' in emPatch) emNext.enabled = Boolean(emPatch.enabled);
    if ('weight' in emPatch) {
      emNext.weight = assertFiniteNumber(emPatch.weight, 'retrieval_config.exact_match.weight', {
        min: 0,
        max: 5,
      });
    }
    if ('max_terms' in emPatch) {
      emNext.max_terms = assertFiniteNumber(
        emPatch.max_terms,
        'retrieval_config.exact_match.max_terms',
        { min: 1, max: 30, integer: true }
      );
    }
    if ('presets' in emPatch) {
      if (!Array.isArray(emPatch.presets)) {
        throw badRequest('retrieval_config.exact_match.presets must be an array.');
      }
      const validPresets = [];
      for (const raw of emPatch.presets) {
        const val = String(raw || '').trim().toLowerCase();
        if (!EXACT_MATCH_PRESETS.has(val)) {
          throw badRequest(
            `Unsupported exact_match preset '${raw}'. Allowed: ${[...EXACT_MATCH_PRESETS].join(', ')}.`
          );
        }
        if (!validPresets.includes(val)) validPresets.push(val);
      }
      emNext.presets = validPresets;
    }
    if ('metadata_keys' in emPatch) {
      emNext.metadata_keys = validateMetadataFieldKeys(
        emPatch.metadata_keys,
        'retrieval_config.exact_match.metadata_keys',
        { maxItems: 16 }
      );
    }
    if ('custom_patterns' in emPatch) {
      emNext.custom_patterns = validateCustomRegexRules(
        emPatch.custom_patterns,
        'retrieval_config.exact_match.custom_patterns'
      );
    }
    next.exact_match = emNext;
  }
  if ('companion_graph' in patch) {
    if (!isPlainObject(patch.companion_graph)) {
      throw badRequest('retrieval_config.companion_graph must be a JSON object.');
    }
    const cgPatch = patch.companion_graph;
    const cgNext = { ...next.companion_graph };
    if ('enabled' in cgPatch) cgNext.enabled = Boolean(cgPatch.enabled);
    if ('id_metadata_keys' in cgPatch) {
      cgNext.id_metadata_keys = validateMetadataFieldKeys(
        cgPatch.id_metadata_keys,
        'retrieval_config.companion_graph.id_metadata_keys',
        { maxItems: 8, minItems: 1 }
      );
    }
    if ('link_metadata_key' in cgPatch) {
      if (
        typeof cgPatch.link_metadata_key !== 'string' ||
        !METADATA_FIELD_KEY_RE.test(cgPatch.link_metadata_key.trim())
      ) {
        throw badRequest('retrieval_config.companion_graph.link_metadata_key is invalid.');
      }
      cgNext.link_metadata_key = cgPatch.link_metadata_key.trim();
    }
    if ('seed_top_n' in cgPatch) {
      cgNext.seed_top_n = assertFiniteNumber(
        cgPatch.seed_top_n,
        'retrieval_config.companion_graph.seed_top_n',
        { min: 1, max: 8, integer: true }
      );
    }
    if ('max_companions' in cgPatch) {
      cgNext.max_companions = assertFiniteNumber(
        cgPatch.max_companions,
        'retrieval_config.companion_graph.max_companions',
        { min: 1, max: 12, integer: true }
      );
    }
    if ('edges' in cgPatch) {
      if (!isPlainObject(cgPatch.edges)) {
        throw badRequest('retrieval_config.companion_graph.edges must be a JSON object.');
      }
      const entries = Object.entries(cgPatch.edges);
      if (entries.length > MAX_COMPANION_GRAPH_KEYS) {
        throw badRequest(
          `retrieval_config.companion_graph.edges cannot exceed ${MAX_COMPANION_GRAPH_KEYS} source keys.`
        );
      }
      const cleanedEdges = {};
      for (const [rawSrc, rawTargets] of entries) {
        const src = String(rawSrc || '').trim();
        if (!src || src.length > 120) {
          throw badRequest(`Invalid companion_graph source key '${rawSrc}'.`);
        }
        if (!Array.isArray(rawTargets)) {
          throw badRequest(`companion_graph.edges['${src}'] must be an array of strings.`);
        }
        if (rawTargets.length > MAX_COMPANION_LINKS_PER_KEY) {
          throw badRequest(
            `companion_graph.edges['${src}'] cannot exceed ${MAX_COMPANION_LINKS_PER_KEY} targets.`
          );
        }
        const targets = [];
        const seen = new Set();
        for (const rawTarget of rawTargets) {
          if (typeof rawTarget !== 'string') {
            throw badRequest(`companion_graph.edges['${src}'] items must be strings.`);
          }
          const t = rawTarget.trim();
          if (!t || t.length > 120) {
            throw badRequest(`Invalid companion target '${rawTarget}' for '${src}'.`);
          }
          if (t !== src && !seen.has(t)) {
            seen.add(t);
            targets.push(t);
          }
        }
        if (targets.length > 0) {
          cleanedEdges[src] = targets;
        }
      }
      cgNext.edges = cleanedEdges;
    }
    next.companion_graph = cgNext;
  }
  return next;
}

export function mergeAndValidatePromptConfig(current, patch) {
  if (patch === undefined) return current;
  if (!isPlainObject(patch)) {
    throw badRequest('prompt_config must be a JSON object.');
  }
  const next = { ...DEFAULT_PROMPT_CONFIG, ...(current || {}) };

  if ('assistant_name' in patch) {
    if (typeof patch.assistant_name !== 'string') {
      throw badRequest('prompt_config.assistant_name must be a string.');
    }
    next.assistant_name = patch.assistant_name.trim().slice(0, 80) || 'Knowledge Assistant';
  }
  if ('company_name' in patch) {
    if (typeof patch.company_name !== 'string') {
      throw badRequest('prompt_config.company_name must be a string.');
    }
    next.company_name = patch.company_name.trim().slice(0, 120);
  }
  if ('tone' in patch) {
    const val = String(patch.tone || '').trim().toLowerCase();
    if (!PROMPT_TONES.has(val)) {
      throw badRequest(`prompt_config.tone must be one of: ${[...PROMPT_TONES].join(', ')}.`);
    }
    next.tone = val;
  }
  if ('output_format' in patch) {
    const val = String(patch.output_format || '').trim().toLowerCase();
    if (!OUTPUT_FORMATS.has(val)) {
      throw badRequest(
        `prompt_config.output_format must be one of: ${[...OUTPUT_FORMATS].join(', ')}.`
      );
    }
    next.output_format = val;
  }
  if ('response_language' in patch) {
    if (typeof patch.response_language !== 'string' || !patch.response_language.trim()) {
      throw badRequest('prompt_config.response_language must be a non-empty string.');
    }
    next.response_language = patch.response_language.trim().slice(0, 60);
  }
  if ('citation_style' in patch) {
    const val = String(patch.citation_style || '').trim().toLowerCase();
    if (!CITATION_STYLES.has(val)) {
      throw badRequest(
        `prompt_config.citation_style must be one of: ${[...CITATION_STYLES].join(', ')}.`
      );
    }
    next.citation_style = val;
  }
  if ('disclaimer_text' in patch) {
    if (typeof patch.disclaimer_text !== 'string') {
      throw badRequest('prompt_config.disclaimer_text must be a string.');
    }
    next.disclaimer_text = patch.disclaimer_text.trim().slice(0, 500);
  }
  if ('starter_prompts' in patch) {
    next.starter_prompts = assertStringArray(
      patch.starter_prompts,
      'prompt_config.starter_prompts',
      { maxItems: 6, maxItemLen: 200 }
    );
  }
  return next;
}

export function mergeAndValidateGenerationConfig(current, patch) {
  if (patch === undefined) return current;
  if (!isPlainObject(patch)) {
    throw badRequest('generation_config must be a JSON object.');
  }
  const next = { ...DEFAULT_GENERATION_CONFIG, ...(current || {}) };

  if ('temperature' in patch) {
    next.temperature = assertFiniteNumber(patch.temperature, 'generation_config.temperature', {
      min: 0,
      max: 2,
    });
  }
  if ('max_tokens' in patch) {
    next.max_tokens = assertFiniteNumber(patch.max_tokens, 'generation_config.max_tokens', {
      min: 64,
      max: 32768,
      integer: true,
    });
  }
  if ('top_p' in patch) {
    next.top_p = assertFiniteNumber(patch.top_p, 'generation_config.top_p', {
      min: 0.05,
      max: 1.0,
    });
  }
  if ('memory_enabled' in patch) {
    next.memory_enabled = Boolean(patch.memory_enabled);
  }
  if ('memory_max_turns' in patch) {
    next.memory_max_turns = assertFiniteNumber(
      patch.memory_max_turns,
      'generation_config.memory_max_turns',
      { min: 0, max: 20, integer: true }
    );
  }
  return next;
}

export function mergeAndValidateGuardrailConfig(current, patch) {
  if (patch === undefined) return current;
  if (!isPlainObject(patch)) {
    throw badRequest('guardrail_config must be a JSON object.');
  }
  const next = {
    ...DEFAULT_GUARDRAIL_CONFIG,
    ...(current || {}),
    pii_redaction: {
      ...DEFAULT_GUARDRAIL_CONFIG.pii_redaction,
      ...((current && current.pii_redaction) || {}),
    },
  };

  if ('strict_context_only' in patch) {
    next.strict_context_only = Boolean(patch.strict_context_only);
  }
  if ('abstention_min_similarity' in patch) {
    next.abstention_min_similarity = assertFiniteNumber(
      patch.abstention_min_similarity,
      'guardrail_config.abstention_min_similarity',
      { min: 0, max: 1 }
    );
  }
  if ('fallback_message' in patch) {
    if (typeof patch.fallback_message !== 'string' || !patch.fallback_message.trim()) {
      throw badRequest('guardrail_config.fallback_message must be a non-empty string.');
    }
    next.fallback_message = patch.fallback_message.trim().slice(0, 1000);
  }
  if ('blocked_topics' in patch) {
    next.blocked_topics = assertStringArray(
      patch.blocked_topics,
      'guardrail_config.blocked_topics',
      { maxItems: 50, maxItemLen: 100 }
    );
  }
  if ('blocked_keywords' in patch) {
    next.blocked_keywords = assertStringArray(
      patch.blocked_keywords,
      'guardrail_config.blocked_keywords',
      { maxItems: 100, maxItemLen: 80 }
    );
  }
  if ('blocked_topic_response' in patch) {
    if (typeof patch.blocked_topic_response !== 'string' || !patch.blocked_topic_response.trim()) {
      throw badRequest('guardrail_config.blocked_topic_response must be a non-empty string.');
    }
    next.blocked_topic_response = patch.blocked_topic_response.trim().slice(0, 1000);
  }
  if ('prompt_injection_defense' in patch) {
    next.prompt_injection_defense = Boolean(patch.prompt_injection_defense);
  }
  if ('pii_redaction' in patch) {
    if (!isPlainObject(patch.pii_redaction)) {
      throw badRequest('guardrail_config.pii_redaction must be a JSON object.');
    }
    const pii = { ...next.pii_redaction };
    if ('enabled' in patch.pii_redaction) pii.enabled = Boolean(patch.pii_redaction.enabled);
    if ('redact_input' in patch.pii_redaction) pii.redact_input = Boolean(patch.pii_redaction.redact_input);
    if ('redact_output' in patch.pii_redaction) pii.redact_output = Boolean(patch.pii_redaction.redact_output);
    if ('entities' in patch.pii_redaction) {
      if (!Array.isArray(patch.pii_redaction.entities)) {
        throw badRequest('guardrail_config.pii_redaction.entities must be an array.');
      }
      const validEntities = patch.pii_redaction.entities.map((e) => String(e).trim().toLowerCase());
      for (const entity of validEntities) {
        if (!PII_ENTITIES.has(entity)) {
          throw badRequest(
            `Unsupported PII entity '${entity}'. Allowed: ${[...PII_ENTITIES].join(', ')}.`
          );
        }
      }
      pii.entities = [...new Set(validEntities)];
    }
    next.pii_redaction = pii;
  }
  if ('nli_min_score_threshold' in patch) {
    next.nli_min_score_threshold = assertFiniteNumber(
      patch.nli_min_score_threshold,
      'guardrail_config.nli_min_score_threshold',
      { min: 0.5, max: 0.99 }
    );
  }
  if ('nli_on_fail_action' in patch) {
    const val = String(patch.nli_on_fail_action || '').trim().toLowerCase();
    if (!NLI_ON_FAIL_ACTIONS.has(val)) {
      throw badRequest(
        `guardrail_config.nli_on_fail_action must be one of: ${[...NLI_ON_FAIL_ACTIONS].join(', ')}.`
      );
    }
    next.nli_on_fail_action = val;
  }
  if ('max_query_chars' in patch) {
    next.max_query_chars = assertFiniteNumber(
      patch.max_query_chars,
      'guardrail_config.max_query_chars',
      { min: 100, max: 20000, integer: true }
    );
  }
  return next;
}

const ALLOWED_PROCESSING_KEYS = new Set(Object.keys(DEFAULT_PROCESSING_CONFIG));
const ALLOWED_INGEST_PII_KEYS = new Set(['enabled', 'entities', 'custom_patterns']);

function readQuantifierEnd(pattern, pos) {
  if (pos >= pattern.length) return pos;
  const ch = pattern[pos];
  let end = pos;
  if (ch === '*' || ch === '+' || ch === '?') {
    end = pos + 1;
  } else if (ch === '{') {
    const match = BRACE_QUANT_RE.exec(pattern.slice(pos));
    if (match) end = pos + match[0].length;
  }
  if (end > pos && end < pattern.length && (pattern[end] === '?' || pattern[end] === '+')) {
    end += 1;
  }
  return end;
}

function assertSafeCustomRegex(rawPattern) {
  if (typeof rawPattern !== 'string' || !rawPattern.trim()) {
    throw badRequest('processing_config custom pattern must be a non-empty string.');
  }
  if (rawPattern.length > MAX_CUSTOM_PII_PATTERN_LEN) {
    throw badRequest(
      `processing_config custom pattern cannot exceed ${MAX_CUSTOM_PII_PATTERN_LEN} characters.`
    );
  }
  if (BACKREF_RE.test(rawPattern)) {
    throw badRequest('Backreferences are not allowed in custom PII regex patterns.');
  }

  const stack = [];
  let inCharClass = false;
  let i = 0;
  while (i < rawPattern.length) {
    const ch = rawPattern[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (inCharClass) {
      if (ch === ']') inCharClass = false;
      i += 1;
      continue;
    }
    if (ch === '[') {
      inCharClass = true;
      i += 1;
      continue;
    }
    if (ch === '(') {
      if (i + 1 < rawPattern.length && rawPattern[i + 1] === '?') {
        if (rawPattern.slice(i, i + 3) !== '(?:') {
          throw badRequest(
            "Custom PII regex patterns only support standard or non-capturing '(?:...)' groups."
          );
        }
        i += 3;
      } else {
        i += 1;
      }
      stack.push({ hasQuantifier: false, hasAlternation: false });
      continue;
    }
    if (ch === '|') {
      if (stack.length > 0) stack[stack.length - 1].hasAlternation = true;
      i += 1;
      continue;
    }
    if (ch === ')') {
      if (stack.length === 0) {
        throw badRequest("Unbalanced ')' in custom PII regex pattern.");
      }
      const frame = stack.pop();
      const quantEnd = readQuantifierEnd(rawPattern, i + 1);
      if (quantEnd > i + 1) {
        if (frame.hasQuantifier || frame.hasAlternation) {
          throw badRequest(
            'Nested quantifiers or quantified alternations are disallowed to prevent ReDoS.'
          );
        }
        for (const parent of stack) parent.hasQuantifier = true;
        i = quantEnd;
        continue;
      }
      if (frame.hasQuantifier) {
        for (const parent of stack) parent.hasQuantifier = true;
      }
      i += 1;
      continue;
    }

    const quantEnd = readQuantifierEnd(rawPattern, i);
    if (quantEnd > i) {
      for (const frame of stack) frame.hasQuantifier = true;
      i = quantEnd;
      continue;
    }
    i += 1;
  }

  let compiled;
  try {
    compiled = new RegExp(rawPattern);
  } catch (err) {
    throw badRequest(`Invalid custom PII regex pattern: ${err.message}`);
  }
  if (compiled.test('')) {
    throw badRequest('Custom PII regex pattern cannot match an empty string.');
  }
}

export function mergeAndValidateProcessingConfig(current, patch) {
  const basePii = {
    enabled: Boolean(current?.ingest_pii_redaction?.enabled ?? false),
    entities: Array.isArray(current?.ingest_pii_redaction?.entities)
      ? [...current.ingest_pii_redaction.entities]
      : [...DEFAULT_PROCESSING_CONFIG.ingest_pii_redaction.entities],
    custom_patterns: Array.isArray(current?.ingest_pii_redaction?.custom_patterns)
      ? current.ingest_pii_redaction.custom_patterns.map((r) => ({ ...r }))
      : [],
  };
  const base = {
    ...DEFAULT_PROCESSING_CONFIG,
    ...(isPlainObject(current) ? current : {}),
    ingest_pii_redaction: basePii,
  };

  if (patch === undefined) return base;
  if (!isPlainObject(patch)) {
    throw badRequest('processing_config must be a JSON object.');
  }
  for (const key of Object.keys(patch)) {
    if (!ALLOWED_PROCESSING_KEYS.has(key)) {
      throw badRequest(`Unknown processing_config field '${key}'.`, 'INVALID_PROCESSING_CONFIG');
    }
  }

  const next = { ...base, ingest_pii_redaction: { ...basePii } };

  for (const boolKey of [
    'text_normalization',
    'dehyphenate_pdf',
    'strip_headers_footers',
    'strip_toc_lines',
    'extract_tables',
    'skip_blank_pages',
    'enrich_metadata',
    'deduplicate_chunks',
    'near_deduplicate_chunks',
  ]) {
    if (boolKey in patch) {
      if (typeof patch[boolKey] !== 'boolean') {
        throw badRequest(`processing_config.${boolKey} must be a boolean.`);
      }
      next[boolKey] = patch[boolKey];
    }
  }

  if ('header_footer_min_page_ratio' in patch) {
    next.header_footer_min_page_ratio = assertFiniteNumber(
      patch.header_footer_min_page_ratio,
      'processing_config.header_footer_min_page_ratio',
      { min: 0.3, max: 1.0 }
    );
  }

  if ('tabular_mode' in patch) {
    const val = String(patch.tabular_mode || '').trim().toLowerCase();
    if (!TABULAR_MODES.has(val)) {
      throw badRequest(
        `processing_config.tabular_mode must be one of: ${[...TABULAR_MODES].join(', ')}.`
      );
    }
    next.tabular_mode = val;
  }

  if ('ocr_mode' in patch) {
    const val = String(patch.ocr_mode || '').trim().toLowerCase();
    if (!OCR_MODES.has(val)) {
      throw badRequest(
        `processing_config.ocr_mode must be one of: ${[...OCR_MODES].join(', ')}.`
      );
    }
    next.ocr_mode = val;
  }

  if ('min_chunk_tokens' in patch) {
    next.min_chunk_tokens = assertFiniteNumber(
      patch.min_chunk_tokens,
      'processing_config.min_chunk_tokens',
      { min: 0, max: 200, integer: true }
    );
  }

  if ('min_alnum_ratio' in patch) {
    next.min_alnum_ratio = assertFiniteNumber(
      patch.min_alnum_ratio,
      'processing_config.min_alnum_ratio',
      { min: 0.0, max: 0.95 }
    );
  }

  if ('simhash_max_hamming_distance' in patch) {
    next.simhash_max_hamming_distance = assertFiniteNumber(
      patch.simhash_max_hamming_distance,
      'processing_config.simhash_max_hamming_distance',
      { min: 0, max: 12, integer: true }
    );
  }

  if ('ingest_pii_redaction' in patch) {
    const rawPii = patch.ingest_pii_redaction;
    if (!isPlainObject(rawPii)) {
      throw badRequest('processing_config.ingest_pii_redaction must be a JSON object.');
    }
    for (const key of Object.keys(rawPii)) {
      if (!ALLOWED_INGEST_PII_KEYS.has(key)) {
        throw badRequest(`Unknown processing_config.ingest_pii_redaction field '${key}'.`);
      }
    }
    const pii = next.ingest_pii_redaction;
    if ('enabled' in rawPii) {
      if (typeof rawPii.enabled !== 'boolean') {
        throw badRequest('processing_config.ingest_pii_redaction.enabled must be a boolean.');
      }
      pii.enabled = rawPii.enabled;
    }
    if ('entities' in rawPii) {
      if (!Array.isArray(rawPii.entities)) {
        throw badRequest('processing_config.ingest_pii_redaction.entities must be an array.');
      }
      const validEntities = rawPii.entities.map((e) => String(e).trim().toLowerCase());
      for (const entity of validEntities) {
        if (!PII_ENTITIES.has(entity)) {
          throw badRequest(
            `Unsupported PII entity '${entity}'. Allowed: ${[...PII_ENTITIES].join(', ')}.`
          );
        }
      }
      pii.entities = [...new Set(validEntities)];
    }
    if ('custom_patterns' in rawPii) {
      pii.custom_patterns = validateCustomRegexRules(
        rawPii.custom_patterns,
        'processing_config.ingest_pii_redaction.custom_patterns'
      );
    }
  }

  return next;
}

function buildGuardrailPresetDefaults(preset) {
  switch (preset) {
    case 'strict_enterprise':
      return {
        ...DEFAULT_GUARDRAIL_CONFIG,
        strict_context_only: true,
        abstention_min_similarity: 0.35,
        prompt_injection_defense: true,
      };
    case 'support_friendly':
      return {
        ...DEFAULT_GUARDRAIL_CONFIG,
        strict_context_only: true,
        abstention_min_similarity: 0.25,
      };
    case 'compliance':
      return {
        ...DEFAULT_GUARDRAIL_CONFIG,
        strict_context_only: true,
        abstention_min_similarity: 0.38,
        prompt_injection_defense: true,
        pii_redaction: {
          enabled: true,
          redact_input: true,
          redact_output: true,
          entities: ['email', 'phone', 'credit_card', 'ssn_id'],
        },
        nli_min_score_threshold: 0.85,
        nli_on_fail_action: 'replace_with_fallback',
      };
    default:
      return { ...DEFAULT_GUARDRAIL_CONFIG };
  }
}

export async function verifyWorkspaceConnection(workspaceId, connectionId, expectedPurpose, fieldName) {
  if (connectionId === null || connectionId === undefined || connectionId === '') {
    return null;
  }
  if (!isValidUuid(connectionId)) {
    throw badRequest(`${fieldName} must be a valid UUID or null.`);
  }
  const { rows } = await dbPool.query(
    `SELECT id, purpose, embedding_dim
       FROM public.llm_connections
      WHERE id = $1::uuid
        AND workspace_id = $2::uuid
      LIMIT 1`,
    [connectionId.trim(), workspaceId]
  );
  if (rows.length === 0) {
    throw badRequest(`${fieldName} does not exist in this workspace.`, 'INVALID_LLM_CONNECTION');
  }
  if (expectedPurpose && rows[0].purpose !== expectedPurpose) {
    throw badRequest(
      `${fieldName} must reference a connection with purpose='${expectedPurpose}'.`,
      'INVALID_CONNECTION_PURPOSE'
    );
  }
  return rows[0];
}

async function resolveEmbeddingSelection(workspaceId, { embeddingModelId, embeddingDim, embeddingConnectionId }) {
  const modelId = String(embeddingModelId || '').trim();
  if (!modelId) {
    throw badRequest('embedding_model_id is required.', 'MISSING_EMBEDDING_MODEL');
  }

  const { rows: modelRows } = await dbPool.query(
    `SELECT id, display_name, dimensions, max_tokens, deployment_type,
            supports_matryoshka, matryoshka_dims, requires_remote_code
       FROM public.embedding_models
      WHERE id = $1
        AND is_enabled = TRUE
      LIMIT 1`,
    [modelId]
  );

  if (modelRows.length === 0) {
    throw badRequest(`Unknown or disabled embedding_model_id '${modelId}'.`, 'INVALID_EMBEDDING_MODEL');
  }
  const model = modelRows[0];

  let connRow = null;
  if (embeddingConnectionId) {
    connRow = await verifyWorkspaceConnection(
      workspaceId,
      embeddingConnectionId,
      'embedding',
      'embedding_connection_id'
    );
  }

  let resolvedDim;
  if (model.deployment_type === 'custom_api') {
    if (!connRow) {
      throw badRequest(
        'embedding_connection_id is required when using a custom_api embedding model.',
        'MISSING_EMBEDDING_CONNECTION'
      );
    }
    resolvedDim = Number(embeddingDim || connRow.embedding_dim || model.dimensions);
    if (!SUPPORTED_EMBEDDING_DIMS.has(resolvedDim)) {
      throw badRequest(
        `Unsupported embedding_dim ${resolvedDim}. Supported: ${[...SUPPORTED_EMBEDDING_DIMS].join(', ')}.`
      );
    }
  } else {
    const requestedDim = embeddingDim !== undefined && embeddingDim !== null
      ? Number(embeddingDim)
      : Number(model.dimensions);
    if (!SUPPORTED_EMBEDDING_DIMS.has(requestedDim)) {
      throw badRequest(
        `Unsupported embedding_dim ${requestedDim}. Supported: ${[...SUPPORTED_EMBEDDING_DIMS].join(', ')}.`
      );
    }
    if (requestedDim !== Number(model.dimensions)) {
      const allowedMatryoshka = Array.isArray(model.matryoshka_dims)
        ? model.matryoshka_dims.map(Number)
        : [];
      if (!model.supports_matryoshka || !allowedMatryoshka.includes(requestedDim)) {
        throw badRequest(
          `Model '${model.id}' does not support embedding_dim=${requestedDim} (default: ${model.dimensions}${
            allowedMatryoshka.length ? `, matryoshka: ${allowedMatryoshka.join(', ')}` : ''
          }).`,
          'INVALID_EMBEDDING_DIM'
        );
      }
    }
    resolvedDim = requestedDim;
  }

  return {
    model,
    embedding_model_id: model.id,
    embedding_dim: resolvedDim,
    embedding_connection_id: connRow ? connRow.id : null,
  };
}

const KB_SELECT_SQL = `
  SELECT
    kb.*,
    em.display_name AS embedding_model_display_name,
    em.max_tokens AS embedding_model_max_tokens,
    em.deployment_type AS embedding_deployment_type,
    em.provider AS embedding_provider,
    COALESCE(doc_stats.document_count, 0)::int AS document_count,
    COALESCE(doc_stats.ready_document_count, 0)::int AS ready_document_count,
    COALESCE(doc_stats.processing_document_count, 0)::int AS processing_document_count,
    COALESCE(doc_stats.error_document_count, 0)::int AS error_document_count,
    COALESCE(doc_stats.chunk_count, 0)::int AS chunk_count
  FROM public.knowledge_bases kb
  JOIN public.embedding_models em ON em.id = kb.embedding_model_id
  LEFT JOIN LATERAL (
    SELECT
      COUNT(*)::int AS document_count,
      COUNT(*) FILTER (WHERE d.status = 'ready')::int AS ready_document_count,
      COUNT(*) FILTER (WHERE d.status IN ('queued', 'extracting', 'chunking', 'embedding'))::int AS processing_document_count,
      COUNT(*) FILTER (WHERE d.status = 'error')::int AS error_document_count,
      COALESCE(SUM(d.chunk_count) FILTER (WHERE d.status = 'ready'), 0)::int AS chunk_count
    FROM public.kb_documents d
    WHERE d.kb_id = kb.id
      AND d.workspace_id = kb.workspace_id
  ) doc_stats ON TRUE
`;

export async function listWorkspaceKbs(workspaceId, { allowedKbIds = null } = {}) {
  const scopedIds = Array.isArray(allowedKbIds) ? allowedKbIds : null;
  const { rows } = await dbPool.query(
    `${KB_SELECT_SQL}
     WHERE kb.workspace_id = $1::uuid
       AND ($2::uuid[] IS NULL OR kb.id = ANY($2::uuid[]))
     ORDER BY kb.created_at DESC`,
    [workspaceId, scopedIds]
  );
  return { knowledge_bases: rows };
}

export async function createWorkspaceKb({
  workspaceId,
  body,
  workspaceRole = 'admin',
  userId = null,
  actor = {},
}) {
  const payload = isPlainObject(body) ? body : {};
  const name = typeof payload.name === 'string' ? payload.name.trim() : '';
  if (name.length < 2 || name.length > 100) {
    throw badRequest('Knowledge Base name must be between 2 and 100 characters.', 'INVALID_KB_NAME');
  }
  const description =
    typeof payload.description === 'string' ? payload.description.trim().slice(0, 1000) : '';

  const wsRes = await dbPool.query(
    `SELECT name, settings FROM public.workspaces WHERE id = $1::uuid LIMIT 1`,
    [workspaceId]
  );
  const wsSettings = wsRes.rows[0]?.settings || {};

  const defaultModelId =
    payload.embedding_model_id ||
    wsSettings.default_embedding_model_id ||
    process.env.DEFAULT_EMBEDDING_MODEL ||
    'intfloat/multilingual-e5-base';

  const embeddingSel = await resolveEmbeddingSelection(workspaceId, {
    embeddingModelId: defaultModelId,
    embeddingDim: payload.embedding_dim,
    embeddingConnectionId: payload.embedding_connection_id,
  });

  const defaultLlmId =
    payload.default_llm_connection_id !== undefined
      ? payload.default_llm_connection_id
      : wsSettings.default_llm_connection_id || null;
  const defaultLlmConn = await verifyWorkspaceConnection(
    workspaceId,
    defaultLlmId,
    'chat',
    'default_llm_connection_id'
  );

  const fallbackLlmConn = await verifyWorkspaceConnection(
    workspaceId,
    payload.fallback_llm_connection_id,
    'chat',
    'fallback_llm_connection_id'
  );

  const rawChunkSize = payload.chunk_size !== undefined ? payload.chunk_size : 512;
  const rawChunkOverlap = payload.chunk_overlap !== undefined ? payload.chunk_overlap : 64;
  const rawStrategy = payload.chunking_strategy || 'recursive';
  const chunkCfg = validateChunkConfig(rawChunkSize, rawChunkOverlap, rawStrategy);
  const chunkingConfig = mergeAndValidateChunkingConfig(
    DEFAULT_CHUNKING_CONFIG,
    payload.chunking_config
  );
  if (chunkingConfig.proposition_llm_connection_id) {
    await verifyWorkspaceConnection(
      workspaceId,
      chunkingConfig.proposition_llm_connection_id,
      'chat',
      'chunking_config.proposition_llm_connection_id'
    );
  }
  if (chunkingConfig.contextual_enrichment.llm_connection_id) {
    await verifyWorkspaceConnection(
      workspaceId,
      chunkingConfig.contextual_enrichment.llm_connection_id,
      'chat',
      'chunking_config.contextual_enrichment.llm_connection_id'
    );
  }

  const warnings = computeChunkSizeWarnings(
    chunkCfg.chunk_size,
    Number(embeddingSel.model.max_tokens),
    chunkCfg.chunking_strategy,
    chunkingConfig
  );

  const systemPrompt =
    payload.system_prompt !== undefined
      ? validateSystemPrompt(payload.system_prompt)
      : validateSystemPrompt(wsSettings.default_system_prompt || DEFAULT_SYSTEM_PROMPT);

  const basePromptConfig = {
    ...DEFAULT_PROMPT_CONFIG,
    company_name:
      typeof wsSettings.company_name === 'string' && wsSettings.company_name.trim()
        ? wsSettings.company_name.trim()
        : wsRes.rows[0]?.name || '',
  };
  const promptConfig = mergeAndValidatePromptConfig(basePromptConfig, payload.prompt_config);

  const retrievalConfig = mergeAndValidateRetrievalConfig(
    DEFAULT_RETRIEVAL_CONFIG,
    payload.retrieval_config
  );
  if (
    wsSettings.default_guardrail_preset === 'compliance' &&
    payload.retrieval_config?.nli_grounding_enabled === undefined
  ) {
    retrievalConfig.nli_grounding_enabled = true;
  }

  const generationConfig = mergeAndValidateGenerationConfig(
    DEFAULT_GENERATION_CONFIG,
    payload.generation_config
  );

  const presetGuardrails = buildGuardrailPresetDefaults(wsSettings.default_guardrail_preset);
  const guardrailConfig = mergeAndValidateGuardrailConfig(
    presetGuardrails,
    payload.guardrail_config
  );

  const processingConfig = mergeAndValidateProcessingConfig(
    DEFAULT_PROCESSING_CONFIG,
    payload.processing_config
  );

  let ingestionConfig = {};
  if (payload.ingestion_config !== undefined) {
    if (!['owner', 'admin'].includes(workspaceRole)) {
      const err = new Error(
        'Only workspace owners and admins can customize per-KB ingestion guardrails.'
      );
      err.status = 403;
      err.code = 'INGESTION_CONFIG_ADMIN_ONLY';
      throw err;
    }
    const platformLimits = await loadPlatformGuardrailLimits();
    const validatedIngestion = mergeAndValidateIngestionConfig(
      {},
      payload.ingestion_config,
      platformLimits
    );
    ingestionConfig = validatedIngestion.config;
    warnings.push(...validatedIngestion.warnings);
  }

  const inserted = await dbPool.query(
    `INSERT INTO public.knowledge_bases (
       workspace_id,
       name,
       description,
       embedding_model_id,
       embedding_dim,
       embedding_connection_id,
       default_llm_connection_id,
       fallback_llm_connection_id,
       chunk_size,
       chunk_overlap,
       chunking_strategy,
       chunking_config,
       retrieval_config,
       system_prompt,
       prompt_config,
       generation_config,
       guardrail_config,
       ingestion_config,
       processing_config
     )
     VALUES (
       $1::uuid, $2, $3, $4, $5, $6::uuid, $7::uuid, $8::uuid,
       $9, $10, $11, $12::jsonb, $13::jsonb, $14, $15::jsonb, $16::jsonb, $17::jsonb, $18::jsonb, $19::jsonb
     )
     RETURNING id`,
    [
      workspaceId,
      name,
      description,
      embeddingSel.embedding_model_id,
      embeddingSel.embedding_dim,
      embeddingSel.embedding_connection_id,
      defaultLlmConn ? defaultLlmConn.id : null,
      fallbackLlmConn ? fallbackLlmConn.id : null,
      chunkCfg.chunk_size,
      chunkCfg.chunk_overlap,
      chunkCfg.chunking_strategy,
      JSON.stringify(chunkingConfig),
      JSON.stringify(retrievalConfig),
      systemPrompt,
      JSON.stringify(promptConfig),
      JSON.stringify(generationConfig),
      JSON.stringify(guardrailConfig),
      JSON.stringify(ingestionConfig),
      JSON.stringify(processingConfig),
    ]
  );

  const fullRes = await dbPool.query(
    `${KB_SELECT_SQL}
     WHERE kb.id = $1::uuid AND kb.workspace_id = $2::uuid
     LIMIT 1`,
    [inserted.rows[0].id, workspaceId]
  );

  if (fullRes.rows[0]) {
    await recordKbConfigVersionSnapshot({
      workspaceId,
      kbId: inserted.rows[0].id,
      kbRow: fullRes.rows[0],
      changeSummary: 'Initial Knowledge Base configuration',
      userId,
    }).catch((snapErr) => {
      console.warn('[KB Versions] Failed to snapshot initial KB config:', snapErr?.message || snapErr);
    });
  }

  await recordWorkspaceAuditEvent({
    workspaceId,
    ...actor,
    action: 'kb.created',
    resourceType: 'knowledge_base',
    resourceId: inserted.rows[0].id,
    summary: `Created Knowledge Base ${name}`,
    diffMetadata: {
      name,
      embedding_model_id: embeddingSel.embedding_model_id,
      embedding_dim: embeddingSel.embedding_dim,
    },
  });

  return {
    knowledge_base: fullRes.rows[0],
    warnings,
  };
}

export async function getWorkspaceKb(workspaceId, rawKbId) {
  const kbId = String(rawKbId || '').trim();
  if (!isValidUuid(kbId)) {
    throw badRequest('Invalid knowledge base ID.', 'INVALID_KB_ID');
  }

  const { rows } = await dbPool.query(
    `${KB_SELECT_SQL}
     WHERE kb.id = $1::uuid AND kb.workspace_id = $2::uuid
     LIMIT 1`,
    [kbId, workspaceId]
  );

  if (rows.length === 0) {
    const err = new Error('Knowledge Base not found.');
    err.status = 404;
    err.code = 'KB_NOT_FOUND';
    throw err;
  }

  const kb = rows[0];
  const warnings = computeChunkSizeWarnings(
    Number(kb.chunk_size),
    Number(kb.embedding_model_max_tokens),
    kb.chunking_strategy,
    kb.chunking_config
  );
  const platformGuardrailLimits = await loadPlatformGuardrailLimits();

  return {
    knowledge_base: kb,
    warnings,
    platform_guardrail_limits: platformGuardrailLimits,
  };
}

export async function updateWorkspaceKb({
  workspaceId,
  kbId: rawKbId,
  body: rawBody,
  workspaceRole = 'admin',
  userId = null,
  actor = {},
}) {
  const kbId = String(rawKbId || '').trim();
  if (!isValidUuid(kbId)) {
    throw badRequest('Invalid knowledge base ID.', 'INVALID_KB_ID');
  }

  const body = isPlainObject(rawBody) ? rawBody : {};
  if (
    'embedding_model_id' in body ||
    'embedding_dim' in body ||
    'embedding_connection_id' in body
  ) {
    throw badRequest(
      'Embedding model and dimensions are immutable on an active KB. Use the reindex endpoint for zero-downtime model switching.',
      'USE_REINDEX_ENDPOINT'
    );
  }

  const existingRes = await dbPool.query(
    `SELECT kb.*, em.max_tokens AS embedding_model_max_tokens
       FROM public.knowledge_bases kb
       JOIN public.embedding_models em ON em.id = kb.embedding_model_id
      WHERE kb.id = $1::uuid AND kb.workspace_id = $2::uuid
      LIMIT 1`,
    [kbId, workspaceId]
  );
  if (existingRes.rows.length === 0) {
    const err = new Error('Knowledge Base not found.');
    err.status = 404;
    err.code = 'KB_NOT_FOUND';
    throw err;
  }
  const existing = existingRes.rows[0];

  const updates = [];
  const values = [];
  let idx = 1;

  if ('name' in body) {
    const trimmed = typeof body.name === 'string' ? body.name.trim() : '';
    if (trimmed.length < 2 || trimmed.length > 100) {
      throw badRequest('Knowledge Base name must be between 2 and 100 characters.', 'INVALID_KB_NAME');
    }
    updates.push(`name = $${idx++}`);
    values.push(trimmed);
  }

  if ('description' in body) {
    if (typeof body.description !== 'string') {
      throw badRequest('description must be a string.');
    }
    updates.push(`description = $${idx++}`);
    values.push(body.description.trim().slice(0, 1000));
  }

  let effectiveChunkSize = Number(existing.chunk_size);
  let effectiveStrategy = existing.chunking_strategy;
  let effectiveChunkingConfig = existing.chunking_config;
  if ('chunk_size' in body || 'chunk_overlap' in body || 'chunking_strategy' in body) {
    if (existing.status === 'reindexing') {
      const err = new Error('Cannot edit chunking settings while the Knowledge Base is re-indexing.');
      err.status = 409;
      err.code = 'KB_REINDEXING';
      throw err;
    }
    const chunkCfg = validateChunkConfig(
      'chunk_size' in body ? body.chunk_size : existing.chunk_size,
      'chunk_overlap' in body ? body.chunk_overlap : existing.chunk_overlap,
      'chunking_strategy' in body ? body.chunking_strategy : existing.chunking_strategy
    );
    effectiveChunkSize = chunkCfg.chunk_size;
    effectiveStrategy = chunkCfg.chunking_strategy;
    updates.push(`chunk_size = $${idx++}`);
    values.push(chunkCfg.chunk_size);
    updates.push(`chunk_overlap = $${idx++}`);
    values.push(chunkCfg.chunk_overlap);
    updates.push(`chunking_strategy = $${idx++}`);
    values.push(chunkCfg.chunking_strategy);
  }

  if ('chunking_config' in body) {
    if (existing.status === 'reindexing') {
      const err = new Error('Cannot edit chunking configuration while the Knowledge Base is re-indexing.');
      err.status = 409;
      err.code = 'KB_REINDEXING';
      throw err;
    }
    const merged = mergeAndValidateChunkingConfig(existing.chunking_config, body.chunking_config);
    if (merged.proposition_llm_connection_id) {
      await verifyWorkspaceConnection(
        workspaceId,
        merged.proposition_llm_connection_id,
        'chat',
        'chunking_config.proposition_llm_connection_id'
      );
    }
    if (merged.contextual_enrichment.llm_connection_id) {
      await verifyWorkspaceConnection(
        workspaceId,
        merged.contextual_enrichment.llm_connection_id,
        'chat',
        'chunking_config.contextual_enrichment.llm_connection_id'
      );
    }
    effectiveChunkingConfig = merged;
    updates.push(`chunking_config = $${idx++}::jsonb`);
    values.push(JSON.stringify(merged));
  }

  if ('default_llm_connection_id' in body) {
    const conn = await verifyWorkspaceConnection(
      workspaceId,
      body.default_llm_connection_id,
      'chat',
      'default_llm_connection_id'
    );
    updates.push(`default_llm_connection_id = $${idx++}::uuid`);
    values.push(conn ? conn.id : null);
  }

  if ('fallback_llm_connection_id' in body) {
    const conn = await verifyWorkspaceConnection(
      workspaceId,
      body.fallback_llm_connection_id,
      'chat',
      'fallback_llm_connection_id'
    );
    updates.push(`fallback_llm_connection_id = $${idx++}::uuid`);
    values.push(conn ? conn.id : null);
  }

  if ('system_prompt' in body) {
    const prompt = validateSystemPrompt(body.system_prompt);
    updates.push(`system_prompt = $${idx++}`);
    values.push(prompt);
  }

  if ('retrieval_config' in body) {
    const merged = mergeAndValidateRetrievalConfig(existing.retrieval_config, body.retrieval_config);
    updates.push(`retrieval_config = $${idx++}::jsonb`);
    values.push(JSON.stringify(merged));
  }

  if ('prompt_config' in body) {
    const merged = mergeAndValidatePromptConfig(existing.prompt_config, body.prompt_config);
    updates.push(`prompt_config = $${idx++}::jsonb`);
    values.push(JSON.stringify(merged));
  }

  if ('generation_config' in body) {
    const merged = mergeAndValidateGenerationConfig(existing.generation_config, body.generation_config);
    updates.push(`generation_config = $${idx++}::jsonb`);
    values.push(JSON.stringify(merged));
  }

  if ('guardrail_config' in body) {
    const merged = mergeAndValidateGuardrailConfig(existing.guardrail_config, body.guardrail_config);
    updates.push(`guardrail_config = $${idx++}::jsonb`);
    values.push(JSON.stringify(merged));
  }

  if ('processing_config' in body) {
    if (existing.status === 'reindexing') {
      const err = new Error('Cannot edit data processing settings while the Knowledge Base is re-indexing.');
      err.status = 409;
      err.code = 'KB_REINDEXING';
      throw err;
    }
    const merged = mergeAndValidateProcessingConfig(existing.processing_config, body.processing_config);
    updates.push(`processing_config = $${idx++}::jsonb`);
    values.push(JSON.stringify(merged));
  }

  const extraWarnings = [];
  let platformGuardrailLimits = null;
  if ('ingestion_config' in body) {
    if (!['owner', 'admin'].includes(workspaceRole)) {
      const err = new Error('Only workspace owners and admins can customize per-KB ingestion guardrails.');
      err.status = 403;
      err.code = 'INGESTION_CONFIG_ADMIN_ONLY';
      throw err;
    }
    platformGuardrailLimits = await loadPlatformGuardrailLimits();
    const validatedIngestion = mergeAndValidateIngestionConfig(
      existing.ingestion_config,
      body.ingestion_config,
      platformGuardrailLimits
    );
    updates.push(`ingestion_config = $${idx++}::jsonb`);
    values.push(JSON.stringify(validatedIngestion.config));
    extraWarnings.push(...validatedIngestion.warnings);
  }

  if (updates.length === 0) {
    throw badRequest('No valid updatable fields were supplied.', 'EMPTY_UPDATE');
  }

  values.push(kbId, workspaceId);

  const txClient = await dbPool.connect();
  let updatedRawRow = null;
  try {
    await txClient.query('BEGIN');
    const lockedRes = await txClient.query(
      'SELECT * FROM public.knowledge_bases WHERE id = $1::uuid AND workspace_id = $2::uuid FOR UPDATE',
      [kbId, workspaceId]
    );
    if (lockedRes.rows.length > 0) {
      await ensureBaselineKbSnapshot({
        workspaceId,
        kbId,
        kbRow: lockedRes.rows[0],
        userId,
        client: txClient,
      });
    }

    const updRes = await txClient.query(
      `UPDATE public.knowledge_bases
          SET ${updates.join(', ')},
              updated_at = NOW()
        WHERE id = $${idx++}::uuid
          AND workspace_id = $${idx}::uuid
        RETURNING *`,
      values
    );
    updatedRawRow = updRes.rows[0] || null;

    if (updatedRawRow) {
      const changedKeys = Object.keys(body).slice(0, 6).join(', ');
      await recordKbConfigVersionSnapshot({
        workspaceId,
        kbId,
        kbRow: updatedRawRow,
        changeSummary: changedKeys ? `Updated ${changedKeys}` : 'Updated KB configuration',
        userId,
        client: txClient,
      });
    }
    await txClient.query('COMMIT');
  } catch (txErr) {
    await txClient.query('ROLLBACK').catch(() => {});
    throw txErr;
  } finally {
    txClient.release();
  }

  const refreshed = await dbPool.query(
    `${KB_SELECT_SQL}
     WHERE kb.id = $1::uuid AND kb.workspace_id = $2::uuid
     LIMIT 1`,
    [kbId, workspaceId]
  );

  await recordWorkspaceAuditEvent({
    workspaceId,
    ...actor,
    action: 'kb.updated',
    resourceType: 'knowledge_base',
    resourceId: kbId,
    summary: `Updated Knowledge Base ${refreshed.rows[0]?.name || kbId}`,
    diffMetadata: { updated_fields: Object.keys(body) },
  });

  const warnings = [
    ...computeChunkSizeWarnings(
      effectiveChunkSize,
      Number(existing.embedding_model_max_tokens),
      effectiveStrategy,
      effectiveChunkingConfig
    ),
    ...extraWarnings,
  ];

  return {
    knowledge_base: refreshed.rows[0],
    warnings,
    ...(platformGuardrailLimits ? { platform_guardrail_limits: platformGuardrailLimits } : {}),
  };
}

export async function triggerWorkspaceKbReindex({
  workspaceId,
  kbId: rawKbId,
  body: rawBody,
  requestId,
  actor = {},
}) {
  const kbId = String(rawKbId || '').trim();
  if (!isValidUuid(kbId)) {
    throw badRequest('Invalid knowledge base ID.', 'INVALID_KB_ID');
  }

  const existingRes = await dbPool.query(
    `SELECT * FROM public.knowledge_bases
      WHERE id = $1::uuid AND workspace_id = $2::uuid
      LIMIT 1`,
    [kbId, workspaceId]
  );
  if (existingRes.rows.length === 0) {
    const err = new Error('Knowledge Base not found.');
    err.status = 404;
    err.code = 'KB_NOT_FOUND';
    throw err;
  }
  const existing = existingRes.rows[0];

  const body = isPlainObject(rawBody) ? rawBody : {};
  const nextModelId = body.embedding_model_id || existing.embedding_model_id;
  const isModelChanged =
    Boolean(body.embedding_model_id) && body.embedding_model_id !== existing.embedding_model_id;
  const embeddingSel = await resolveEmbeddingSelection(workspaceId, {
    embeddingModelId: nextModelId,
    embeddingDim:
      body.embedding_dim !== undefined
        ? body.embedding_dim
        : isModelChanged
          ? undefined
          : existing.embedding_dim,
    embeddingConnectionId:
      'embedding_connection_id' in body
        ? body.embedding_connection_id
        : isModelChanged
          ? null
          : existing.embedding_connection_id,
  });

  const chunkCfg = validateChunkConfig(
    body.chunk_size !== undefined ? body.chunk_size : existing.chunk_size,
    body.chunk_overlap !== undefined ? body.chunk_overlap : existing.chunk_overlap,
    body.chunking_strategy || existing.chunking_strategy
  );
  const nextChunkingConfig = mergeAndValidateChunkingConfig(
    existing.chunking_config,
    body.chunking_config
  );
  if (nextChunkingConfig.proposition_llm_connection_id) {
    await verifyWorkspaceConnection(
      workspaceId,
      nextChunkingConfig.proposition_llm_connection_id,
      'chat',
      'chunking_config.proposition_llm_connection_id'
    );
  }
  if (nextChunkingConfig.contextual_enrichment.llm_connection_id) {
    await verifyWorkspaceConnection(
      workspaceId,
      nextChunkingConfig.contextual_enrichment.llm_connection_id,
      'chat',
      'chunking_config.contextual_enrichment.llm_connection_id'
    );
  }

  const rawReparse =
    body.reparse !== undefined ? String(body.reparse).trim().toLowerCase() : 'none';
  if (!['none', 'ocr_only', 'all'].includes(rawReparse)) {
    throw badRequest(
      "Invalid reparse mode. Expected one of: 'none', 'ocr_only', 'all'.",
      'INVALID_REPARSE_MODE'
    );
  }

  const warnings = computeChunkSizeWarnings(
    chunkCfg.chunk_size,
    Number(embeddingSel.model.max_tokens),
    chunkCfg.chunking_strategy,
    nextChunkingConfig
  );

  const client = await dbPool.connect();
  let jobId;
  let targetVersion;
  try {
    await client.query('BEGIN');
    const casRes = await client.query(
      `UPDATE public.knowledge_bases
          SET status = 'reindexing',
              reindex_progress = 0,
              last_reindex_error = NULL,
              updated_at = NOW()
        WHERE id = $1::uuid
          AND workspace_id = $2::uuid
          AND status = 'ready'
        RETURNING active_index_version`,
      [kbId, workspaceId]
    );
    if (casRes.rows.length === 0) {
      await client.query('ROLLBACK');
      const err = new Error('A re-index job is already in progress for this Knowledge Base.');
      err.status = 409;
      err.code = 'REINDEX_ALREADY_IN_PROGRESS';
      throw err;
    }

    targetVersion = Number(casRes.rows[0].active_index_version) + 1;
    const jobPayload = {
      target_version: targetVersion,
      embedding_model_id: embeddingSel.embedding_model_id,
      embedding_dim: embeddingSel.embedding_dim,
      embedding_connection_id: embeddingSel.embedding_connection_id,
      chunk_size: chunkCfg.chunk_size,
      chunk_overlap: chunkCfg.chunk_overlap,
      chunking_strategy: chunkCfg.chunking_strategy,
      chunking_config: nextChunkingConfig,
      reparse: rawReparse,
    };

    const jobRes = await client.query(
      `INSERT INTO public.ingestion_jobs (
         workspace_id, kb_id, job_type, payload, status
       )
       VALUES ($1::uuid, $2::uuid, 'reindex_kb', $3::jsonb, 'queued')
       RETURNING id`,
      [workspaceId, kbId, JSON.stringify(jobPayload)]
    );
    jobId = jobRes.rows[0].id;
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  nudgeIngestionWorker(requestId);

  await recordWorkspaceAuditEvent({
    workspaceId,
    ...actor,
    action: 'kb.reindex_started',
    resourceType: 'knowledge_base',
    resourceId: kbId,
    summary: `Started re-indexing KB ${kbId} to version ${targetVersion}`,
    diffMetadata: {
      target_version: targetVersion,
      reparse: rawReparse,
      job_id: jobId,
    },
  });

  return {
    job_id: jobId,
    kb_id: kbId,
    target_version: targetVersion,
    reparse: rawReparse,
    status: 'reindexing',
    warnings,
  };
}

export async function deleteWorkspaceKb({
  workspaceId,
  kbId: rawKbId,
  requestId,
  actor = {},
}) {
  const kbId = String(rawKbId || '').trim();
  if (!isValidUuid(kbId)) {
    throw badRequest('Invalid knowledge base ID.', 'INVALID_KB_ID');
  }

  const checkRes = await dbPool.query(
    `SELECT id, status FROM public.knowledge_bases
      WHERE id = $1::uuid AND workspace_id = $2::uuid
      LIMIT 1`,
    [kbId, workspaceId]
  );
  if (checkRes.rows.length === 0) {
    const err = new Error('Knowledge Base not found.');
    err.status = 404;
    err.code = 'KB_NOT_FOUND';
    throw err;
  }

  const cleanup = await purgeKnowledgeBaseStorageBlobs(workspaceId, kbId);
  if (cleanup.errors.length > 0) {
    console.warn(`[KBs] Storage cleanup warnings for KB ${kbId}:`, cleanup.errors);
  }

  await dbPool.query(
    `DELETE FROM public.knowledge_bases
      WHERE id = $1::uuid AND workspace_id = $2::uuid`,
    [kbId, workspaceId]
  );

  await cancelIngestionJobs({
    workspaceId,
    kbId,
    requestId,
  });

  await recordWorkspaceAuditEvent({
    workspaceId,
    ...actor,
    action: 'kb.deleted',
    resourceType: 'knowledge_base',
    resourceId: kbId,
    summary: `Deleted Knowledge Base ${kbId}`,
    diffMetadata: { deleted_storage_files: cleanup.deletedPaths },
  });

  return {
    deleted: true,
    id: kbId,
    deleted_storage_files: cleanup.deletedPaths,
  };
}

// GET /api/kbs: List all Knowledge Bases in the active workspace
router.get('/', requireAuth, requireWorkspaceRole(null), async (req, res, next) => {
  try {
    const out = await listWorkspaceKbs(req.workspaceId);
    return res.json(out);
  } catch (err) {
    return next(err);
  }
});

// POST /api/kbs: Create a Knowledge Base (inherits workspace AI defaults)
router.post(
  '/',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin', 'editor']),
  async (req, res, next) => {
    try {
      const out = await createWorkspaceKb({
        workspaceId: req.workspaceId,
        body: req.body,
        workspaceRole: req.workspaceRole,
        userId: req.user?.id || null,
        actor: extractAuditActor(req),
      });
      return res.status(201).json(out);
    } catch (err) {
      return next(err);
    }
  }
);

// GET /api/kbs/:kbId: Fetch single Knowledge Base with live counts & warnings
router.get('/:kbId', requireAuth, requireWorkspaceRole(null), async (req, res, next) => {
  try {
    const out = await getWorkspaceKb(req.workspaceId, req.params.kbId);
    return res.json(out);
  } catch (err) {
    return next(err);
  }
});

// PATCH /api/kbs/:kbId: Update KB settings (validates configs & max_tokens)
router.patch(
  '/:kbId',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin', 'editor']),
  async (req, res, next) => {
    try {
      const out = await updateWorkspaceKb({
        workspaceId: req.workspaceId,
        kbId: req.params.kbId,
        body: req.body,
        workspaceRole: req.workspaceRole,
        userId: req.user?.id || null,
        actor: extractAuditActor(req),
      });
      return res.json(out);
    } catch (err) {
      return next(err);
    }
  }
);

// POST /api/kbs/:kbId/reindex: Atomic CAS zero-downtime KB re-indexing trigger
router.post(
  '/:kbId/reindex',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin', 'editor']),
  enforceUsageRestriction,
  reindexRateLimiter,
  async (req, res, next) => {
    try {
      const out = await triggerWorkspaceKbReindex({
        workspaceId: req.workspaceId,
        kbId: req.params.kbId,
        body: req.body,
        requestId: req.requestId,
        actor: extractAuditActor(req),
      });
      return res.status(202).json(out);
    } catch (err) {
      return next(err);
    }
  }
);

// DELETE /api/kbs/:kbId: Purge private Storage blobs BEFORE DB cascade delete
router.delete(
  '/:kbId',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin', 'editor']),
  async (req, res, next) => {
    try {
      const out = await deleteWorkspaceKb({
        workspaceId: req.workspaceId,
        kbId: req.params.kbId,
        requestId: req.requestId,
        actor: extractAuditActor(req),
      });
      return res.json(out);
    } catch (err) {
      return next(err);
    }
  }
);

export default router;
