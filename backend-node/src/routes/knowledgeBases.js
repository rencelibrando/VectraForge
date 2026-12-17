import express from 'express';
import { requireAuth } from '../middleware/auth.js';
import { enforceUsageRestriction } from '../middleware/usageRestrictionGuard.js';
import { isValidUuid, requireWorkspaceRole } from '../middleware/workspaceAuth.js';
import { dbPool } from '../services/db.js';
import { extractAuditActor, recordWorkspaceAuditEvent } from '../services/auditLogger.js';
import { ensureBaselineKbSnapshot, recordKbConfigVersionSnapshot } from '../services/kbVersionService.js';
import {
  CHUNKING_STRATEGIES,
  DEFAULT_CHUNKING_CONFIG,
  DEFAULT_CONFIG_INHERITANCE,
  DEFAULT_GENERATION_CONFIG,
  DEFAULT_GUARDRAIL_CONFIG,
  DEFAULT_PROCESSING_CONFIG,
  DEFAULT_PROMPT_CONFIG,
  DEFAULT_RETRIEVAL_CONFIG,
  DEFAULT_SYSTEM_PROMPT,
  INHERITANCE_SECTIONS,
  MAX_SYSTEM_PROMPT_CHARS,
  OCR_MODES,
  SUPPORTED_EMBEDDING_DIMS,
  TABULAR_MODES,
  assertFiniteNumber,
  badRequest,
  buildGuardrailPresetDefaults,
  computeChunkSizeWarnings,
  isPlainObject,
  mergeAndValidateChunkingConfig,
  mergeAndValidateConfigInheritance,
  mergeAndValidateGenerationConfig,
  mergeAndValidateGuardrailConfig,
  mergeAndValidateProcessingConfig,
  mergeAndValidatePromptConfig,
  mergeAndValidateRetrievalConfig,
  validateChunkConfig,
  validateSystemPrompt,
  verifyWorkspaceConnection,
} from '../services/kbConfigValidators.js';
import {
  createKbProfile,
  deleteKbProfile,
  listKbProfiles,
  updateKbProfile,
} from '../services/kbProfilesService.js';
import { createInternalRateLimiter } from '../services/rateLimitStore.js';
import { resolveEffectiveKbConfig } from '../services/workspaceConfigService.js';
import { purgeKnowledgeBaseStorageBlobs } from '../services/workspaceCleanup.js';
import { cancelIngestionJobs, nudgeIngestionWorker } from '../utils/ragClient.js';

export {
  CHUNKING_STRATEGIES,
  DEFAULT_CHUNKING_CONFIG,
  DEFAULT_CONFIG_INHERITANCE,
  DEFAULT_PROCESSING_CONFIG,
  INHERITANCE_SECTIONS,
  MAX_SYSTEM_PROMPT_CHARS,
  OCR_MODES,
  SUPPORTED_EMBEDDING_DIMS,
  TABULAR_MODES,
  computeChunkSizeWarnings,
  mergeAndValidateChunkingConfig,
  mergeAndValidateConfigInheritance,
  mergeAndValidateGenerationConfig,
  mergeAndValidateGuardrailConfig,
  mergeAndValidateProcessingConfig,
  mergeAndValidatePromptConfig,
  mergeAndValidateRetrievalConfig,
  validateChunkConfig,
  validateSystemPrompt,
  verifyWorkspaceConnection,
};

const router = express.Router();

const reindexRateLimiter = createInternalRateLimiter({
  routeKey: 'kb-reindex',
  limitRpm: Number.parseInt(process.env.API_RATE_LIMIT_REINDEX_RPM || '10', 10) || 10,
});

const DEFAULT_PLATFORM_GUARDRAIL_LIMITS = Object.freeze({
  default_max_chunks_per_document:
    Number.parseInt(process.env.MAX_CHUNKS_PER_DOCUMENT || '2000', 10) || 2000,
  max_chunks_per_document_ceiling: 100000,
  default_max_ocr_pages: Number.parseInt(process.env.MAX_OCR_PAGES || '50', 10) || 50,
  max_ocr_pages_ceiling: 500,
});

async function loadPlatformGuardrailLimits(workspaceId = null) {
  try {
    const [platformRes, wsRes] = await Promise.all([
      dbPool.query(
        `SELECT default_max_chunks_per_document,
                max_chunks_per_document_ceiling,
                default_max_ocr_pages,
                max_ocr_pages_ceiling
           FROM public.platform_runtime_settings
          WHERE id = 'default'
          LIMIT 1`
      ),
      workspaceId
        ? dbPool.query(
            `SELECT default_max_chunks_per_document,
                    default_max_ocr_pages
               FROM public.workspace_runtime_settings
              WHERE workspace_id = $1::uuid
              LIMIT 1`,
            [workspaceId]
          )
        : Promise.resolve({ rows: [] }),
    ]);
    const row = platformRes.rows[0] || {};
    const wsRow = wsRes.rows[0] || {};
    const chunksCeiling = Number(
      row.max_chunks_per_document_ceiling ??
        DEFAULT_PLATFORM_GUARDRAIL_LIMITS.max_chunks_per_document_ceiling
    );
    const ocrCeiling = Number(
      row.max_ocr_pages_ceiling ?? DEFAULT_PLATFORM_GUARDRAIL_LIMITS.max_ocr_pages_ceiling
    );
    const rawDefaultChunks =
      wsRow.default_max_chunks_per_document ??
      row.default_max_chunks_per_document ??
      DEFAULT_PLATFORM_GUARDRAIL_LIMITS.default_max_chunks_per_document;
    const rawDefaultOcr =
      wsRow.default_max_ocr_pages ??
      row.default_max_ocr_pages ??
      DEFAULT_PLATFORM_GUARDRAIL_LIMITS.default_max_ocr_pages;

    return {
      default_max_chunks_per_document: Math.min(chunksCeiling, Number(rawDefaultChunks)),
      max_chunks_per_document_ceiling: chunksCeiling,
      default_max_ocr_pages: Math.min(ocrCeiling, Number(rawDefaultOcr)),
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
    ws.settings AS workspace_settings,
    em.display_name AS embedding_model_display_name,
    em.max_tokens AS embedding_model_max_tokens,
    em.deployment_type AS embedding_deployment_type,
    em.provider AS embedding_provider,
    COALESCE(doc_stats.document_count, 0)::int AS document_count,
    COALESCE(doc_stats.ready_document_count, 0)::int AS ready_document_count,
    COALESCE(doc_stats.processing_document_count, 0)::int AS processing_document_count,
    COALESCE(doc_stats.error_document_count, 0)::int AS error_document_count,
    COALESCE(doc_stats.chunk_count, 0)::int AS chunk_count,
    COALESCE(prof_stats.profile_count, 0)::int AS profile_count
  FROM public.knowledge_bases kb
  JOIN public.workspaces ws ON ws.id = kb.workspace_id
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
  LEFT JOIN LATERAL (
    SELECT COUNT(*)::int AS profile_count
    FROM public.kb_profiles p
    WHERE p.kb_id = kb.id
      AND p.workspace_id = kb.workspace_id
  ) prof_stats ON TRUE
`;

function formatKbRow(row) {
  if (!row) return row;
  const { workspace_settings: wsSettingsRaw, ...rest } = row;
  const wsSettings = isPlainObject(wsSettingsRaw) ? wsSettingsRaw : {};
  const configInheritance = mergeAndValidateConfigInheritance(rest.config_inheritance);
  return {
    ...rest,
    config_inheritance: configInheritance,
    effective_config: resolveEffectiveKbConfig({ ...rest, config_inheritance: configInheritance }, wsSettings),
    workspace_rag_defaults: isPlainObject(wsSettings.rag_defaults) ? wsSettings.rag_defaults : {},
  };
}

export async function listWorkspaceKbs(workspaceId, { allowedKbIds = null } = {}) {
  const scopedIds = Array.isArray(allowedKbIds) ? allowedKbIds : null;
  const { rows } = await dbPool.query(
    `${KB_SELECT_SQL}
     WHERE kb.workspace_id = $1::uuid
       AND ($2::uuid[] IS NULL OR kb.id = ANY($2::uuid[]))
     ORDER BY kb.created_at DESC`,
    [workspaceId, scopedIds]
  );
  return { knowledge_bases: rows.map(formatKbRow) };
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
  const wsRagDefaults = isPlainObject(wsSettings.rag_defaults) ? wsSettings.rag_defaults : {};

  const initialInheritance = { ...DEFAULT_CONFIG_INHERITANCE };
  if (payload.inherit_workspace_defaults !== false) {
    for (const sec of INHERITANCE_SECTIONS) {
      if (isPlainObject(wsRagDefaults[sec])) {
        initialInheritance[sec] = 'inherit';
      }
    }
  }
  const configInheritance = mergeAndValidateConfigInheritance(
    initialInheritance,
    payload.config_inheritance
  );

  const defaultModelId =
    payload.embedding_model_id ||
    wsSettings.default_embedding_model_id ||
    process.env.DEFAULT_EMBEDDING_MODEL ||
    'intfloat/multilingual-e5-base';

  let fallbackEmbedConnId = payload.embedding_connection_id;
  if (
    fallbackEmbedConnId === undefined &&
    defaultModelId === 'custom/openai-compatible'
  ) {
    fallbackEmbedConnId = wsSettings.default_embedding_connection_id || null;
    if (!fallbackEmbedConnId) {
      const { rows: defEmbedRows } = await dbPool.query(
        `SELECT id
           FROM public.llm_connections
          WHERE workspace_id = $1::uuid
            AND purpose = 'embedding'
            AND is_default = TRUE
          LIMIT 1`,
        [workspaceId]
      );
      fallbackEmbedConnId = defEmbedRows[0]?.id || null;
    }
  }

  const embeddingSel = await resolveEmbeddingSelection(workspaceId, {
    embeddingModelId: defaultModelId,
    embeddingDim: payload.embedding_dim,
    embeddingConnectionId: fallbackEmbedConnId,
  });

  let defaultLlmId =
    payload.default_llm_connection_id !== undefined
      ? payload.default_llm_connection_id
      : wsRagDefaults.llm?.default_llm_connection_id ?? wsSettings.default_llm_connection_id ?? null;
  if (defaultLlmId === null && payload.default_llm_connection_id === undefined) {
    const { rows: defChatRows } = await dbPool.query(
      `SELECT id
         FROM public.llm_connections
        WHERE workspace_id = $1::uuid
          AND purpose = 'chat'
          AND is_default = TRUE
        LIMIT 1`,
      [workspaceId]
    );
    defaultLlmId = defChatRows[0]?.id || null;
  }
  const defaultLlmConn = await verifyWorkspaceConnection(
    workspaceId,
    defaultLlmId,
    'chat',
    'default_llm_connection_id'
  );

  const fallbackLlmId =
    payload.fallback_llm_connection_id !== undefined
      ? payload.fallback_llm_connection_id
      : wsRagDefaults.llm?.fallback_llm_connection_id ?? null;
  const fallbackLlmConn = await verifyWorkspaceConnection(
    workspaceId,
    fallbackLlmId,
    'chat',
    'fallback_llm_connection_id'
  );

  const rawChunkSize =
    payload.chunk_size !== undefined
      ? payload.chunk_size
      : wsRagDefaults.processing?.chunk_size ?? 512;
  const rawChunkOverlap =
    payload.chunk_overlap !== undefined
      ? payload.chunk_overlap
      : wsRagDefaults.processing?.chunk_overlap ?? 64;
  const rawStrategy =
    payload.chunking_strategy || wsRagDefaults.processing?.chunking_strategy || 'recursive';
  const chunkCfg = validateChunkConfig(rawChunkSize, rawChunkOverlap, rawStrategy);
  const chunkingConfig = mergeAndValidateChunkingConfig(
    wsRagDefaults.processing?.chunking_config || DEFAULT_CHUNKING_CONFIG,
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
      : validateSystemPrompt(
          wsRagDefaults.prompt?.system_prompt ||
            wsSettings.default_system_prompt ||
            DEFAULT_SYSTEM_PROMPT
        );

  const basePromptConfig = {
    ...DEFAULT_PROMPT_CONFIG,
    ...(isPlainObject(wsRagDefaults.prompt?.prompt_config)
      ? wsRagDefaults.prompt.prompt_config
      : {}),
    company_name:
      (isPlainObject(wsRagDefaults.prompt?.prompt_config) &&
        wsRagDefaults.prompt.prompt_config.company_name) ||
      (typeof wsSettings.company_name === 'string' && wsSettings.company_name.trim()
        ? wsSettings.company_name.trim()
        : wsRes.rows[0]?.name || ''),
  };
  const promptConfig = mergeAndValidatePromptConfig(basePromptConfig, payload.prompt_config);

  const retrievalConfig = mergeAndValidateRetrievalConfig(
    isPlainObject(wsRagDefaults.retrieval?.retrieval_config)
      ? wsRagDefaults.retrieval.retrieval_config
      : DEFAULT_RETRIEVAL_CONFIG,
    payload.retrieval_config
  );
  if (
    wsSettings.default_guardrail_preset === 'compliance' &&
    payload.retrieval_config?.nli_grounding_enabled === undefined
  ) {
    retrievalConfig.nli_grounding_enabled = true;
  }

  const generationConfig = mergeAndValidateGenerationConfig(
    isPlainObject(wsRagDefaults.generation?.generation_config)
      ? wsRagDefaults.generation.generation_config
      : DEFAULT_GENERATION_CONFIG,
    payload.generation_config
  );

  const presetGuardrails = isPlainObject(wsRagDefaults.guardrails?.guardrail_config)
    ? wsRagDefaults.guardrails.guardrail_config
    : buildGuardrailPresetDefaults(wsSettings.default_guardrail_preset);
  const guardrailConfig = mergeAndValidateGuardrailConfig(
    presetGuardrails,
    payload.guardrail_config
  );

  const processingConfig = mergeAndValidateProcessingConfig(
    isPlainObject(wsRagDefaults.processing?.processing_config)
      ? wsRagDefaults.processing.processing_config
      : DEFAULT_PROCESSING_CONFIG,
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
    const platformLimits = await loadPlatformGuardrailLimits(workspaceId);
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
       processing_config,
       config_inheritance
     )
     VALUES (
       $1::uuid, $2, $3, $4, $5, $6::uuid, $7::uuid, $8::uuid,
       $9, $10, $11, $12::jsonb, $13::jsonb, $14, $15::jsonb, $16::jsonb, $17::jsonb, $18::jsonb, $19::jsonb, $20::jsonb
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
      JSON.stringify(configInheritance),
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
    knowledge_base: formatKbRow(fullRes.rows[0]),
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
    knowledge_base: formatKbRow(kb),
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

  if ('config_inheritance' in body) {
    const mergedInheritance = mergeAndValidateConfigInheritance(
      existing.config_inheritance,
      body.config_inheritance
    );
    updates.push(`config_inheritance = $${idx++}::jsonb`);
    values.push(JSON.stringify(mergedInheritance));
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
    knowledge_base: formatKbRow(refreshed.rows[0]),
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

// Sub-KB Content Profiles (/api/kbs/:kbId/profiles)
router.get(
  '/:kbId/profiles',
  requireAuth,
  requireWorkspaceRole(null),
  async (req, res, next) => {
    try {
      const out = await listKbProfiles(req.workspaceId, req.params.kbId);
      return res.json(out);
    } catch (err) {
      return next(err);
    }
  }
);

router.post(
  '/:kbId/profiles',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin', 'editor']),
  async (req, res, next) => {
    try {
      const out = await createKbProfile({
        workspaceId: req.workspaceId,
        kbId: req.params.kbId,
        payload: req.body,
        actor: extractAuditActor(req),
      });
      return res.status(201).json(out);
    } catch (err) {
      return next(err);
    }
  }
);

router.patch(
  '/:kbId/profiles/:profileId',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin', 'editor']),
  async (req, res, next) => {
    try {
      const out = await updateKbProfile({
        workspaceId: req.workspaceId,
        kbId: req.params.kbId,
        profileId: req.params.profileId,
        payload: req.body,
        actor: extractAuditActor(req),
      });
      return res.json(out);
    } catch (err) {
      return next(err);
    }
  }
);

router.delete(
  '/:kbId/profiles/:profileId',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin', 'editor']),
  async (req, res, next) => {
    try {
      const out = await deleteKbProfile({
        workspaceId: req.workspaceId,
        kbId: req.params.kbId,
        profileId: req.params.profileId,
        actor: extractAuditActor(req),
      });
      return res.json(out);
    } catch (err) {
      return next(err);
    }
  }
);

export default router;
