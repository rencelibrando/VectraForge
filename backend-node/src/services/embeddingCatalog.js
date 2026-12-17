/**
 * Workspace-scoped embedding model catalog resolution service.
 *
 * Shared by internal Console (`GET /api/models/embeddings`) and the external
 * Developer API (`GET /v1/models/embeddings`) so catalog readiness logic never drifts.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { ragFetch } from '../utils/ragClient.js';
import { dbPool } from './db.js';

const PLATFORM_API_KEY_ENV = Object.freeze({
  openai: 'PLATFORM_OPENAI_API_KEY',
  google_gemini: 'PLATFORM_GEMINI_API_KEY',
  cohere: 'PLATFORM_COHERE_API_KEY',
  voyage: 'PLATFORM_VOYAGE_API_KEY',
  jina: 'PLATFORM_JINA_API_KEY',
  mistral: 'PLATFORM_MISTRAL_API_KEY',
});

function isRemoteCodeAllowed() {
  return String(process.env.ALLOW_TRUST_REMOTE_CODE_MODELS || 'false').trim().toLowerCase() === 'true';
}

function isHfOfflineMode() {
  return (
    String(process.env.HF_HUB_OFFLINE || '0').trim() === '1' ||
    String(process.env.TRANSFORMERS_OFFLINE || '0').trim() === '1'
  );
}

function getHfHubCacheDir() {
  const explicit = (process.env.HUGGINGFACE_HUB_CACHE || '').trim();
  if (explicit) return explicit;
  const hfHome = (process.env.HF_HOME || '').trim();
  if (hfHome) return path.join(hfHome, 'hub');
  return path.join(os.homedir(), '.cache', 'huggingface', 'hub');
}

const CATALOG_CACHE_TTL_MS = 300_000;
const HF_CACHE_CHECK_TTL_MS = 60_000;

let cachedCatalogRows = null;
let cachedCatalogExpiresAt = 0;
const hfCacheStatusMap = new Map();

export function invalidateEmbeddingCatalogCache() {
  cachedCatalogRows = null;
  cachedCatalogExpiresAt = 0;
  hfCacheStatusMap.clear();
}

/**
 * Check whether a Hugging Face local embedding model snapshot exists on disk (sync helper).
 *
 * @param {string} modelName
 * @param {string} [cacheDir]
 * @returns {boolean}
 */
export function isLocalHfModelCached(modelName, cacheDir = getHfHubCacheDir()) {
  if (!modelName) return false;
  const folder = `models--${String(modelName).trim().replace(/\//g, '--')}`;
  const snapshotsDir = path.join(cacheDir, folder, 'snapshots');
  try {
    const entries = fs.readdirSync(snapshotsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      try {
        const files = fs.readdirSync(path.join(snapshotsDir, entry.name), { withFileTypes: true });
        if (files.some((item) => item.isFile() || item.isSymbolicLink())) {
          return true;
        }
      } catch {
        continue;
      }
    }
    return false;
  } catch {
    return false;
  }
}

async function isLocalHfModelCachedAsync(modelName, cacheDir = getHfHubCacheDir()) {
  if (!modelName) return false;
  const key = `${cacheDir}|${String(modelName).trim()}`;
  const now = Date.now();
  const cached = hfCacheStatusMap.get(key);
  if (cached && now < cached.expiresAt) {
    return cached.value;
  }
  const folder = `models--${String(modelName).trim().replace(/\//g, '--')}`;
  const snapshotsDir = path.join(cacheDir, folder, 'snapshots');
  let found = false;
  try {
    const entries = await fs.promises.readdir(snapshotsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      try {
        const files = await fs.promises.readdir(path.join(snapshotsDir, entry.name), {
          withFileTypes: true,
        });
        if (files.some((item) => item.isFile() || item.isSymbolicLink())) {
          found = true;
          break;
        }
      } catch {
        continue;
      }
    }
  } catch {
    found = false;
  }
  if (hfCacheStatusMap.size > 200) {
    hfCacheStatusMap.clear();
  }
  hfCacheStatusMap.set(key, { value: found, expiresAt: now + HF_CACHE_CHECK_TTL_MS });
  return found;
}

async function fetchLiveRuntimeOverrides() {
  try {
    const res = await dbPool.query(
      `SELECT embedding_device,
              allow_trust_remote_code_models,
              hf_hub_offline,
              transformers_offline,
              embedding_compute_mode,
              default_embedding_compute_target_id,
              embedding_compute_fallback_policy
         FROM public.platform_runtime_settings
        WHERE id = 'default'
        LIMIT 1`
    );
    return res.rows?.[0] || null;
  } catch {
    return null;
  }
}

async function fetchComputeRoutingSnapshot(workspaceId = null) {
  try {
    const [platformTargetsRes, platformRoutesRes, wsSettingsRes, wsTargetsRes, wsRoutesRes] =
      await Promise.all([
        dbPool.query(
          `SELECT id, name, is_enabled, last_test_status
             FROM public.embedding_compute_targets`
        ),
        dbPool.query(
          `SELECT model_id, target_id
             FROM public.embedding_compute_routes`
        ),
        workspaceId
          ? dbPool.query(
              `SELECT embedding_compute_mode,
                      default_embedding_compute_target_id,
                      embedding_compute_fallback_policy
                 FROM public.workspace_embedding_compute_settings
                WHERE workspace_id = $1::uuid
                LIMIT 1`,
              [workspaceId]
            )
          : Promise.resolve({ rows: [] }),
        workspaceId
          ? dbPool.query(
              `SELECT id, name, is_enabled, last_test_status
                 FROM public.workspace_embedding_compute_targets
                WHERE workspace_id = $1::uuid`,
              [workspaceId]
            )
          : Promise.resolve({ rows: [] }),
        workspaceId
          ? dbPool.query(
              `SELECT model_id, target_id
                 FROM public.workspace_embedding_compute_routes
                WHERE workspace_id = $1::uuid`,
              [workspaceId]
            )
          : Promise.resolve({ rows: [] }),
      ]);
    return {
      platformTargets: platformTargetsRes.rows || [],
      platformRoutes: platformRoutesRes.rows || [],
      wsSettings: wsSettingsRes.rows[0] || null,
      wsTargets: wsTargetsRes.rows || [],
      wsRoutes: wsRoutesRes.rows || [],
    };
  } catch {
    return {
      platformTargets: [],
      platformRoutes: [],
      wsSettings: null,
      wsTargets: [],
      wsRoutes: [],
    };
  }
}

async function fetchPythonLocalCacheStatus(workspaceId, requestId) {
  try {
    const headers = workspaceId ? { 'x-workspace-id': String(workspaceId) } : {};
    const resp = await ragFetch('/models/embeddings', {
      method: 'GET',
      headers,
      timeoutMs: 1500,
      requestId,
    });
    if (!resp.ok) return null;
    const payload = await resp.json();
    if (!payload || !Array.isArray(payload.models)) return null;
    const cacheMap = new Map();
    for (const model of payload.models) {
      if (model?.deployment_type === 'local' && typeof model.is_downloaded === 'boolean') {
        cacheMap.set(model.model_name, model.is_downloaded);
      }
    }
    return {
      cacheMap,
      runtime: payload.runtime || null,
    };
  } catch {
    return null;
  }
}

async function loadEnabledCatalogRows() {
  const now = Date.now();
  if (cachedCatalogRows && now < cachedCatalogExpiresAt) {
    return cachedCatalogRows;
  }
  const res = await dbPool.query(
    `SELECT
       id,
       provider,
       model_name,
       display_name,
       dimensions,
       max_tokens,
       deployment_type,
       languages,
       query_prefix,
       passage_prefix,
       supports_matryoshka,
       matryoshka_dims,
       requires_api_key,
       requires_remote_code,
       estimated_cost_per_1m_tokens,
       recommended_for,
       is_enabled,
       metadata
     FROM public.embedding_models
     WHERE is_enabled = TRUE
     ORDER BY
       CASE deployment_type
         WHEN 'local' THEN 1
         WHEN 'cloud_api' THEN 2
         ELSE 3
       END,
       display_name ASC`
  );
  cachedCatalogRows = res.rows || [];
  cachedCatalogExpiresAt = now + CATALOG_CACHE_TTL_MS;
  return cachedCatalogRows;
}

function hasPlatformApiKey(provider) {
  const envName = PLATFORM_API_KEY_ENV[String(provider || '').toLowerCase()];
  if (!envName) return false;
  return Boolean((process.env[envName] || '').trim());
}

/**
 * Load enabled embedding models merged with workspace custom embedding connections
 * and runtime readiness indicators. Never selects or exposes `encrypted_api_key`.
 *
 * @param {string} workspaceId
 * @param {{ requestId?: string, skipPythonProbe?: boolean }} [options]
 * @returns {Promise<{ models: Array<Record<string, unknown>>, runtime: Record<string, unknown> }>}
 */
export async function listWorkspaceEmbeddingModels(workspaceId, options = {}) {
  const [catalogRows, connRes, wsRes, runtimeRow, computeSnapshot, pySnapshot] = await Promise.all([
    loadEnabledCatalogRows(),
    dbPool.query(
      `SELECT
         id,
         name,
         purpose,
         provider,
         base_url,
         model_id,
         api_key_hint,
         embedding_dim,
         is_default,
         last_test_status
       FROM public.llm_connections
       WHERE workspace_id = $1::uuid
       ORDER BY is_default DESC, created_at ASC`,
      [workspaceId]
    ),
    dbPool.query(
      `SELECT settings FROM public.workspaces WHERE id = $1::uuid LIMIT 1`,
      [workspaceId]
    ),
    fetchLiveRuntimeOverrides(),
    fetchComputeRoutingSnapshot(workspaceId),
    options.skipPythonProbe
      ? Promise.resolve(null)
      : fetchPythonLocalCacheStatus(workspaceId, options.requestId),
  ]);

  const wsSettings =
    wsRes.rows[0]?.settings && typeof wsRes.rows[0].settings === 'object'
      ? wsRes.rows[0].settings
      : {};
  const defaultEmbedModelId =
    typeof wsSettings.default_embedding_model_id === 'string'
      ? wsSettings.default_embedding_model_id
      : null;
  const defaultEmbedConnId =
    typeof wsSettings.default_embedding_connection_id === 'string'
      ? wsSettings.default_embedding_connection_id
      : null;

  const wsComputeSettings = computeSnapshot?.wsSettings || null;
  const wsMode = wsComputeSettings?.embedding_compute_mode || 'inherit_platform';
  const useWorkspaceCompute = Boolean(wsComputeSettings && wsMode !== 'inherit_platform');

  const computeMode = useWorkspaceCompute
    ? wsMode
    : pySnapshot?.runtime?.embedding_compute_mode ||
      runtimeRow?.embedding_compute_mode ||
      'local_only';
  const defaultComputeTargetId = useWorkspaceCompute
    ? wsComputeSettings?.default_embedding_compute_target_id ?? null
    : pySnapshot?.runtime?.default_embedding_compute_target_id ??
      runtimeRow?.default_embedding_compute_target_id ??
      null;
  const computeFallbackPolicy = useWorkspaceCompute
    ? wsComputeSettings?.embedding_compute_fallback_policy || 'fail_closed'
    : pySnapshot?.runtime?.embedding_compute_fallback_policy ||
      runtimeRow?.embedding_compute_fallback_policy ||
      'fail_closed';

  const activeTargets = useWorkspaceCompute
    ? computeSnapshot?.wsTargets || []
    : computeSnapshot?.platformTargets || [];
  const activeRoutes = useWorkspaceCompute
    ? computeSnapshot?.wsRoutes || []
    : computeSnapshot?.platformRoutes || [];

  const computeTargetMap = new Map(activeTargets.map((t) => [String(t.id), t]));
  const computeRouteMap = new Map(
    activeRoutes.map((r) => [String(r.model_id), String(r.target_id)])
  );

  const embeddingDevice = (
    pySnapshot?.runtime?.embedding_device ||
    runtimeRow?.embedding_device ||
    process.env.EMBEDDING_DEVICE ||
    'cpu'
  )
    .trim()
    .toLowerCase();
  const allowRemoteCode =
    typeof pySnapshot?.runtime?.allow_remote_code === 'boolean'
      ? pySnapshot.runtime.allow_remote_code
      : typeof runtimeRow?.allow_trust_remote_code_models === 'boolean'
        ? runtimeRow.allow_trust_remote_code_models
        : isRemoteCodeAllowed();
  const offlineMode =
    typeof pySnapshot?.runtime?.hf_hub_offline === 'boolean'
      ? pySnapshot.runtime.hf_hub_offline
      : typeof runtimeRow?.hf_hub_offline === 'boolean' ||
          typeof runtimeRow?.transformers_offline === 'boolean'
        ? Boolean(runtimeRow?.hf_hub_offline) || Boolean(runtimeRow?.transformers_offline)
        : isHfOfflineMode();

  const workspaceConns = connRes.rows || [];
  const providerKeyMap = new Map();
  for (const conn of workspaceConns) {
    if (!conn.api_key_hint) continue;
    const existing = providerKeyMap.get(conn.provider);
    if (!existing || conn.purpose === 'embedding') {
      providerKeyMap.set(conn.provider, conn);
    }
  }

  const customEmbeddingConns = workspaceConns.filter((c) => c.purpose === 'embedding');

  const localCachedMap = new Map();
  const localRows = catalogRows.filter((row) => row.deployment_type === 'local');
  const checks = await Promise.all(
    localRows.map(async (row) => {
      if (pySnapshot?.cacheMap?.has(row.model_name)) {
        return [row.model_name, Boolean(pySnapshot.cacheMap.get(row.model_name))];
      }
      return [row.model_name, await isLocalHfModelCachedAsync(row.model_name)];
    })
  );
  for (const [name, cached] of checks) {
    localCachedMap.set(name, cached);
  }

  const models = catalogRows.map((row) => {
    const deploymentType = row.deployment_type;
    let isReady = true;
    let isDownloaded = null;
    let readinessReason = null;
    let connectedKeyHint = null;
    let connectionId = null;
    let executionMode = 'local';
    let computeTargetId = null;
    let computeTargetName = null;

    if (deploymentType === 'local') {
      isDownloaded = Boolean(localCachedMap.get(row.model_name));
      const explicitTargetId = computeRouteMap.get(row.id) || null;
      const shouldOffload =
        computeMode === 'offload_all_local' ||
        (computeMode === 'offload_selected' && Boolean(explicitTargetId));

      if (shouldOffload) {
        executionMode = 'remote_compute';
        const resolvedTargetId =
          explicitTargetId || (computeMode === 'offload_all_local' ? defaultComputeTargetId : null);
        const target = resolvedTargetId ? computeTargetMap.get(String(resolvedTargetId)) : null;
        computeTargetId = resolvedTargetId ? String(resolvedTargetId) : null;
        computeTargetName = target?.name || null;

        if (!resolvedTargetId || !target) {
          isReady = false;
          readinessReason =
            'Offload mode is active, but no valid remote compute target is assigned.';
        } else if (!target.is_enabled) {
          isReady = false;
          readinessReason = `Assigned remote compute target '${target.name}' is disabled.`;
        } else if (target.last_test_status === 'error') {
          isReady = false;
          readinessReason = `Assigned remote compute target '${target.name}' failed its last health probe.`;
        } else {
          isReady = true;
          readinessReason = null;
        }
      } else {
        if (row.requires_remote_code && !allowRemoteCode) {
          isReady = false;
          readinessReason =
            'Requires ALLOW_TRUST_REMOTE_CODE_MODELS=true on the RAG engine.';
        } else if (offlineMode && !isDownloaded) {
          isReady = false;
          readinessReason =
            'Offline mode enabled (HF_HUB_OFFLINE=1) and model is not pre-cached locally.';
        }
      }
    } else if (deploymentType === 'cloud_api') {
      const wsConn = providerKeyMap.get(row.provider);
      if (wsConn) {
        isReady = true;
        connectedKeyHint = wsConn.api_key_hint;
        connectionId = wsConn.purpose === 'embedding' ? wsConn.id : null;
      } else if (hasPlatformApiKey(row.provider)) {
        isReady = true;
        connectedKeyHint = 'platform-managed';
      } else {
        isReady = false;
        readinessReason = `Add a ${row.provider} API key in Models & APIs to enable this model.`;
      }
    } else if (deploymentType === 'custom_api') {
      isReady = customEmbeddingConns.length > 0;
      if (!isReady) {
        readinessReason =
          'Configure a custom embedding connection in Models & APIs first.';
      }
    }

    return {
      id: row.id,
      provider: row.provider,
      model_name: row.model_name,
      display_name: row.display_name,
      dimensions: Number(row.dimensions),
      max_tokens: Number(row.max_tokens),
      deployment_type: deploymentType,
      languages: row.languages,
      query_prefix: row.query_prefix || '',
      passage_prefix: row.passage_prefix || '',
      supports_matryoshka: Boolean(row.supports_matryoshka),
      matryoshka_dims: Array.isArray(row.matryoshka_dims)
        ? row.matryoshka_dims.map(Number)
        : [],
      requires_api_key: Boolean(row.requires_api_key),
      requires_remote_code: Boolean(row.requires_remote_code),
      estimated_cost_per_1m_tokens: Number(row.estimated_cost_per_1m_tokens || 0),
      recommended_for: row.recommended_for || '',
      is_enabled: Boolean(row.is_enabled),
      is_default: Boolean(
        defaultEmbedModelId &&
          defaultEmbedModelId === row.id &&
          (deploymentType !== 'custom_api' || !defaultEmbedConnId)
      ),
      is_ready: isReady,
      is_downloaded: isDownloaded,
      readiness_reason: readinessReason,
      connected_key_hint: connectedKeyHint,
      connection_id: connectionId,
      execution_mode: executionMode,
      compute_target_id: computeTargetId,
      compute_target_name: computeTargetName,
      metadata: row.metadata || {},
    };
  });

  for (const conn of customEmbeddingConns) {
    if (!conn.embedding_dim) continue;
    const isDefaultConn = Boolean(
      defaultEmbedConnId
        ? defaultEmbedConnId === conn.id
        : conn.is_default
    );
    models.push({
      id: 'custom/openai-compatible',
      catalog_model_id: 'custom/openai-compatible',
      connection_id: conn.id,
      provider: conn.provider,
      model_name: conn.model_id,
      display_name: `${conn.name} (${conn.model_id})`,
      dimensions: Number(conn.embedding_dim),
      max_tokens: 8192,
      deployment_type: 'custom_api',
      languages: 'Any',
      query_prefix: '',
      passage_prefix: '',
      supports_matryoshka: false,
      matryoshka_dims: [],
      requires_api_key: false,
      requires_remote_code: false,
      estimated_cost_per_1m_tokens: 0,
      recommended_for: `Workspace custom endpoint (${conn.base_url || conn.provider})`,
      is_enabled: true,
      is_default: isDefaultConn,
      is_ready: conn.last_test_status !== 'error',
      is_downloaded: null,
      readiness_reason:
        conn.last_test_status === 'error'
          ? 'Last connection probe failed; re-test in Models & APIs.'
          : null,
      connected_key_hint: conn.api_key_hint || null,
      metadata: {
        is_workspace_connection: true,
        last_test_status: conn.last_test_status,
      },
    });
  }

  return {
    models,
    runtime: {
      embedding_device: embeddingDevice,
      allow_remote_code: allowRemoteCode,
      hf_hub_offline: offlineMode,
      embedding_compute_mode: computeMode,
      embedding_compute_fallback_policy: computeFallbackPolicy,
      default_embedding_compute_target_id: defaultComputeTargetId,
    },
  };
}
