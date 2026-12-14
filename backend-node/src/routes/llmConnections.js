/**
 * Workspace-scoped encrypted LLM, custom embedding, and rerank connection CRUD + live test proxy.
 *
 * Security invariants:
 * - Encrypts api_key with AES-256-GCM bound to workspace_id AAD (v1: envelope).
 * - Never selects or returns encrypted_api_key or raw api_key in any API response.
 * - Enforces owner/admin RBAC on writes and connection tests; allows members to list non-secret records.
 * - Guards against deleting an embedding connection referenced by active Knowledge Bases (409).
 */

import express from 'express';
import { requireAuth } from '../middleware/auth.js';
import { isValidUuid, requireWorkspaceRole } from '../middleware/workspaceAuth.js';
import { extractAuditActor, recordWorkspaceAuditEvent } from '../services/auditLogger.js';
import { dbPool } from '../services/db.js';
import { createInternalRateLimiter } from '../services/rateLimitStore.js';
import { syncWorkspaceDefaultConnectionSetting } from '../services/workspaceConfigService.js';
import { encryptSecret, maskApiKey } from '../utils/crypto.js';
import { ragFetch } from '../utils/ragClient.js';

const router = express.Router();

const connectionTestRateLimiter = createInternalRateLimiter({
  routeKey: 'llm-connection-test',
  limitRpm: Number.parseInt(process.env.API_RATE_LIMIT_TEST_RPM || '20', 10) || 20,
});

const modelDiscoveryRateLimiter = createInternalRateLimiter({
  routeKey: 'llm-connection-discover-models',
  limitRpm: Number.parseInt(process.env.API_RATE_LIMIT_DISCOVER_RPM || '45', 10) || 45,
});

export const ALLOWED_PURPOSES = new Set(['chat', 'embedding', 'rerank']);
export const ALLOWED_PROVIDERS = new Set([
  'openai',
  'anthropic',
  'google_gemini',
  'openrouter',
  'groq',
  'together',
  'azure_openai',
  'cohere',
  'voyage',
  'jina',
  'mistral',
  'lmstudio',
  'ollama',
  'vllm',
  'custom_openai',
  'custom_http',
]);
const PROVIDERS_REQUIRING_BASE_URL = new Set(['azure_openai', 'custom_openai', 'custom_http']);
const SUPPORTED_EMBEDDING_DIMS = new Set([384, 512, 768, 1024, 1536, 3072]);
const ALLOWED_CUSTOM_HTTP_METHODS = new Set(['POST', 'PUT']);
const ALLOWED_STREAM_MODES = new Set(['json', 'sse']);
const CONTROL_CHARS_RE = /[\r\n\x00]/;

const CONNECTION_PUBLIC_COLUMNS = `
  id,
  workspace_id,
  name,
  purpose,
  provider,
  base_url,
  model_id,
  api_key_hint,
  auth_header_name,
  auth_header_prefix,
  custom_headers,
  request_adapter,
  default_params,
  context_window_tokens,
  embedding_dim,
  is_default,
  last_tested_at,
  last_test_status,
  last_test_error,
  created_at,
  updated_at
`;

function createHttpError(status, message, code) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeText(value, field, { required = false, maxLen = 200 } = {}) {
  if (value === undefined || value === null) {
    if (required) {
      throw createHttpError(400, `${field} is required.`, 'VALIDATION_ERROR');
    }
    return null;
  }
  if (typeof value !== 'string') {
    throw createHttpError(400, `${field} must be a string.`, 'VALIDATION_ERROR');
  }
  const trimmed = value.trim();
  if (required && !trimmed) {
    throw createHttpError(400, `${field} cannot be empty.`, 'VALIDATION_ERROR');
  }
  if (CONTROL_CHARS_RE.test(trimmed)) {
    throw createHttpError(400, `${field} contains forbidden control characters.`, 'VALIDATION_ERROR');
  }
  if (trimmed.length > maxLen) {
    throw createHttpError(400, `${field} cannot exceed ${maxLen} characters.`, 'VALIDATION_ERROR');
  }
  return trimmed || null;
}

function validateBaseUrl(rawUrl, required) {
  const cleaned = normalizeText(rawUrl, 'base_url', { required, maxLen: 512 });
  if (!cleaned) return null;

  let parsed;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw createHttpError(400, 'base_url must be a valid HTTP or HTTPS URL.', 'INVALID_BASE_URL');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw createHttpError(
      400,
      'base_url must start with https:// or http://.',
      'INVALID_BASE_URL'
    );
  }
  if (parsed.username || parsed.password) {
    throw createHttpError(
      400,
      'Embedded credentials in base_url are not permitted.',
      'INVALID_BASE_URL'
    );
  }
  return cleaned;
}

function validateCustomHeaders(rawHeaders) {
  if (rawHeaders === undefined || rawHeaders === null) {
    return {};
  }
  if (!isPlainObject(rawHeaders)) {
    throw createHttpError(400, 'custom_headers must be a JSON object.', 'VALIDATION_ERROR');
  }
  const entries = Object.entries(rawHeaders);
  if (entries.length > 20) {
    throw createHttpError(400, 'custom_headers cannot exceed 20 entries.', 'VALIDATION_ERROR');
  }

  const sanitized = {};
  for (const [rawKey, rawVal] of entries) {
    const key = String(rawKey || '').trim();
    const val = rawVal === null || rawVal === undefined ? '' : String(rawVal).trim();
    if (!key) continue;
    if (CONTROL_CHARS_RE.test(key) || CONTROL_CHARS_RE.test(val)) {
      throw createHttpError(
        400,
        'custom_headers cannot contain newline or control characters.',
        'INVALID_HEADERS'
      );
    }
    if (key.length > 100 || val.length > 1024) {
      throw createHttpError(
        400,
        'custom_headers key/value exceeds maximum allowed length.',
        'INVALID_HEADERS'
      );
    }
    sanitized[key] = val;
  }
  return sanitized;
}

function validateRequestAdapter(rawAdapter, provider) {
  if (rawAdapter === undefined || rawAdapter === null) {
    return {};
  }
  if (!isPlainObject(rawAdapter)) {
    throw createHttpError(400, 'request_adapter must be a JSON object.', 'VALIDATION_ERROR');
  }

  const adapter = { ...rawAdapter };
  if (provider === 'custom_http') {
    if (adapter.method !== undefined) {
      const method = String(adapter.method).trim().toUpperCase();
      if (!ALLOWED_CUSTOM_HTTP_METHODS.has(method)) {
        throw createHttpError(
          400,
          'request_adapter.method must be POST or PUT.',
          'VALIDATION_ERROR'
        );
      }
      adapter.method = method;
    }
    if (adapter.stream_mode !== undefined) {
      const mode = String(adapter.stream_mode).trim().toLowerCase();
      if (!ALLOWED_STREAM_MODES.has(mode)) {
        throw createHttpError(
          400,
          'request_adapter.stream_mode must be json or sse.',
          'VALIDATION_ERROR'
        );
      }
      adapter.stream_mode = mode;
    }
    if (
      adapter.body_template !== undefined &&
      !isPlainObject(adapter.body_template) &&
      !Array.isArray(adapter.body_template)
    ) {
      throw createHttpError(
        400,
        'request_adapter.body_template must be a JSON object or array.',
        'VALIDATION_ERROR'
      );
    }
  }
  return adapter;
}

function validateDefaultParams(rawParams) {
  if (rawParams === undefined || rawParams === null) {
    return { temperature: 0.2, max_tokens: 2048 };
  }
  if (!isPlainObject(rawParams)) {
    throw createHttpError(400, 'default_params must be a JSON object.', 'VALIDATION_ERROR');
  }

  const params = { ...rawParams };
  if (params.temperature !== undefined) {
    const temp = Number(params.temperature);
    if (!Number.isFinite(temp) || temp < 0 || temp > 2) {
      throw createHttpError(
        400,
        'default_params.temperature must be between 0 and 2.',
        'VALIDATION_ERROR'
      );
    }
    params.temperature = temp;
  }
  if (params.max_tokens !== undefined) {
    const maxTok = Number(params.max_tokens);
    if (!Number.isInteger(maxTok) || maxTok < 1 || maxTok > 200000) {
      throw createHttpError(
        400,
        'default_params.max_tokens must be an integer between 1 and 200000.',
        'VALIDATION_ERROR'
      );
    }
    params.max_tokens = maxTok;
  }
  if (params.top_p !== undefined && params.top_p !== null) {
    const topP = Number(params.top_p);
    if (!Number.isFinite(topP) || topP <= 0 || topP > 1) {
      throw createHttpError(
        400,
        'default_params.top_p must be between 0 (exclusive) and 1.',
        'VALIDATION_ERROR'
      );
    }
    params.top_p = topP;
  }
  if (params.repetition_penalty !== undefined && params.repetition_penalty !== null) {
    const rep = Number(params.repetition_penalty);
    if (!Number.isFinite(rep) || rep < 1 || rep > 2) {
      throw createHttpError(
        400,
        'default_params.repetition_penalty must be between 1 and 2.',
        'VALIDATION_ERROR'
      );
    }
    params.repetition_penalty = rep;
  }
  return params;
}

function validateContextWindow(rawWindow) {
  if (rawWindow === undefined || rawWindow === null) {
    return 8192;
  }
  const tokens = Number(rawWindow);
  if (!Number.isInteger(tokens) || tokens < 1024 || tokens > 2000000) {
    throw createHttpError(
      400,
      'context_window_tokens must be an integer between 1024 and 2000000.',
      'VALIDATION_ERROR'
    );
  }
  return tokens;
}

function validateEmbeddingDim(rawDim) {
  if (rawDim === undefined || rawDim === null || rawDim === '') {
    return null;
  }
  const dim = Number(rawDim);
  if (!Number.isInteger(dim) || !SUPPORTED_EMBEDDING_DIMS.has(dim)) {
    throw createHttpError(
      400,
      'embedding_dim must be one of 384, 512, 768, 1024, 1536, or 3072.',
      'INVALID_EMBEDDING_DIM'
    );
  }
  return dim;
}

function formatConnectionRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    workspace_id: row.workspace_id,
    name: row.name,
    purpose: row.purpose,
    provider: row.provider,
    base_url: row.base_url || null,
    model_id: row.model_id,
    api_key_hint: row.api_key_hint || null,
    auth_header_name: row.auth_header_name || 'Authorization',
    auth_header_prefix: row.auth_header_prefix ?? 'Bearer ',
    custom_headers: row.custom_headers || {},
    request_adapter: row.request_adapter || {},
    default_params: row.default_params || {},
    context_window_tokens: Number(row.context_window_tokens || 8192),
    embedding_dim: row.embedding_dim !== null && row.embedding_dim !== undefined
      ? Number(row.embedding_dim)
      : null,
    is_default: Boolean(row.is_default),
    last_tested_at: row.last_tested_at || null,
    last_test_status: row.last_test_status || 'untested',
    last_test_error: row.last_test_error || null,
    usage_count: row.usage_count !== undefined ? Number(row.usage_count) : undefined,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function validateAuthHeaderFields(rawName, rawPrefix) {
  const headerName =
    normalizeText(rawName ?? 'Authorization', 'auth_header_name', { required: true, maxLen: 100 });
  if (rawPrefix !== undefined && rawPrefix !== null && typeof rawPrefix !== 'string') {
    throw createHttpError(400, 'auth_header_prefix must be a string.', 'VALIDATION_ERROR');
  }
  const headerPrefix = rawPrefix === undefined || rawPrefix === null ? 'Bearer ' : rawPrefix;
  if (CONTROL_CHARS_RE.test(headerPrefix) || headerPrefix.length > 64) {
    throw createHttpError(
      400,
      'auth_header_prefix contains invalid characters or exceeds 64 characters.',
      'VALIDATION_ERROR'
    );
  }
  return { headerName, headerPrefix };
}

// GET /api/llm-connections
router.get(
  '/',
  requireAuth,
  requireWorkspaceRole(null),
  async (req, res, next) => {
    try {
      const workspaceId = req.workspaceId;
      const purpose = req.query.purpose ? String(req.query.purpose).trim().toLowerCase() : null;
      if (purpose && !ALLOWED_PURPOSES.has(purpose)) {
        throw createHttpError(
          400,
          'purpose filter must be chat, embedding, or rerank.',
          'VALIDATION_ERROR'
        );
      }

      const params = [workspaceId];
      const purposeClause = purpose ? 'AND c.purpose = $2' : '';
      if (purpose) params.push(purpose);

      const result = await dbPool.query(
        `SELECT
           c.id,
           c.workspace_id,
           c.name,
           c.purpose,
           c.provider,
           c.base_url,
           c.model_id,
           c.api_key_hint,
           c.auth_header_name,
           c.auth_header_prefix,
           c.custom_headers,
           c.request_adapter,
           c.default_params,
           c.context_window_tokens,
           c.embedding_dim,
           c.is_default,
           c.last_tested_at,
           c.last_test_status,
           c.last_test_error,
           c.created_at,
           c.updated_at,
           (
             SELECT COUNT(*)::int
             FROM public.knowledge_bases kb
             WHERE kb.workspace_id = c.workspace_id
               AND (
                 kb.embedding_connection_id = c.id
                 OR kb.default_llm_connection_id = c.id
                 OR kb.fallback_llm_connection_id = c.id
               )
           ) AS usage_count
         FROM public.llm_connections c
         WHERE c.workspace_id = $1::uuid
         ${purposeClause}
         ORDER BY c.purpose ASC, c.is_default DESC, c.created_at DESC`,
        params
      );

      return res.json({
        connections: (result.rows || []).map(formatConnectionRow),
      });
    } catch (err) {
      return next(err);
    }
  }
);

async function buildValidatedProbePayload(req, { includeTestFields = false } = {}) {
  const workspaceId = req.workspaceId;
  const body = isPlainObject(req.body) ? req.body : {};
  const connectionId = req.params.id || body.connection_id || null;

  if (connectionId) {
    if (!isValidUuid(connectionId)) {
      throw createHttpError(400, 'connection_id must be a valid UUID.', 'INVALID_ID');
    }
    const existing = await dbPool.query(
      `SELECT id FROM public.llm_connections WHERE id = $1::uuid AND workspace_id = $2::uuid LIMIT 1`,
      [connectionId, workspaceId]
    );
    if (existing.rowCount === 0) {
      throw createHttpError(
        404,
        'Model connection not found in the active workspace.',
        'CONNECTION_NOT_FOUND'
      );
    }
  }

  const forwardPayload = {
    workspace_id: workspaceId,
  };
  if (includeTestFields) {
    forwardPayload.persist_result = Boolean(connectionId && body.persist_result !== false);
  }
  if (connectionId) forwardPayload.connection_id = connectionId;
  if (body.purpose !== undefined) {
    const purpose = String(body.purpose).trim().toLowerCase();
    if (!ALLOWED_PURPOSES.has(purpose)) {
      throw createHttpError(400, 'purpose must be chat, embedding, or rerank.', 'VALIDATION_ERROR');
    }
    forwardPayload.purpose = purpose;
  }
  if (body.provider !== undefined) {
    const provider = String(body.provider).trim().toLowerCase();
    if (!ALLOWED_PROVIDERS.has(provider)) {
      throw createHttpError(400, `Unsupported provider '${provider}'.`, 'VALIDATION_ERROR');
    }
    forwardPayload.provider = provider;
  }
  if (includeTestFields && body.model_id !== undefined) {
    forwardPayload.model_id = normalizeText(body.model_id, 'model_id', {
      required: true,
      maxLen: 200,
    });
  }
  if (body.base_url !== undefined) {
    forwardPayload.base_url = validateBaseUrl(body.base_url, false);
  }
  if (typeof body.api_key === 'string' && body.api_key.trim()) {
    forwardPayload.api_key = body.api_key.trim();
  }
  if (body.auth_header_name !== undefined || body.auth_header_prefix !== undefined) {
    const { headerName, headerPrefix } = validateAuthHeaderFields(
      body.auth_header_name,
      body.auth_header_prefix
    );
    forwardPayload.auth_header_name = headerName;
    forwardPayload.auth_header_prefix = headerPrefix;
  }
  if (body.custom_headers !== undefined) {
    forwardPayload.custom_headers = validateCustomHeaders(body.custom_headers);
  }
  if (body.request_adapter !== undefined) {
    forwardPayload.request_adapter = validateRequestAdapter(
      body.request_adapter,
      forwardPayload.provider || ''
    );
  }
  if (includeTestFields && body.default_params !== undefined) {
    forwardPayload.default_params = validateDefaultParams(body.default_params);
  }
  if (includeTestFields && body.context_window_tokens !== undefined) {
    forwardPayload.context_window_tokens = validateContextWindow(body.context_window_tokens);
  }

  return { workspaceId, connectionId, forwardPayload };
}

function extractUpstreamError(upstreamData, fallbackMessage, fallbackCode) {
  const detail = upstreamData?.detail;
  const errMsg =
    (isPlainObject(detail) ? detail.error : null) ||
    upstreamData?.error ||
    (typeof detail === 'string' ? detail : fallbackMessage);
  const errCode =
    (isPlainObject(detail) ? detail.code : null) || upstreamData?.code || fallbackCode;
  return { errMsg, errCode };
}

// POST /api/llm-connections/test (test draft payload or saved connection_id)
async function handleTestConnection(req, res, next) {
  try {
    const { workspaceId, connectionId, forwardPayload } = await buildValidatedProbePayload(req, {
      includeTestFields: true,
    });

    let upstream;
    try {
      upstream = await ragFetch('/models/test-connection', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-workspace-id': workspaceId,
        },
        body: JSON.stringify(forwardPayload),
        timeoutMs: 25000,
        requestId: req.requestId,
      });
    } catch {
      return res.status(503).json({
        ok: false,
        latency_ms: 0,
        models: [],
        discovered_dimensions: null,
        error_code: 'RAG_ENGINE_UNAVAILABLE',
        error: 'The VectraForge RAG engine is currently offline or unreachable.',
      });
    }

    const upstreamData = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      const { errMsg, errCode } = extractUpstreamError(
        upstreamData,
        'Connection test failed.',
        'CONNECTION_TEST_FAILED'
      );
      return res
        .status(upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502)
        .json({
          ok: false,
          latency_ms: 0,
          models: [],
          discovered_dimensions: null,
          error_code: errCode,
          error: errMsg,
        });
    }

    let refreshedConnection = null;
    if (connectionId) {
      const refreshedRes = await dbPool.query(
        `SELECT ${CONNECTION_PUBLIC_COLUMNS}
         FROM public.llm_connections
         WHERE id = $1::uuid AND workspace_id = $2::uuid
         LIMIT 1`,
        [connectionId, workspaceId]
      );
      refreshedConnection = formatConnectionRow(refreshedRes.rows[0]);
    }

    return res.json({
      ok: Boolean(upstreamData.ok),
      latency_ms: Number(upstreamData.latency_ms || 0),
      models: Array.isArray(upstreamData.models) ? upstreamData.models : [],
      discovered_dimensions: upstreamData.discovered_dimensions ?? null,
      error_code: upstreamData.error_code ?? null,
      error: upstreamData.error ?? null,
      ...(refreshedConnection ? { connection: refreshedConnection } : {}),
    });
  } catch (err) {
    return next(err);
  }
}

// POST /api/llm-connections/discover-models (discover available models for provider credentials)
export async function handleDiscoverModels(req, res, next) {
  try {
    const { workspaceId, forwardPayload } = await buildValidatedProbePayload(req, {
      includeTestFields: false,
    });

    const fallbackProvider = forwardPayload.provider || '';
    const fallbackPurpose = forwardPayload.purpose || 'chat';

    let upstream;
    try {
      upstream = await ragFetch('/models/discover', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-workspace-id': workspaceId,
        },
        body: JSON.stringify(forwardPayload),
        timeoutMs: 15000,
        requestId: req.requestId,
      });
    } catch {
      return res.status(503).json({
        ok: false,
        provider: fallbackProvider,
        purpose: fallbackPurpose,
        discovery_supported: true,
        latency_ms: 0,
        models: [],
        total_count: 0,
        error_code: 'RAG_ENGINE_UNAVAILABLE',
        error: 'The VectraForge RAG engine is currently offline or unreachable.',
      });
    }

    const upstreamData = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      const { errMsg, errCode } = extractUpstreamError(
        upstreamData,
        'Model discovery failed.',
        'MODEL_DISCOVERY_FAILED'
      );
      return res
        .status(upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502)
        .json({
          ok: false,
          provider: fallbackProvider,
          purpose: fallbackPurpose,
          discovery_supported: true,
          latency_ms: 0,
          models: [],
          total_count: 0,
          error_code: errCode,
          error: errMsg,
        });
    }

    return res.json({
      ok: Boolean(upstreamData.ok),
      provider: upstreamData.provider || fallbackProvider,
      purpose: upstreamData.purpose || fallbackPurpose,
      discovery_supported: upstreamData.discovery_supported !== false,
      latency_ms: Number(upstreamData.latency_ms || 0),
      models: Array.isArray(upstreamData.models) ? upstreamData.models : [],
      total_count: Number(upstreamData.total_count || 0),
      error_code: upstreamData.error_code ?? null,
      error: upstreamData.error ?? null,
    });
  } catch (err) {
    return next(err);
  }
}

router.post(
  '/discover-models',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin']),
  modelDiscoveryRateLimiter,
  handleDiscoverModels
);

router.post(
  '/test',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin']),
  connectionTestRateLimiter,
  handleTestConnection
);

// GET /api/llm-connections/:id
router.get(
  '/:id',
  requireAuth,
  requireWorkspaceRole(null),
  async (req, res, next) => {
    try {
      const { id } = req.params;
      if (!isValidUuid(id)) {
        throw createHttpError(400, 'Invalid connection ID.', 'INVALID_ID');
      }
      const result = await dbPool.query(
        `SELECT ${CONNECTION_PUBLIC_COLUMNS}
         FROM public.llm_connections
         WHERE id = $1::uuid AND workspace_id = $2::uuid
         LIMIT 1`,
        [id, req.workspaceId]
      );
      if (result.rowCount === 0) {
        throw createHttpError(404, 'Model connection not found.', 'CONNECTION_NOT_FOUND');
      }

      const kbRes = await dbPool.query(
        `SELECT id, name, embedding_connection_id, default_llm_connection_id, fallback_llm_connection_id
         FROM public.knowledge_bases
         WHERE workspace_id = $1::uuid
           AND (
             embedding_connection_id = $2::uuid
             OR default_llm_connection_id = $2::uuid
             OR fallback_llm_connection_id = $2::uuid
           )
         ORDER BY name ASC`,
        [req.workspaceId, id]
      );

      return res.json({
        connection: formatConnectionRow(result.rows[0]),
        knowledge_bases: kbRes.rows || [],
      });
    } catch (err) {
      return next(err);
    }
  }
);

// POST /api/llm-connections
router.post(
  '/',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin']),
  async (req, res, next) => {
    const client = await dbPool.connect();
    try {
      const workspaceId = req.workspaceId;
      const body = isPlainObject(req.body) ? req.body : {};

      const name = normalizeText(body.name, 'name', { required: true, maxLen: 120 });
      const purpose = String(body.purpose || 'chat').trim().toLowerCase();
      if (!ALLOWED_PURPOSES.has(purpose)) {
        throw createHttpError(400, 'purpose must be chat, embedding, or rerank.', 'VALIDATION_ERROR');
      }
      const provider = String(body.provider || '').trim().toLowerCase();
      if (!ALLOWED_PROVIDERS.has(provider)) {
        throw createHttpError(400, `Unsupported provider '${provider}'.`, 'VALIDATION_ERROR');
      }

      const modelId = normalizeText(body.model_id, 'model_id', { required: true, maxLen: 200 });
      const baseUrl = validateBaseUrl(body.base_url, PROVIDERS_REQUIRING_BASE_URL.has(provider));
      const { headerName, headerPrefix } = validateAuthHeaderFields(
        body.auth_header_name,
        body.auth_header_prefix
      );
      const customHeaders = validateCustomHeaders(body.custom_headers);
      const requestAdapter = validateRequestAdapter(body.request_adapter, provider);
      const defaultParams = validateDefaultParams(body.default_params);
      const contextWindowTokens = validateContextWindow(body.context_window_tokens);
      const embeddingDim = validateEmbeddingDim(body.embedding_dim);
      const isDefault = Boolean(body.is_default);

      let encryptedApiKey = null;
      let apiKeyHint = null;
      if (typeof body.api_key === 'string' && body.api_key.trim()) {
        const rawKey = body.api_key.trim();
        encryptedApiKey = encryptSecret(rawKey, workspaceId);
        apiKeyHint = maskApiKey(rawKey);
      }

      await client.query('BEGIN');
      if (isDefault) {
        await client.query(
          `UPDATE public.llm_connections
           SET is_default = FALSE
           WHERE workspace_id = $1::uuid AND purpose = $2 AND is_default = TRUE`,
          [workspaceId, purpose]
        );
      }

      const inserted = await client.query(
        `INSERT INTO public.llm_connections (
           workspace_id,
           name,
           purpose,
           provider,
           base_url,
           model_id,
           encrypted_api_key,
           api_key_hint,
           auth_header_name,
           auth_header_prefix,
           custom_headers,
           request_adapter,
           default_params,
           context_window_tokens,
           embedding_dim,
           is_default
         )
         VALUES (
           $1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10,
           $11::jsonb, $12::jsonb, $13::jsonb, $14, $15, $16
         )
         RETURNING ${CONNECTION_PUBLIC_COLUMNS}`,
        [
          workspaceId,
          name,
          purpose,
          provider,
          baseUrl,
          modelId,
          encryptedApiKey,
          apiKeyHint,
          headerName,
          headerPrefix,
          JSON.stringify(customHeaders),
          JSON.stringify(requestAdapter),
          JSON.stringify(defaultParams),
          contextWindowTokens,
          embeddingDim,
          isDefault,
        ]
      );
      if (isDefault) {
        await syncWorkspaceDefaultConnectionSetting(client, {
          workspaceId,
          purpose,
          connectionId: inserted.rows[0].id,
          isDefault: true,
          provider,
          modelId,
        });
      }
      await client.query('COMMIT');

      const createdConn = formatConnectionRow(inserted.rows[0]);
      await recordWorkspaceAuditEvent({
        workspaceId,
        ...extractAuditActor(req),
        action: 'llm_connection.created',
        resourceType: 'llm_connection',
        resourceId: createdConn.id,
        summary: `Created ${purpose} model connection ${name} (${provider}/${modelId})`,
        diffMetadata: { name, purpose, provider, model_id: modelId },
      });

      return res.status(201).json({
        connection: createdConn,
      });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      return next(err);
    } finally {
      client.release();
    }
  }
);

// PATCH /api/llm-connections/:id
router.patch(
  '/:id',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin']),
  async (req, res, next) => {
    const client = await dbPool.connect();
    try {
      const { id } = req.params;
      if (!isValidUuid(id)) {
        throw createHttpError(400, 'Invalid connection ID.', 'INVALID_ID');
      }
      const workspaceId = req.workspaceId;
      const body = isPlainObject(req.body) ? req.body : {};

      const existingRes = await client.query(
        `SELECT ${CONNECTION_PUBLIC_COLUMNS}
         FROM public.llm_connections
         WHERE id = $1::uuid AND workspace_id = $2::uuid
         LIMIT 1`,
        [id, workspaceId]
      );
      if (existingRes.rowCount === 0) {
        throw createHttpError(404, 'Model connection not found.', 'CONNECTION_NOT_FOUND');
      }
      const existing = existingRes.rows[0];

      const nextName =
        body.name !== undefined
          ? normalizeText(body.name, 'name', { required: true, maxLen: 120 })
          : existing.name;
      const nextPurpose =
        body.purpose !== undefined
          ? String(body.purpose).trim().toLowerCase()
          : existing.purpose;
      if (!ALLOWED_PURPOSES.has(nextPurpose)) {
        throw createHttpError(400, 'purpose must be chat, embedding, or rerank.', 'VALIDATION_ERROR');
      }
      const nextProvider =
        body.provider !== undefined
          ? String(body.provider).trim().toLowerCase()
          : existing.provider;
      if (!ALLOWED_PROVIDERS.has(nextProvider)) {
        throw createHttpError(400, `Unsupported provider '${nextProvider}'.`, 'VALIDATION_ERROR');
      }
      const nextModelId =
        body.model_id !== undefined
          ? normalizeText(body.model_id, 'model_id', { required: true, maxLen: 200 })
          : existing.model_id;
      const rawBaseUrl = body.base_url !== undefined ? body.base_url : existing.base_url;
      const nextBaseUrl = validateBaseUrl(
        rawBaseUrl,
        PROVIDERS_REQUIRING_BASE_URL.has(nextProvider)
      );
      const { headerName, headerPrefix } = validateAuthHeaderFields(
        body.auth_header_name !== undefined ? body.auth_header_name : existing.auth_header_name,
        body.auth_header_prefix !== undefined ? body.auth_header_prefix : existing.auth_header_prefix
      );
      const nextCustomHeaders =
        body.custom_headers !== undefined
          ? validateCustomHeaders(body.custom_headers)
          : existing.custom_headers || {};
      const nextRequestAdapter =
        body.request_adapter !== undefined
          ? validateRequestAdapter(body.request_adapter, nextProvider)
          : existing.request_adapter || {};
      const nextDefaultParams =
        body.default_params !== undefined
          ? validateDefaultParams(body.default_params)
          : existing.default_params || {};
      const nextContextWindow =
        body.context_window_tokens !== undefined
          ? validateContextWindow(body.context_window_tokens)
          : Number(existing.context_window_tokens || 8192);
      const nextEmbeddingDim =
        body.embedding_dim !== undefined
          ? validateEmbeddingDim(body.embedding_dim)
          : existing.embedding_dim;
      const nextIsDefault =
        body.is_default !== undefined ? Boolean(body.is_default) : Boolean(existing.is_default);

      const updateApiKey = typeof body.api_key === 'string' && body.api_key.trim().length > 0;
      const clearApiKey = body.clear_api_key === true && !updateApiKey;
      let nextEncryptedKey = null;
      let nextKeyHint = null;
      if (updateApiKey) {
        const rawKey = body.api_key.trim();
        nextEncryptedKey = encryptSecret(rawKey, workspaceId);
        nextKeyHint = maskApiKey(rawKey);
      }

      await client.query('BEGIN');
      if (nextIsDefault) {
        await client.query(
          `UPDATE public.llm_connections
           SET is_default = FALSE
           WHERE workspace_id = $1::uuid
             AND purpose = $2
             AND id <> $3::uuid
             AND is_default = TRUE`,
          [workspaceId, nextPurpose, id]
        );
      }

      const keyClause = updateApiKey
        ? 'encrypted_api_key = $15, api_key_hint = $16,'
        : clearApiKey
        ? 'encrypted_api_key = NULL, api_key_hint = NULL,'
        : '';

      const params = [
        nextName,
        nextPurpose,
        nextProvider,
        nextBaseUrl,
        nextModelId,
        headerName,
        headerPrefix,
        JSON.stringify(nextCustomHeaders),
        JSON.stringify(nextRequestAdapter),
        JSON.stringify(nextDefaultParams),
        nextContextWindow,
        nextEmbeddingDim,
        nextIsDefault,
        id,
        ...(updateApiKey ? [nextEncryptedKey, nextKeyHint] : []),
        workspaceId,
      ];
      const workspaceParamIdx = updateApiKey ? '$17' : '$15';

      const updated = await client.query(
        `UPDATE public.llm_connections
         SET
           name = $1,
           purpose = $2,
           provider = $3,
           base_url = $4,
           model_id = $5,
           auth_header_name = $6,
           auth_header_prefix = $7,
           custom_headers = $8::jsonb,
           request_adapter = $9::jsonb,
           default_params = $10::jsonb,
           context_window_tokens = $11,
           embedding_dim = $12,
           is_default = $13,
           ${keyClause}
           updated_at = NOW()
         WHERE id = $14::uuid AND workspace_id = ${workspaceParamIdx}::uuid
         RETURNING ${CONNECTION_PUBLIC_COLUMNS}`,
        params
      );
      if (existing.is_default && existing.purpose !== nextPurpose) {
        await syncWorkspaceDefaultConnectionSetting(client, {
          workspaceId,
          purpose: existing.purpose,
          connectionId: id,
          isDefault: false,
        });
      }
      if (body.is_default !== undefined || (nextIsDefault && existing.purpose !== nextPurpose)) {
        await syncWorkspaceDefaultConnectionSetting(client, {
          workspaceId,
          purpose: nextPurpose,
          connectionId: id,
          isDefault: nextIsDefault,
          provider: nextProvider,
          modelId: nextModelId,
        });
      }
      await client.query('COMMIT');

      const updatedConn = formatConnectionRow(updated.rows[0]);
      await recordWorkspaceAuditEvent({
        workspaceId,
        ...extractAuditActor(req),
        action: 'llm_connection.updated',
        resourceType: 'llm_connection',
        resourceId: updatedConn.id,
        summary: `Updated ${nextPurpose} model connection ${nextName}`,
        diffMetadata: {
          name: nextName,
          purpose: nextPurpose,
          provider: nextProvider,
          model_id: nextModelId,
          api_key_rotated: updateApiKey,
        },
      });

      return res.json({
        connection: updatedConn,
      });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      return next(err);
    } finally {
      client.release();
    }
  }
);

router.post(
  '/:id/test',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin']),
  connectionTestRateLimiter,
  handleTestConnection
);

// DELETE /api/llm-connections/:id
router.delete(
  '/:id',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin']),
  async (req, res, next) => {
    try {
      const { id } = req.params;
      if (!isValidUuid(id)) {
        throw createHttpError(400, 'Invalid connection ID.', 'INVALID_ID');
      }
      const workspaceId = req.workspaceId;

      const existing = await dbPool.query(
        `SELECT id, name, purpose
           FROM public.llm_connections
          WHERE id = $1::uuid AND workspace_id = $2::uuid
          LIMIT 1`,
        [id, workspaceId]
      );
      if (existing.rowCount === 0) {
        throw createHttpError(404, 'Model connection not found.', 'CONNECTION_NOT_FOUND');
      }

      // Explicit ON DELETE RESTRICT guard before attempting DELETE
      const boundKbs = await dbPool.query(
        `SELECT id, name
         FROM public.knowledge_bases
         WHERE workspace_id = $1::uuid AND embedding_connection_id = $2::uuid
         ORDER BY name ASC`,
        [workspaceId, id]
      );
      if (boundKbs.rowCount > 0) {
        const names = boundKbs.rows.map((row) => row.name).join(', ');
        return res.status(409).json({
          error: `Cannot delete connection while it is used for embeddings by Knowledge Base(s): ${names}. Re-index or delete those Knowledge Bases first.`,
          code: 'CONNECTION_IN_USE',
          knowledge_bases: boundKbs.rows,
        });
      }

      const client = await dbPool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `DELETE FROM public.llm_connections WHERE id = $1::uuid AND workspace_id = $2::uuid`,
          [id, workspaceId]
        );
        await syncWorkspaceDefaultConnectionSetting(client, {
          workspaceId,
          purpose: existing.rows[0].purpose,
          connectionId: id,
          isDefault: false,
        });
        await client.query('COMMIT');
      } catch (dbErr) {
        await client.query('ROLLBACK').catch(() => {});
        if (dbErr && dbErr.code === '23503') {
          return res.status(409).json({
            error:
              'Cannot delete connection because it is actively referenced by one or more Knowledge Bases.',
            code: 'CONNECTION_IN_USE',
          });
        }
        throw dbErr;
      } finally {
        client.release();
      }

      await recordWorkspaceAuditEvent({
        workspaceId,
        ...extractAuditActor(req),
        action: 'llm_connection.deleted',
        resourceType: 'llm_connection',
        resourceId: id,
        summary: `Deleted model connection ${existing.rows[0]?.name || id}`,
        diffMetadata: { name: existing.rows[0]?.name || null },
      });

      return res.json({ deleted: true, id });
    } catch (err) {
      return next(err);
    }
  }
);

export default router;
