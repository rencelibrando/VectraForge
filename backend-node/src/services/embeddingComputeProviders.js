/**
 * Embedding compute provider catalog, SSRF/header validation, and AAD helpers.
 */

import net from 'node:net';
import {
  isPrivateOrRestrictedIp,
  validateBackupEndpointUrl,
} from './backups/ssrfGuard.js';

export const EMBEDDING_COMPUTE_AAD_PREFIX = 'platform_embedding_compute_target:';
export const WORKSPACE_EMBEDDING_COMPUTE_AAD_PREFIX = 'workspace_embedding_compute_target:';

export function buildEmbeddingComputeCredentialAad(targetId) {
  return `${EMBEDDING_COMPUTE_AAD_PREFIX}${String(targetId || '').trim()}`;
}

export function buildWorkspaceEmbeddingComputeCredentialAad(workspaceId, targetId) {
  return `${WORKSPACE_EMBEDDING_COMPUTE_AAD_PREFIX}${String(workspaceId || '').trim()}:${String(targetId || '').trim()}`;
}

export function maskComputeSecretHint(secret) {
  const trimmed = typeof secret === 'string' ? secret.trim() : '';
  if (!trimmed) return null;
  if (trimmed.length <= 8) return '****';
  return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}

export const EMBEDDING_COMPUTE_PROVIDERS_CATALOG = Object.freeze([
  {
    id: 'vectraforge_worker',
    name: 'VectraForge GPU Worker',
    description:
      'Self-hosted Docker/Modal/RunPod GPU container from deploy/embedding-worker/ with zero per-token markups.',
    endpoint_placeholder: 'https://embed-worker.your-cloud.example.com',
    endpoint_required: true,
    default_endpoint_url: null,
    default_auth_header_name: 'X-Embedding-Compute-Key',
    default_auth_header_prefix: '',
    requires_api_key: true,
    default_max_batch_size: 64,
    default_max_concurrent_requests: 4,
    default_read_timeout_seconds: 120,
    supports_worker_quickstart: true,
    config_fields: [
      {
        key: 'apply_catalog_prefixes',
        label: 'Prepend Catalog Query/Passage Prefixes',
        type: 'boolean',
        default_value: true,
        help: 'Keep enabled so BGE/E5 instruction prefixes match on-prem pgvector vectors.',
      },
    ],
  },
  {
    id: 'huggingface_tei',
    name: 'HuggingFace TEI / Inference Endpoints',
    description:
      'Text Embeddings Inference (/embed) or HuggingFace Dedicated Inference Endpoints with 503 cold-start retry.',
    endpoint_placeholder: 'https://your-endpoint.endpoints.huggingface.cloud',
    endpoint_required: true,
    default_endpoint_url: null,
    default_auth_header_name: 'Authorization',
    default_auth_header_prefix: 'Bearer ',
    requires_api_key: true,
    default_max_batch_size: 32,
    default_max_concurrent_requests: 4,
    default_read_timeout_seconds: 120,
    supports_worker_quickstart: false,
    config_fields: [
      {
        key: 'wire_format',
        label: 'Wire Protocol',
        type: 'select',
        default_value: 'tei',
        options: [
          { value: 'tei', label: 'Native TEI (/embed)' },
          { value: 'openai', label: 'OpenAI Compatible (/v1/embeddings)' },
        ],
      },
      {
        key: 'truncate',
        label: 'Truncate Oversized Inputs',
        type: 'boolean',
        default_value: true,
      },
      {
        key: 'normalize',
        label: 'Server-Side L2 Normalize',
        type: 'boolean',
        default_value: true,
      },
      {
        key: 'apply_catalog_prefixes',
        label: 'Prepend Catalog Query/Passage Prefixes',
        type: 'boolean',
        default_value: true,
      },
    ],
  },
  {
    id: 'runpod_serverless',
    name: 'RunPod Serverless GPU',
    description:
      'Scale-to-zero RunPod Serverless v2 (/runsync + /status cold-start polling) or RunPod OpenAI endpoint.',
    endpoint_placeholder: 'https://api.runpod.ai/v2/<ENDPOINT_ID>',
    endpoint_required: true,
    default_endpoint_url: null,
    default_auth_header_name: 'Authorization',
    default_auth_header_prefix: 'Bearer ',
    requires_api_key: true,
    default_max_batch_size: 64,
    default_max_concurrent_requests: 4,
    default_read_timeout_seconds: 180,
    supports_worker_quickstart: true,
    config_fields: [
      {
        key: 'wire_format',
        label: 'Endpoint Mode',
        type: 'select',
        default_value: 'runpod',
        options: [
          { value: 'runpod', label: 'RunPod Queue (/runsync + /status)' },
          { value: 'openai', label: 'OpenAI Compatible (/openai/v1/embeddings)' },
        ],
      },
      {
        key: 'poll_interval_ms',
        label: 'Status Poll Interval (ms)',
        type: 'number',
        default_value: 500,
      },
      {
        key: 'max_wait_seconds',
        label: 'Cold-Start Max Wait (s)',
        type: 'number',
        default_value: 150,
      },
      {
        key: 'apply_catalog_prefixes',
        label: 'Prepend Catalog Query/Passage Prefixes',
        type: 'boolean',
        default_value: true,
      },
    ],
  },
  {
    id: 'modal_endpoint',
    name: 'Modal Serverless GPU',
    description: 'Modal @modal.fastapi_endpoint or ASGI app running GPU embeddings on demand.',
    endpoint_placeholder: 'https://your-org--vectraforge-embed.modal.run',
    endpoint_required: true,
    default_endpoint_url: null,
    default_auth_header_name: 'Authorization',
    default_auth_header_prefix: 'Bearer ',
    requires_api_key: true,
    default_max_batch_size: 64,
    default_max_concurrent_requests: 4,
    default_read_timeout_seconds: 150,
    supports_worker_quickstart: true,
    config_fields: [
      {
        key: 'wire_format',
        label: 'Payload Format',
        type: 'select',
        default_value: 'openai',
        options: [
          { value: 'openai', label: 'OpenAI Compatible' },
          { value: 'modal_native', label: 'Modal Native ({model, inputs})' },
        ],
      },
      {
        key: 'endpoint_path',
        label: 'Optional Route Path',
        type: 'text',
        placeholder: '/v1/embeddings',
        help: 'Leave empty if endpoint URL already points directly to the @fastapi_endpoint.',
      },
      {
        key: 'apply_catalog_prefixes',
        label: 'Prepend Catalog Query/Passage Prefixes',
        type: 'boolean',
        default_value: true,
      },
    ],
  },
  {
    id: 'cloudflare_workers_ai',
    name: 'Cloudflare Workers AI',
    description:
      'Serverless Cloudflare edge inference for @cf/baai/bge-* models with automatic catalog model ID mapping.',
    endpoint_placeholder: 'https://api.cloudflare.com/client/v4',
    endpoint_required: false,
    default_endpoint_url: 'https://api.cloudflare.com/client/v4',
    default_auth_header_name: 'Authorization',
    default_auth_header_prefix: 'Bearer ',
    requires_api_key: true,
    default_max_batch_size: 64,
    default_max_concurrent_requests: 4,
    default_read_timeout_seconds: 60,
    supports_worker_quickstart: false,
    config_fields: [
      {
        key: 'account_id',
        label: 'Cloudflare Account ID',
        type: 'text',
        required: true,
        placeholder: '32-char Cloudflare account ID',
      },
      {
        key: 'apply_catalog_prefixes',
        label: 'Prepend Catalog Query/Passage Prefixes',
        type: 'boolean',
        default_value: true,
      },
    ],
  },
  {
    id: 'openai_compatible',
    name: 'OpenAI-Compatible GPU Server',
    description: 'Any remote vLLM, Infinity, Text-Generation-Inference, or Ollama /v1 endpoint.',
    endpoint_placeholder: 'https://gpu.your-domain.com/v1',
    endpoint_required: true,
    default_endpoint_url: null,
    default_auth_header_name: 'Authorization',
    default_auth_header_prefix: 'Bearer ',
    requires_api_key: false,
    default_max_batch_size: 64,
    default_max_concurrent_requests: 4,
    default_read_timeout_seconds: 120,
    supports_worker_quickstart: false,
    config_fields: [
      {
        key: 'apply_catalog_prefixes',
        label: 'Prepend Catalog Query/Passage Prefixes',
        type: 'boolean',
        default_value: true,
      },
    ],
  },
  {
    id: 'custom_http',
    name: 'Custom HTTP (SageMaker / Cloud Run / Azure ML)',
    description:
      'Typed JSON AST request templating and dot/bracket path vector extraction for bespoke GPU endpoints.',
    endpoint_placeholder: 'https://ml-gateway.your-company.com/embed',
    endpoint_required: true,
    default_endpoint_url: null,
    default_auth_header_name: 'Authorization',
    default_auth_header_prefix: 'Bearer ',
    requires_api_key: false,
    default_max_batch_size: 32,
    default_max_concurrent_requests: 2,
    default_read_timeout_seconds: 120,
    supports_worker_quickstart: false,
    config_fields: [
      {
        key: 'method',
        label: 'HTTP Method',
        type: 'select',
        default_value: 'POST',
        options: [
          { value: 'POST', label: 'POST' },
          { value: 'PUT', label: 'PUT' },
        ],
      },
      {
        key: 'body_template',
        label: 'JSON Body Template',
        type: 'json',
        default_value: { model: '{{model_id}}', input: '{{texts}}' },
        help: 'Supports {{model_id}}, {{texts}}, {{mode}}, and {{target_dim}}.',
      },
      {
        key: 'response_vectors_path',
        label: 'Response Vectors Path',
        type: 'text',
        placeholder: 'predictions.vectors',
        help: 'Dot/bracket path to the returned vectors array.',
      },
      {
        key: 'apply_catalog_prefixes',
        label: 'Prepend Catalog Query/Passage Prefixes',
        type: 'boolean',
        default_value: true,
      },
    ],
  },
]);

export const PROVIDER_CATALOG_MAP = new Map(
  EMBEDDING_COMPUTE_PROVIDERS_CATALOG.map((item) => [item.id, item])
);

function badRequest(message, code = 'VALIDATION_ERROR') {
  const err = new Error(message);
  err.status = 400;
  err.code = code;
  return err;
}

function parseNumberInRange(value, field, min, max, { integer = false } = {}) {
  const num = Number(value);
  if (!Number.isFinite(num) || (integer && !Number.isInteger(num)) || num < min || num > max) {
    throw badRequest(
      `${field} must be a${integer ? 'n integer' : ' number'} between ${min} and ${max}.`
    );
  }
  return integer ? num : Number(num.toFixed(2));
}

function sanitizeHeadersMap(raw) {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw badRequest('custom_headers must be a JSON object of string header pairs.');
  }
  const clean = {};
  for (const [k, v] of Object.entries(raw)) {
    const key = String(k || '').trim();
    const val = String(v ?? '').trim();
    if (!key) continue;
    if (/[\r\n\0]/.test(key) || /[\r\n\0]/.test(val)) {
      throw badRequest('custom_headers contain forbidden control characters.');
    }
    clean[key] = val;
  }
  return clean;
}

function sanitizeStringMap(raw, fieldName) {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw badRequest(`${fieldName} must be a JSON object of string mappings.`);
  }
  const clean = {};
  for (const [k, v] of Object.entries(raw)) {
    const key = String(k || '').trim();
    const val = String(v ?? '').trim();
    if (key && val) {
      clean[key] = val;
    }
  }
  return clean;
}

function getAllowedInternalModelHosts() {
  const raw = process.env.ALLOWED_INTERNAL_MODEL_HOSTS || 'localhost,127.0.0.1,host.docker.internal';
  return new Set(
    raw
      .split(',')
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean)
  );
}

export async function validateComputeEndpointUrl(rawUrl, options = {}) {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (trimmed.length < 8 || trimmed.length > 512) {
    throw badRequest('endpoint_url must be between 8 and 512 characters.', 'INVALID_ENDPOINT_URL');
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw badRequest('endpoint_url must be a valid HTTP or HTTPS URL.', 'INVALID_ENDPOINT_URL');
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  const allowPrivateModelUrls =
    options.allowPrivate !== undefined
      ? Boolean(options.allowPrivate)
      : String(process.env.ALLOW_PRIVATE_MODEL_URLS || 'false').trim().toLowerCase() === 'true';
  const allowedHosts = options.allowedHosts || getAllowedInternalModelHosts();

  // Always block cloud metadata and link-local addresses even if private hosts are allowlisted.
  if (host === 'metadata.google.internal' || (net.isIP(host) && isPrivateOrRestrictedIp(host))) {
    const isLinkLocal = host.startsWith('169.254.') || host.startsWith('fe80:');
    if (isLinkLocal || host === 'metadata.google.internal') {
      throw badRequest(
        `Blocked restricted metadata/link-local endpoint '${host}' (SSRF policy).`,
        'SSRF_BLOCKED'
      );
    }
  }

  const allowThisPrivateHost = allowPrivateModelUrls && allowedHosts.has(host);
  return validateBackupEndpointUrl(trimmed, {
    allowPrivate: allowThisPrivateHost,
    lookupFn: options.lookupFn,
  });
}

export async function validateAndNormalizeTargetPayload(
  body,
  { isUpdate = false, existing = null, urlOptions = {} } = {}
) {
  const payload = body && typeof body === 'object' ? body : {};
  const providerRaw =
    payload.provider !== undefined
      ? String(payload.provider).trim().toLowerCase()
      : existing?.provider;

  const catalogMeta = PROVIDER_CATALOG_MAP.get(providerRaw);
  if (!catalogMeta) {
    throw badRequest(`Unsupported embedding compute provider '${providerRaw}'.`);
  }

  const nameRaw =
    payload.name !== undefined ? String(payload.name).trim() : existing?.name || '';
  if (nameRaw.length < 2 || nameRaw.length > 100) {
    throw badRequest('Compute target name must be between 2 and 100 characters.');
  }

  let endpointRaw =
    payload.endpoint_url !== undefined
      ? String(payload.endpoint_url).trim()
      : existing?.endpoint_url || '';
  if (!endpointRaw && catalogMeta.default_endpoint_url) {
    endpointRaw = catalogMeta.default_endpoint_url;
  }
  const endpointUrl = await validateComputeEndpointUrl(endpointRaw, urlOptions);

  const authHeaderName =
    payload.auth_header_name !== undefined
      ? String(payload.auth_header_name).trim() || catalogMeta.default_auth_header_name
      : existing?.auth_header_name || catalogMeta.default_auth_header_name;
  if (/[\r\n\0]/.test(authHeaderName)) {
    throw badRequest('auth_header_name contains forbidden control characters.');
  }

  const authHeaderPrefix =
    payload.auth_header_prefix !== undefined
      ? String(payload.auth_header_prefix)
      : existing?.auth_header_prefix ?? catalogMeta.default_auth_header_prefix;
  if (/[\r\n\0]/.test(authHeaderPrefix)) {
    throw badRequest('auth_header_prefix contains forbidden control characters.');
  }

  const customHeaders =
    payload.custom_headers !== undefined
      ? sanitizeHeadersMap(payload.custom_headers)
      : existing?.custom_headers || {};

  const providerConfig =
    payload.provider_config !== undefined
      ? payload.provider_config && typeof payload.provider_config === 'object' && !Array.isArray(payload.provider_config)
        ? payload.provider_config
        : (() => {
            throw badRequest('provider_config must be a JSON object.');
          })()
      : existing?.provider_config || {};

  if (providerRaw === 'cloudflare_workers_ai') {
    const accountId = String(providerConfig.account_id || '').trim();
    if (!accountId && !endpointUrl.includes('/accounts/')) {
      throw badRequest(
        'Cloudflare Workers AI targets require provider_config.account_id.'
      );
    }
  }

  const modelOverrides =
    payload.model_overrides !== undefined
      ? sanitizeStringMap(payload.model_overrides, 'model_overrides')
      : existing?.model_overrides || {};

  const maxBatchSize =
    payload.max_batch_size !== undefined
      ? parseNumberInRange(payload.max_batch_size, 'max_batch_size', 1, 512, { integer: true })
      : existing?.max_batch_size ?? catalogMeta.default_max_batch_size;

  const maxConcurrentRequests =
    payload.max_concurrent_requests !== undefined
      ? parseNumberInRange(payload.max_concurrent_requests, 'max_concurrent_requests', 1, 16, {
          integer: true,
        })
      : existing?.max_concurrent_requests ?? catalogMeta.default_max_concurrent_requests;

  const connectTimeoutSeconds =
    payload.connect_timeout_seconds !== undefined
      ? parseNumberInRange(payload.connect_timeout_seconds, 'connect_timeout_seconds', 1, 60)
      : Number(existing?.connect_timeout_seconds ?? 10);

  const readTimeoutSeconds =
    payload.read_timeout_seconds !== undefined
      ? parseNumberInRange(payload.read_timeout_seconds, 'read_timeout_seconds', 5, 300)
      : Number(existing?.read_timeout_seconds ?? catalogMeta.default_read_timeout_seconds);

  const isEnabled =
    payload.is_enabled !== undefined
      ? Boolean(payload.is_enabled)
      : isUpdate && existing
        ? Boolean(existing.is_enabled)
        : true;

  const rawApiKey = typeof payload.api_key === 'string' ? payload.api_key.trim() : '';

  return {
    name: nameRaw,
    provider: providerRaw,
    endpoint_url: endpointUrl,
    auth_header_name: authHeaderName,
    auth_header_prefix: authHeaderPrefix,
    custom_headers: customHeaders,
    provider_config: providerConfig,
    model_overrides: modelOverrides,
    max_batch_size: maxBatchSize,
    max_concurrent_requests: maxConcurrentRequests,
    connect_timeout_seconds: connectTimeoutSeconds,
    read_timeout_seconds: readTimeoutSeconds,
    is_enabled: isEnabled,
    api_key: rawApiKey || null,
    clear_api_key: payload.clear_api_key === true,
  };
}
