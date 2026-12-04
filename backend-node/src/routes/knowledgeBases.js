import express from 'express';
import { requireAuth } from '../middleware/auth.js';
import { isValidUuid, requireWorkspaceRole } from '../middleware/workspaceAuth.js';
import { dbPool } from '../services/db.js';
import { createInternalRateLimiter } from '../services/rateLimitStore.js';
import { purgeKnowledgeBaseStorageBlobs } from '../services/workspaceCleanup.js';
import { nudgeIngestionWorker } from '../utils/ragClient.js';

const router = express.Router();

const reindexRateLimiter = createInternalRateLimiter({
  routeKey: 'kb-reindex',
  limitRpm: Number.parseInt(process.env.API_RATE_LIMIT_REINDEX_RPM || '10', 10) || 10,
});

export const SUPPORTED_EMBEDDING_DIMS = new Set([384, 512, 768, 1024, 1536, 3072]);
export const CHUNKING_STRATEGIES = new Set(['recursive', 'heading', 'sentence', 'fixed_words']);
const RERANKER_TYPES = new Set(['none', 'cohere', 'jina', 'cross-encoder']);
const PROMPT_TONES = new Set(['professional', 'friendly', 'concise', 'technical', 'formal']);
const OUTPUT_FORMATS = new Set(['markdown', 'bullet_points', 'plain_text']);
const CITATION_STYLES = new Set(['inline_brackets', 'footnotes', 'source_list_only', 'hidden']);
const PII_ENTITIES = new Set(['email', 'phone', 'credit_card', 'ssn_id']);
const NLI_ON_FAIL_ACTIONS = new Set(['warn', 'replace_with_fallback']);

const DEFAULT_SYSTEM_PROMPT =
  "You are a helpful, accurate AI knowledge assistant for {{company_name}}. Answer the user's question using ONLY the provided knowledge base excerpts, and cite the source document names clearly.";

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

export function computeChunkSizeWarnings(chunkSize, modelMaxTokens) {
  const warnings = [];
  if (modelMaxTokens && chunkSize > modelMaxTokens) {
    const recommended = Math.max(100, Math.min(512, modelMaxTokens - 32));
    warnings.push({
      code: 'CHUNK_SIZE_EXCEEDS_MODEL_MAX_TOKENS',
      message: `chunk_size (${chunkSize} tokens) exceeds embedding model max_tokens (${modelMaxTokens}). Chunks longer than ${modelMaxTokens} tokens will be truncated by the embedder; recommended chunk_size <= ${recommended}.`,
      recommended_chunk_size: recommended,
      model_max_tokens: modelMaxTokens,
    });
  }
  return warnings;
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

export function mergeAndValidateRetrievalConfig(current, patch) {
  if (patch === undefined) return current;
  if (!isPlainObject(patch)) {
    throw badRequest('retrieval_config must be a JSON object.');
  }
  const next = { ...DEFAULT_RETRIEVAL_CONFIG, ...(current || {}) };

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
      max: 2,
    });
  }
  if ('fts_weight' in patch) {
    next.fts_weight = assertFiniteNumber(patch.fts_weight, 'retrieval_config.fts_weight', {
      min: 0,
      max: 2,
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
    if (patch.default_metadata_filter === null) {
      next.default_metadata_filter = null;
    } else if (isPlainObject(patch.default_metadata_filter)) {
      next.default_metadata_filter = patch.default_metadata_filter;
    } else {
      throw badRequest('retrieval_config.default_metadata_filter must be a JSON object or null.');
    }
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

async function verifyWorkspaceConnection(workspaceId, connectionId, expectedPurpose, fieldName) {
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

// GET /api/kbs: List all Knowledge Bases in the active workspace
router.get('/', requireAuth, requireWorkspaceRole(null), async (req, res, next) => {
  try {
    const { rows } = await dbPool.query(
      `${KB_SELECT_SQL}
       WHERE kb.workspace_id = $1::uuid
       ORDER BY kb.created_at DESC`,
      [req.workspaceId]
    );
    return res.json({ knowledge_bases: rows });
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
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      if (name.length < 2 || name.length > 100) {
        return res.status(400).json({
          error: 'Knowledge Base name must be between 2 and 100 characters.',
          code: 'INVALID_KB_NAME',
        });
      }
      const description =
        typeof req.body?.description === 'string'
          ? req.body.description.trim().slice(0, 1000)
          : '';

      // Load workspace AI defaults to inherit when omitted
      const wsRes = await dbPool.query(
        `SELECT name, settings FROM public.workspaces WHERE id = $1::uuid LIMIT 1`,
        [req.workspaceId]
      );
      const wsSettings = wsRes.rows[0]?.settings || {};

      const defaultModelId =
        req.body?.embedding_model_id ||
        wsSettings.default_embedding_model_id ||
        process.env.DEFAULT_EMBEDDING_MODEL ||
        'intfloat/multilingual-e5-base';

      const embeddingSel = await resolveEmbeddingSelection(req.workspaceId, {
        embeddingModelId: defaultModelId,
        embeddingDim: req.body?.embedding_dim,
        embeddingConnectionId: req.body?.embedding_connection_id,
      });

      const defaultLlmId =
        req.body?.default_llm_connection_id !== undefined
          ? req.body.default_llm_connection_id
          : wsSettings.default_llm_connection_id || null;
      const defaultLlmConn = await verifyWorkspaceConnection(
        req.workspaceId,
        defaultLlmId,
        'chat',
        'default_llm_connection_id'
      );

      const fallbackLlmConn = await verifyWorkspaceConnection(
        req.workspaceId,
        req.body?.fallback_llm_connection_id,
        'chat',
        'fallback_llm_connection_id'
      );

      const rawChunkSize =
        req.body?.chunk_size !== undefined ? req.body.chunk_size : 512;
      const rawChunkOverlap =
        req.body?.chunk_overlap !== undefined ? req.body.chunk_overlap : 64;
      const rawStrategy = req.body?.chunking_strategy || 'recursive';
      const chunkCfg = validateChunkConfig(rawChunkSize, rawChunkOverlap, rawStrategy);

      const warnings = computeChunkSizeWarnings(
        chunkCfg.chunk_size,
        Number(embeddingSel.model.max_tokens)
      );

      const systemPrompt =
        req.body?.system_prompt !== undefined
          ? validateSystemPrompt(req.body.system_prompt)
          : validateSystemPrompt(wsSettings.default_system_prompt || DEFAULT_SYSTEM_PROMPT);

      const basePromptConfig = {
        ...DEFAULT_PROMPT_CONFIG,
        company_name:
          typeof wsSettings.company_name === 'string' && wsSettings.company_name.trim()
            ? wsSettings.company_name.trim()
            : wsRes.rows[0]?.name || '',
      };
      const promptConfig = mergeAndValidatePromptConfig(
        basePromptConfig,
        req.body?.prompt_config
      );

      const retrievalConfig = mergeAndValidateRetrievalConfig(
        DEFAULT_RETRIEVAL_CONFIG,
        req.body?.retrieval_config
      );
      if (
        wsSettings.default_guardrail_preset === 'compliance' &&
        req.body?.retrieval_config?.nli_grounding_enabled === undefined
      ) {
        retrievalConfig.nli_grounding_enabled = true;
      }

      const generationConfig = mergeAndValidateGenerationConfig(
        DEFAULT_GENERATION_CONFIG,
        req.body?.generation_config
      );

      const presetGuardrails = buildGuardrailPresetDefaults(
        wsSettings.default_guardrail_preset
      );
      const guardrailConfig = mergeAndValidateGuardrailConfig(
        presetGuardrails,
        req.body?.guardrail_config
      );

      let ingestionConfig = {};
      if (req.body?.ingestion_config !== undefined) {
        if (!['owner', 'admin'].includes(req.workspaceRole)) {
          return res.status(403).json({
            error: 'Only workspace owners and admins can customize per-KB ingestion guardrails.',
            code: 'INGESTION_CONFIG_ADMIN_ONLY',
          });
        }
        const platformLimits = await loadPlatformGuardrailLimits();
        const validatedIngestion = mergeAndValidateIngestionConfig(
          {},
          req.body.ingestion_config,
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
           retrieval_config,
           system_prompt,
           prompt_config,
           generation_config,
           guardrail_config,
           ingestion_config
         )
         VALUES (
           $1::uuid, $2, $3, $4, $5, $6::uuid, $7::uuid, $8::uuid,
           $9, $10, $11, $12::jsonb, $13, $14::jsonb, $15::jsonb, $16::jsonb, $17::jsonb
         )
         RETURNING id`,
        [
          req.workspaceId,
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
          JSON.stringify(retrievalConfig),
          systemPrompt,
          JSON.stringify(promptConfig),
          JSON.stringify(generationConfig),
          JSON.stringify(guardrailConfig),
          JSON.stringify(ingestionConfig),
        ]
      );

      const fullRes = await dbPool.query(
        `${KB_SELECT_SQL}
         WHERE kb.id = $1::uuid AND kb.workspace_id = $2::uuid
         LIMIT 1`,
        [inserted.rows[0].id, req.workspaceId]
      );

      return res.status(201).json({
        knowledge_base: fullRes.rows[0],
        warnings,
      });
    } catch (err) {
      return next(err);
    }
  }
);

// GET /api/kbs/:kbId: Fetch single Knowledge Base with live counts & warnings
router.get('/:kbId', requireAuth, requireWorkspaceRole(null), async (req, res, next) => {
  try {
    const kbId = String(req.params.kbId || '').trim();
    if (!isValidUuid(kbId)) {
      return res.status(400).json({ error: 'Invalid knowledge base ID.', code: 'INVALID_KB_ID' });
    }

    const { rows } = await dbPool.query(
      `${KB_SELECT_SQL}
       WHERE kb.id = $1::uuid AND kb.workspace_id = $2::uuid
       LIMIT 1`,
      [kbId, req.workspaceId]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Knowledge Base not found.', code: 'KB_NOT_FOUND' });
    }

    const kb = rows[0];
    const warnings = computeChunkSizeWarnings(
      Number(kb.chunk_size),
      Number(kb.embedding_model_max_tokens)
    );
    const platformGuardrailLimits = await loadPlatformGuardrailLimits();

    return res.json({
      knowledge_base: kb,
      warnings,
      platform_guardrail_limits: platformGuardrailLimits,
    });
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
      const kbId = String(req.params.kbId || '').trim();
      if (!isValidUuid(kbId)) {
        return res.status(400).json({ error: 'Invalid knowledge base ID.', code: 'INVALID_KB_ID' });
      }

      if (
        'embedding_model_id' in (req.body || {}) ||
        'embedding_dim' in (req.body || {}) ||
        'embedding_connection_id' in (req.body || {})
      ) {
        return res.status(400).json({
          error:
            'Embedding model and dimensions are immutable on an active KB. Use POST /api/kbs/:kbId/reindex for zero-downtime model switching.',
          code: 'USE_REINDEX_ENDPOINT',
        });
      }

      const existingRes = await dbPool.query(
        `SELECT kb.*, em.max_tokens AS embedding_model_max_tokens
           FROM public.knowledge_bases kb
           JOIN public.embedding_models em ON em.id = kb.embedding_model_id
          WHERE kb.id = $1::uuid AND kb.workspace_id = $2::uuid
          LIMIT 1`,
        [kbId, req.workspaceId]
      );
      if (existingRes.rows.length === 0) {
        return res.status(404).json({ error: 'Knowledge Base not found.', code: 'KB_NOT_FOUND' });
      }
      const existing = existingRes.rows[0];

      const body = req.body || {};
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
      if (
        'chunk_size' in body ||
        'chunk_overlap' in body ||
        'chunking_strategy' in body
      ) {
        if (existing.status === 'reindexing') {
          return res.status(409).json({
            error: 'Cannot edit chunking settings while the Knowledge Base is re-indexing.',
            code: 'KB_REINDEXING',
          });
        }
        const chunkCfg = validateChunkConfig(
          'chunk_size' in body ? body.chunk_size : existing.chunk_size,
          'chunk_overlap' in body ? body.chunk_overlap : existing.chunk_overlap,
          'chunking_strategy' in body ? body.chunking_strategy : existing.chunking_strategy
        );
        effectiveChunkSize = chunkCfg.chunk_size;
        updates.push(`chunk_size = $${idx++}`);
        values.push(chunkCfg.chunk_size);
        updates.push(`chunk_overlap = $${idx++}`);
        values.push(chunkCfg.chunk_overlap);
        updates.push(`chunking_strategy = $${idx++}`);
        values.push(chunkCfg.chunking_strategy);
      }

      if ('default_llm_connection_id' in body) {
        const conn = await verifyWorkspaceConnection(
          req.workspaceId,
          body.default_llm_connection_id,
          'chat',
          'default_llm_connection_id'
        );
        updates.push(`default_llm_connection_id = $${idx++}::uuid`);
        values.push(conn ? conn.id : null);
      }

      if ('fallback_llm_connection_id' in body) {
        const conn = await verifyWorkspaceConnection(
          req.workspaceId,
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
        const merged = mergeAndValidateRetrievalConfig(
          existing.retrieval_config,
          body.retrieval_config
        );
        updates.push(`retrieval_config = $${idx++}::jsonb`);
        values.push(JSON.stringify(merged));
      }

      if ('prompt_config' in body) {
        const merged = mergeAndValidatePromptConfig(
          existing.prompt_config,
          body.prompt_config
        );
        updates.push(`prompt_config = $${idx++}::jsonb`);
        values.push(JSON.stringify(merged));
      }

      if ('generation_config' in body) {
        const merged = mergeAndValidateGenerationConfig(
          existing.generation_config,
          body.generation_config
        );
        updates.push(`generation_config = $${idx++}::jsonb`);
        values.push(JSON.stringify(merged));
      }

      if ('guardrail_config' in body) {
        const merged = mergeAndValidateGuardrailConfig(
          existing.guardrail_config,
          body.guardrail_config
        );
        updates.push(`guardrail_config = $${idx++}::jsonb`);
        values.push(JSON.stringify(merged));
      }

      const extraWarnings = [];
      let platformGuardrailLimits = null;
      if ('ingestion_config' in body) {
        if (!['owner', 'admin'].includes(req.workspaceRole)) {
          return res.status(403).json({
            error: 'Only workspace owners and admins can customize per-KB ingestion guardrails.',
            code: 'INGESTION_CONFIG_ADMIN_ONLY',
          });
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
        return res.status(400).json({
          error: 'No valid updatable fields were supplied.',
          code: 'EMPTY_UPDATE',
        });
      }

      values.push(kbId, req.workspaceId);

      await dbPool.query(
        `UPDATE public.knowledge_bases
            SET ${updates.join(', ')},
                updated_at = NOW()
          WHERE id = $${idx++}::uuid
            AND workspace_id = $${idx}::uuid`,
        values
      );

      const refreshed = await dbPool.query(
        `${KB_SELECT_SQL}
         WHERE kb.id = $1::uuid AND kb.workspace_id = $2::uuid
         LIMIT 1`,
        [kbId, req.workspaceId]
      );

      const warnings = [
        ...computeChunkSizeWarnings(
          effectiveChunkSize,
          Number(existing.embedding_model_max_tokens)
        ),
        ...extraWarnings,
      ];

      return res.json({
        knowledge_base: refreshed.rows[0],
        warnings,
        ...(platformGuardrailLimits ? { platform_guardrail_limits: platformGuardrailLimits } : {}),
      });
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
  reindexRateLimiter,
  async (req, res, next) => {
    try {
      const kbId = String(req.params.kbId || '').trim();
      if (!isValidUuid(kbId)) {
        return res.status(400).json({ error: 'Invalid knowledge base ID.', code: 'INVALID_KB_ID' });
      }

      const existingRes = await dbPool.query(
        `SELECT * FROM public.knowledge_bases
          WHERE id = $1::uuid AND workspace_id = $2::uuid
          LIMIT 1`,
        [kbId, req.workspaceId]
      );
      if (existingRes.rows.length === 0) {
        return res.status(404).json({ error: 'Knowledge Base not found.', code: 'KB_NOT_FOUND' });
      }
      const existing = existingRes.rows[0];

      const body = req.body || {};
      const nextModelId = body.embedding_model_id || existing.embedding_model_id;
      const isModelChanged =
        Boolean(body.embedding_model_id) && body.embedding_model_id !== existing.embedding_model_id;
      const embeddingSel = await resolveEmbeddingSelection(req.workspaceId, {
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

      const rawReparse =
        body.reparse !== undefined ? String(body.reparse).trim().toLowerCase() : 'none';
      if (!['none', 'ocr_only', 'all'].includes(rawReparse)) {
        return res.status(400).json({
          error: "Invalid reparse mode. Expected one of: 'none', 'ocr_only', 'all'.",
          code: 'INVALID_REPARSE_MODE',
        });
      }

      const warnings = computeChunkSizeWarnings(
        chunkCfg.chunk_size,
        Number(embeddingSel.model.max_tokens)
      );

      const client = await dbPool.connect();
      let jobId;
      let targetVersion;
      try {
        await client.query('BEGIN');
        // Atomic CAS prevents concurrent duplicate re-index jobs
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
          [kbId, req.workspaceId]
        );
        if (casRes.rows.length === 0) {
          await client.query('ROLLBACK');
          return res.status(409).json({
            error: 'A re-index job is already in progress for this Knowledge Base.',
            code: 'REINDEX_ALREADY_IN_PROGRESS',
          });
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
          reparse: rawReparse,
        };

        const jobRes = await client.query(
          `INSERT INTO public.ingestion_jobs (
             workspace_id, kb_id, job_type, payload, status
           )
           VALUES ($1::uuid, $2::uuid, 'reindex_kb', $3::jsonb, 'queued')
           RETURNING id`,
          [req.workspaceId, kbId, JSON.stringify(jobPayload)]
        );
        jobId = jobRes.rows[0].id;
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }

      // Best-effort nudge so worker picks up immediately
      nudgeIngestionWorker(req.requestId);

      return res.status(202).json({
        job_id: jobId,
        kb_id: kbId,
        target_version: targetVersion,
        reparse: rawReparse,
        status: 'reindexing',
        warnings,
      });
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
      const kbId = String(req.params.kbId || '').trim();
      if (!isValidUuid(kbId)) {
        return res.status(400).json({ error: 'Invalid knowledge base ID.', code: 'INVALID_KB_ID' });
      }

      const checkRes = await dbPool.query(
        `SELECT id, status FROM public.knowledge_bases
          WHERE id = $1::uuid AND workspace_id = $2::uuid
          LIMIT 1`,
        [kbId, req.workspaceId]
      );
      if (checkRes.rows.length === 0) {
        return res.status(404).json({ error: 'Knowledge Base not found.', code: 'KB_NOT_FOUND' });
      }

      const cleanup = await purgeKnowledgeBaseStorageBlobs(req.workspaceId, kbId);
      if (cleanup.errors.length > 0) {
        console.warn(`[KBs] Storage cleanup warnings for KB ${kbId}:`, cleanup.errors);
      }

      await dbPool.query(
        `DELETE FROM public.knowledge_bases
          WHERE id = $1::uuid AND workspace_id = $2::uuid`,
        [kbId, req.workspaceId]
      );

      return res.json({
        deleted: true,
        id: kbId,
        deleted_storage_files: cleanup.deletedPaths,
      });
    } catch (err) {
      return next(err);
    }
  }
);

export default router;
