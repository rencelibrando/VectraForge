/**
 * Shared Knowledge Base, Workspace Defaults, and Content Profile configuration
 * validators and defaults (12-Factor & SRP).
 */

import { isValidUuid } from '../middleware/workspaceAuth.js';
import { dbPool } from './db.js';
import { validateMetadataFilterDsl } from '../utils/metadataFilterDsl.js';

const parsedMaxPromptChars = Number.parseInt(process.env.MAX_SYSTEM_PROMPT_CHARS || '64000', 10);
export const MAX_SYSTEM_PROMPT_CHARS =
  Number.isInteger(parsedMaxPromptChars) && parsedMaxPromptChars >= 8000 && parsedMaxPromptChars <= 200000
    ? parsedMaxPromptChars
    : 64000;

export const INHERITANCE_SECTIONS = Object.freeze([
  'llm',
  'prompt',
  'retrieval',
  'generation',
  'guardrails',
  'processing',
]);

export const DEFAULT_CONFIG_INHERITANCE = Object.freeze({
  llm: 'override',
  prompt: 'override',
  retrieval: 'override',
  generation: 'override',
  guardrails: 'override',
  processing: 'override',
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

export const RERANKER_TYPES = new Set(['none', 'cohere', 'jina', 'cross-encoder']);
export const PROMPT_TONES = new Set(['professional', 'friendly', 'concise', 'technical', 'formal']);
export const OUTPUT_FORMATS = new Set(['markdown', 'bullet_points', 'plain_text']);
export const CITATION_STYLES = new Set(['inline_brackets', 'footnotes', 'source_list_only', 'hidden']);
export const PII_ENTITIES = new Set(['email', 'phone', 'credit_card', 'ssn_id']);
export const NLI_ON_FAIL_ACTIONS = new Set(['warn', 'replace_with_fallback']);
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

export const DEFAULT_SYSTEM_PROMPT =
  "You are a helpful, accurate AI knowledge assistant for {{company_name}}. Answer the user's question using ONLY the provided knowledge base excerpts, and cite the source document names clearly.";

export const DEFAULT_QUERY_REWRITE_CONFIG = Object.freeze({
  enabled: false,
  multi_query_count: 1,
  llm_connection_id: null,
});

export const DEFAULT_SEMANTIC_CACHE_CONFIG = Object.freeze({
  enabled: false,
  similarity_threshold: 0.96,
  ttl_seconds: 3600,
  cache_multi_turn: false,
});

export const DEFAULT_EXACT_MATCH_CONFIG = Object.freeze({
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

export const DEFAULT_COMPANION_GRAPH_CONFIG = Object.freeze({
  enabled: false,
  id_metadata_keys: ['identifier', 'article_id', 'code'],
  link_metadata_key: 'related_ids',
  edges: {},
  seed_top_n: 4,
  max_companions: 4,
});

export const DEFAULT_RETRIEVAL_CONFIG = Object.freeze({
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

export const DEFAULT_PROMPT_CONFIG = Object.freeze({
  assistant_name: 'Knowledge Assistant',
  company_name: '',
  tone: 'professional',
  output_format: 'markdown',
  response_language: 'match_user',
  citation_style: 'inline_brackets',
  disclaimer_text: '',
  starter_prompts: [],
});

export const DEFAULT_GENERATION_CONFIG = Object.freeze({
  temperature: 0.2,
  max_tokens: 2048,
  top_p: 1.0,
  memory_enabled: true,
  memory_max_turns: 10,
});

export const DEFAULT_GUARDRAIL_CONFIG = Object.freeze({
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

export function badRequest(message, code = 'VALIDATION_ERROR') {
  const err = new Error(message);
  err.status = 400;
  err.code = code;
  return err;
}

export function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

export function assertFiniteNumber(val, field, { min, max, integer = false }) {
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

export function assertStringArray(val, field, { maxItems = 50, maxItemLen = 120 } = {}) {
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
  if (trimmed.length < 10 || trimmed.length > MAX_SYSTEM_PROMPT_CHARS) {
    throw badRequest(
      `system_prompt must be between 10 and ${MAX_SYSTEM_PROMPT_CHARS.toLocaleString('en-US')} characters.`
    );
  }
  return trimmed;
}

export function mergeAndValidateConfigInheritance(current, patch) {
  const base = {
    ...DEFAULT_CONFIG_INHERITANCE,
    ...(isPlainObject(current) ? current : {}),
  };
  for (const key of INHERITANCE_SECTIONS) {
    if (base[key] !== 'inherit' && base[key] !== 'override') {
      base[key] = 'override';
    }
  }
  if (patch === undefined) return base;
  if (!isPlainObject(patch)) {
    throw badRequest('config_inheritance must be a JSON object.', 'INVALID_CONFIG_INHERITANCE');
  }
  const next = { ...base };
  for (const [key, val] of Object.entries(patch)) {
    if (!INHERITANCE_SECTIONS.includes(key)) {
      throw badRequest(
        `Unknown config_inheritance section '${key}'. Allowed: ${INHERITANCE_SECTIONS.join(', ')}.`,
        'INVALID_CONFIG_INHERITANCE'
      );
    }
    const mode = String(val || '').trim().toLowerCase();
    if (mode !== 'inherit' && mode !== 'override') {
      throw badRequest(
        `config_inheritance.${key} must be 'inherit' or 'override'.`,
        'INVALID_CONFIG_INHERITANCE'
      );
    }
    next[key] = mode;
  }
  return next;
}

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

export function buildGuardrailPresetDefaults(preset) {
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
