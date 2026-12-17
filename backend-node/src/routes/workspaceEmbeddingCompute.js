/**
 * Workspace-Scoped Embedding Compute Offload API (/api/workspaces/:workspaceId/embedding-compute/*).
 *
 * Protected by requireAuth + requireWorkspaceRole(['owner']).
 * Allows each workspace owner to configure dedicated remote GPU embedding targets
 * and per-model routing (or 'inherit_platform'), strictly isolated per workspace.
 */

import crypto from 'node:crypto';
import express from 'express';
import { requireAuth } from '../middleware/auth.js';
import { isValidUuid, requireWorkspaceRole } from '../middleware/workspaceAuth.js';
import { extractAuditActor, recordWorkspaceAuditEvent } from '../services/auditLogger.js';
import { dbPool } from '../services/db.js';
import { invalidateEmbeddingCatalogCache } from '../services/embeddingCatalog.js';
import {
  EMBEDDING_COMPUTE_PROVIDERS_CATALOG,
  buildWorkspaceEmbeddingComputeCredentialAad,
  maskComputeSecretHint,
  validateAndNormalizeTargetPayload,
} from '../services/embeddingComputeProviders.js';
import { createInternalRateLimiter } from '../services/rateLimitStore.js';
import { encryptSecret } from '../utils/crypto.js';
import { ragFetch } from '../utils/ragClient.js';

const router = express.Router({ mergeParams: true });

const computeWriteLimiter = createInternalRateLimiter({
  routeKey: 'workspace-embedding-compute',
  limitRpm: 30,
});

const ALLOWED_MODES = new Set([
  'inherit_platform',
  'local_only',
  'offload_all_local',
  'offload_selected',
]);
const ALLOWED_FALLBACK_POLICIES = new Set(['fail_closed', 'fallback_to_local']);

const PUBLIC_TARGET_COLUMNS = `
  id, workspace_id, name, provider, endpoint_url, credentials_hint, auth_header_name,
  auth_header_prefix, custom_headers, provider_config, model_overrides,
  max_batch_size, max_concurrent_requests, connect_timeout_seconds,
  read_timeout_seconds, is_enabled, last_tested_at, last_test_status,
  last_test_error, last_probe_latency_ms, verified_models,
  created_by, created_at, updated_at
`;

function badRequest(message, code = 'VALIDATION_ERROR') {
  const err = new Error(message);
  err.status = 400;
  err.code = code;
  return err;
}

async function auditWorkspaceCompute(req, action, resourceId, summary, diffMetadata = {}) {
  const actor = extractAuditActor(req);
  await recordWorkspaceAuditEvent({
    workspaceId: req.workspaceId,
    actorUserId: actor.actorUserId,
    actorEmail: actor.actorEmail,
    actorType: actor.actorType,
    action,
    resourceType: 'workspace_embedding_compute',
    resourceId,
    summary,
    diffMetadata,
    ipAddress: actor.ipAddress,
    requestId: actor.requestId,
  }).catch(() => {});
}

async function fetchPythonComputeStatus(workspaceId, requestId) {
  try {
    const resp = await ragFetch(
      `/system/embedding-compute/status?workspace_id=${encodeURIComponent(workspaceId)}`,
      { method: 'GET', timeoutMs: 4000, requestId }
    );
    if (!resp.ok) {
      return { pythonReachable: false, liveTelemetry: null };
    }
    return {
      pythonReachable: true,
      liveTelemetry: await resp.json(),
    };
  } catch {
    return { pythonReachable: false, liveTelemetry: null };
  }
}

async function reloadPythonCompute(workspaceId, requestId) {
  try {
    const resp = await ragFetch(
      `/system/embedding-compute/reload?workspace_id=${encodeURIComponent(workspaceId)}`,
      { method: 'POST', timeoutMs: 6000, requestId }
    );
    if (!resp.ok) {
      return { liveApplied: false, liveTelemetry: null };
    }
    return {
      liveApplied: true,
      liveTelemetry: await resp.json(),
    };
  } catch {
    return { liveApplied: false, liveTelemetry: null };
  }
}

// GET /api/workspaces/:workspaceId/embedding-compute/providers
router.get('/providers', requireAuth, requireWorkspaceRole(['owner']), (_req, res) => {
  return res.json({ providers: EMBEDDING_COMPUTE_PROVIDERS_CATALOG });
});

// GET /api/workspaces/:workspaceId/embedding-compute/state
router.get('/state', requireAuth, requireWorkspaceRole(['owner']), async (req, res, next) => {
  try {
    const [settingsRes, platformSettingsRes, targetsRes, routesRes, localCatalogRes, pySnap] =
      await Promise.all([
        dbPool.query(
          `SELECT embedding_compute_mode,
                  default_embedding_compute_target_id,
                  embedding_compute_fallback_policy
             FROM public.workspace_embedding_compute_settings
            WHERE workspace_id = $1::uuid
            LIMIT 1`,
          [req.workspaceId]
        ),
        dbPool.query(
          `SELECT embedding_compute_mode, embedding_compute_fallback_policy
             FROM public.platform_runtime_settings
            WHERE id = 'default'
            LIMIT 1`
        ),
        dbPool.query(
          `SELECT ${PUBLIC_TARGET_COLUMNS}
             FROM public.workspace_embedding_compute_targets
            WHERE workspace_id = $1::uuid
            ORDER BY created_at DESC`,
          [req.workspaceId]
        ),
        dbPool.query(
          `SELECT model_id, target_id, remote_model_id, updated_by, updated_at
             FROM public.workspace_embedding_compute_routes
            WHERE workspace_id = $1::uuid
            ORDER BY model_id ASC`,
          [req.workspaceId]
        ),
        dbPool.query(
          `SELECT id, provider, model_name, display_name, dimensions, max_tokens,
                  deployment_type, languages, supports_matryoshka, matryoshka_dims,
                  requires_api_key, requires_remote_code, estimated_cost_per_1m_tokens,
                  recommended_for, is_enabled, metadata
             FROM public.embedding_models
            WHERE is_enabled = TRUE
              AND deployment_type = 'local'
            ORDER BY display_name ASC`
        ),
        fetchPythonComputeStatus(req.workspaceId, req.requestId),
      ]);

    const settingsRow = settingsRes.rows[0] || {};
    const platformRow = platformSettingsRes.rows[0] || {};
    return res.json({
      embedding_compute_mode: settingsRow.embedding_compute_mode || 'inherit_platform',
      default_embedding_compute_target_id:
        settingsRow.default_embedding_compute_target_id || null,
      embedding_compute_fallback_policy:
        settingsRow.embedding_compute_fallback_policy || 'fail_closed',
      platform_default_mode: platformRow.embedding_compute_mode || 'local_only',
      platform_default_fallback_policy:
        platformRow.embedding_compute_fallback_policy || 'fail_closed',
      targets: targetsRes.rows || [],
      routes: routesRes.rows || [],
      local_catalog_models: localCatalogRes.rows || [],
      live_telemetry: pySnap.liveTelemetry,
      python_reachable: pySnap.pythonReachable,
    });
  } catch (err) {
    return next(err);
  }
});

// PATCH /api/workspaces/:workspaceId/embedding-compute/policy
router.patch(
  '/policy',
  requireAuth,
  requireWorkspaceRole(['owner']),
  computeWriteLimiter,
  async (req, res, next) => {
    try {
      const body = req.body || {};
      const existingRes = await dbPool.query(
        `SELECT embedding_compute_mode,
                default_embedding_compute_target_id,
                embedding_compute_fallback_policy
           FROM public.workspace_embedding_compute_settings
          WHERE workspace_id = $1::uuid
          LIMIT 1`,
        [req.workspaceId]
      );
      const existing = existingRes.rows[0] || {};

      const mode =
        'embedding_compute_mode' in body
          ? String(body.embedding_compute_mode || '').trim()
          : existing.embedding_compute_mode || 'inherit_platform';
      if (!ALLOWED_MODES.has(mode)) {
        throw badRequest(
          'embedding_compute_mode must be one of: inherit_platform, local_only, offload_all_local, offload_selected.'
        );
      }

      const fallbackPolicy =
        'embedding_compute_fallback_policy' in body
          ? String(body.embedding_compute_fallback_policy || '').trim()
          : existing.embedding_compute_fallback_policy || 'fail_closed';
      if (!ALLOWED_FALLBACK_POLICIES.has(fallbackPolicy)) {
        throw badRequest(
          'embedding_compute_fallback_policy must be one of: fail_closed, fallback_to_local.'
        );
      }

      let defaultTargetId =
        'default_embedding_compute_target_id' in body
          ? body.default_embedding_compute_target_id || null
          : existing.default_embedding_compute_target_id || null;

      if (defaultTargetId !== null) {
        defaultTargetId = String(defaultTargetId).trim();
        if (!isValidUuid(defaultTargetId)) {
          throw badRequest('default_embedding_compute_target_id must be a valid UUID.');
        }
        const targetCheck = await dbPool.query(
          `SELECT id, is_enabled
             FROM public.workspace_embedding_compute_targets
            WHERE id = $1::uuid
              AND workspace_id = $2::uuid
            LIMIT 1`,
          [defaultTargetId, req.workspaceId]
        );
        if (targetCheck.rows.length === 0) {
          throw badRequest('Selected default embedding compute target does not exist in this workspace.');
        }
        if (!targetCheck.rows[0].is_enabled && mode === 'offload_all_local') {
          throw badRequest(
            'Cannot set a disabled target as default while mode is offload_all_local.'
          );
        }
      }

      if (mode === 'offload_all_local' && !defaultTargetId) {
        throw badRequest(
          'offload_all_local requires selecting a default embedding compute target.'
        );
      }

      const { rows } = await dbPool.query(
        `INSERT INTO public.workspace_embedding_compute_settings (
           workspace_id, embedding_compute_mode, default_embedding_compute_target_id,
           embedding_compute_fallback_policy, updated_by
         )
         VALUES ($1::uuid, $2, $3::uuid, $4, $5::uuid)
         ON CONFLICT (workspace_id) DO UPDATE SET
           embedding_compute_mode = EXCLUDED.embedding_compute_mode,
           default_embedding_compute_target_id = EXCLUDED.default_embedding_compute_target_id,
           embedding_compute_fallback_policy = EXCLUDED.embedding_compute_fallback_policy,
           updated_by = EXCLUDED.updated_by,
           updated_at = NOW()
         RETURNING embedding_compute_mode, default_embedding_compute_target_id, embedding_compute_fallback_policy`,
        [req.workspaceId, mode, defaultTargetId, fallbackPolicy, req.user.id]
      );

      invalidateEmbeddingCatalogCache();
      const pyReload = await reloadPythonCompute(req.workspaceId, req.requestId);

      await auditWorkspaceCompute(
        req,
        'workspace_embedding_compute.policy_updated',
        req.workspaceId,
        `Updated workspace embedding compute policy to ${mode}`,
        {
          embedding_compute_mode: mode,
          default_embedding_compute_target_id: defaultTargetId,
          embedding_compute_fallback_policy: fallbackPolicy,
        }
      );

      return res.json({
        ...rows[0],
        live_applied: pyReload.liveApplied,
        live_telemetry: pyReload.liveTelemetry,
      });
    } catch (err) {
      return next(err);
    }
  }
);

// POST /api/workspaces/:workspaceId/embedding-compute/targets
router.post(
  '/targets',
  requireAuth,
  requireWorkspaceRole(['owner']),
  computeWriteLimiter,
  async (req, res, next) => {
    try {
      // Tenants may only target public HTTPS endpoints.
      const normalized = await validateAndNormalizeTargetPayload(req.body, {
        isUpdate: false,
        urlOptions: { allowPrivate: false },
      });

      const targetId = crypto.randomUUID();
      const encryptedCredentials = normalized.api_key
        ? encryptSecret(
            normalized.api_key,
            buildWorkspaceEmbeddingComputeCredentialAad(req.workspaceId, targetId)
          )
        : null;
      const credentialsHint = normalized.api_key
        ? maskComputeSecretHint(normalized.api_key)
        : null;

      const { rows } = await dbPool.query(
        `INSERT INTO public.workspace_embedding_compute_targets (
           id, workspace_id, name, provider, endpoint_url,
           encrypted_credentials, credentials_hint,
           auth_header_name, auth_header_prefix, custom_headers,
           provider_config, model_overrides,
           max_batch_size, max_concurrent_requests,
           connect_timeout_seconds, read_timeout_seconds,
           is_enabled, created_by
         )
         VALUES (
           $1::uuid, $2::uuid, $3, $4, $5,
           $6, $7,
           $8, $9, $10::jsonb,
           $11::jsonb, $12::jsonb,
           $13, $14,
           $15, $16,
           $17, $18::uuid
         )
         RETURNING ${PUBLIC_TARGET_COLUMNS}`,
        [
          targetId,
          req.workspaceId,
          normalized.name,
          normalized.provider,
          normalized.endpoint_url,
          encryptedCredentials,
          credentialsHint,
          normalized.auth_header_name,
          normalized.auth_header_prefix,
          JSON.stringify(normalized.custom_headers),
          JSON.stringify(normalized.provider_config),
          JSON.stringify(normalized.model_overrides),
          normalized.max_batch_size,
          normalized.max_concurrent_requests,
          normalized.connect_timeout_seconds,
          normalized.read_timeout_seconds,
          normalized.is_enabled,
          req.user.id,
        ]
      );

      invalidateEmbeddingCatalogCache();
      const pyReload = await reloadPythonCompute(req.workspaceId, req.requestId);

      await auditWorkspaceCompute(
        req,
        'workspace_embedding_compute.target_created',
        targetId,
        `Created workspace compute target "${normalized.name}"`,
        { provider: normalized.provider, is_enabled: normalized.is_enabled }
      );

      return res.status(201).json({
        target: rows[0],
        live_applied: pyReload.liveApplied,
      });
    } catch (err) {
      if (err && err.code === '23505') {
        return res.status(409).json({
          error: 'An embedding compute target with that name already exists in this workspace.',
          code: 'DUPLICATE_NAME',
        });
      }
      return next(err);
    }
  }
);

// PATCH /api/workspaces/:workspaceId/embedding-compute/targets/:id
router.patch(
  '/targets/:id',
  requireAuth,
  requireWorkspaceRole(['owner']),
  computeWriteLimiter,
  async (req, res, next) => {
    try {
      const targetId = String(req.params.id || '').trim();
      if (!isValidUuid(targetId)) {
        throw badRequest('Invalid compute target ID.');
      }

      const existingRes = await dbPool.query(
        `SELECT *
           FROM public.workspace_embedding_compute_targets
          WHERE id = $1::uuid
            AND workspace_id = $2::uuid
          LIMIT 1`,
        [targetId, req.workspaceId]
      );
      if (existingRes.rows.length === 0) {
        return res.status(404).json({ error: 'Compute target not found.', code: 'NOT_FOUND' });
      }
      const existing = existingRes.rows[0];

      const normalized = await validateAndNormalizeTargetPayload(req.body, {
        isUpdate: true,
        existing,
        urlOptions: { allowPrivate: false },
      });

      let encryptedCredentials = existing.encrypted_credentials;
      let credentialsHint = existing.credentials_hint;
      if (normalized.clear_api_key) {
        encryptedCredentials = null;
        credentialsHint = null;
      } else if (normalized.api_key) {
        encryptedCredentials = encryptSecret(
          normalized.api_key,
          buildWorkspaceEmbeddingComputeCredentialAad(req.workspaceId, targetId)
        );
        credentialsHint = maskComputeSecretHint(normalized.api_key);
      }

      const { rows } = await dbPool.query(
        `UPDATE public.workspace_embedding_compute_targets
            SET name = $3,
                provider = $4,
                endpoint_url = $5,
                encrypted_credentials = $6,
                credentials_hint = $7,
                auth_header_name = $8,
                auth_header_prefix = $9,
                custom_headers = $10::jsonb,
                provider_config = $11::jsonb,
                model_overrides = $12::jsonb,
                max_batch_size = $13,
                max_concurrent_requests = $14,
                connect_timeout_seconds = $15,
                read_timeout_seconds = $16,
                is_enabled = $17,
                updated_at = NOW()
          WHERE id = $1::uuid
            AND workspace_id = $2::uuid
          RETURNING ${PUBLIC_TARGET_COLUMNS}`,
        [
          targetId,
          req.workspaceId,
          normalized.name,
          normalized.provider,
          normalized.endpoint_url,
          encryptedCredentials,
          credentialsHint,
          normalized.auth_header_name,
          normalized.auth_header_prefix,
          JSON.stringify(normalized.custom_headers),
          JSON.stringify(normalized.provider_config),
          JSON.stringify(normalized.model_overrides),
          normalized.max_batch_size,
          normalized.max_concurrent_requests,
          normalized.connect_timeout_seconds,
          normalized.read_timeout_seconds,
          normalized.is_enabled,
        ]
      );

      invalidateEmbeddingCatalogCache();
      const pyReload = await reloadPythonCompute(req.workspaceId, req.requestId);

      await auditWorkspaceCompute(
        req,
        'workspace_embedding_compute.target_updated',
        targetId,
        `Updated workspace compute target "${normalized.name}"`,
        { provider: normalized.provider, is_enabled: normalized.is_enabled }
      );

      return res.json({
        target: rows[0],
        live_applied: pyReload.liveApplied,
      });
    } catch (err) {
      if (err && err.code === '23505') {
        return res.status(409).json({
          error: 'An embedding compute target with that name already exists in this workspace.',
          code: 'DUPLICATE_NAME',
        });
      }
      return next(err);
    }
  }
);

// DELETE /api/workspaces/:workspaceId/embedding-compute/targets/:id
router.delete(
  '/targets/:id',
  requireAuth,
  requireWorkspaceRole(['owner']),
  computeWriteLimiter,
  async (req, res, next) => {
    try {
      const targetId = String(req.params.id || '').trim();
      if (!isValidUuid(targetId)) {
        throw badRequest('Invalid compute target ID.');
      }

      const [existingRes, defaultCheckRes, routeCheckRes] = await Promise.all([
        dbPool.query(
          `SELECT id, name, provider
             FROM public.workspace_embedding_compute_targets
            WHERE id = $1::uuid
              AND workspace_id = $2::uuid
            LIMIT 1`,
          [targetId, req.workspaceId]
        ),
        dbPool.query(
          `SELECT default_embedding_compute_target_id
             FROM public.workspace_embedding_compute_settings
            WHERE workspace_id = $1::uuid
            LIMIT 1`,
          [req.workspaceId]
        ),
        dbPool.query(
          `SELECT COUNT(*)::int AS cnt
             FROM public.workspace_embedding_compute_routes
            WHERE workspace_id = $1::uuid
              AND target_id = $2::uuid`,
          [req.workspaceId, targetId]
        ),
      ]);

      if (existingRes.rows.length === 0) {
        return res.status(404).json({ error: 'Compute target not found.', code: 'NOT_FOUND' });
      }

      if (defaultCheckRes.rows[0]?.default_embedding_compute_target_id === targetId) {
        return res.status(409).json({
          error:
            'This target is currently selected as the default embedding compute target. Switch or clear it before deleting.',
          code: 'TARGET_IN_USE_AS_DEFAULT',
        });
      }

      const routeCount = Number(routeCheckRes.rows[0]?.cnt || 0);
      if (routeCount > 0) {
        return res.status(409).json({
          error: `This target is referenced by ${routeCount} per-model routing rule(s). Reassign or remove those routes first.`,
          code: 'TARGET_IN_USE_BY_ROUTES',
        });
      }

      await dbPool.query(
        `DELETE FROM public.workspace_embedding_compute_targets
          WHERE id = $1::uuid
            AND workspace_id = $2::uuid`,
        [targetId, req.workspaceId]
      );

      invalidateEmbeddingCatalogCache();
      const pyReload = await reloadPythonCompute(req.workspaceId, req.requestId);

      await auditWorkspaceCompute(
        req,
        'workspace_embedding_compute.target_deleted',
        targetId,
        `Deleted workspace compute target "${existingRes.rows[0].name}"`
      );

      return res.json({ deleted: true, id: targetId, live_applied: pyReload.liveApplied });
    } catch (err) {
      return next(err);
    }
  }
);

async function runComputeProbe(req, savedTarget = null) {
  const body = req.body || {};
  const normalized = await validateAndNormalizeTargetPayload(body, {
    isUpdate: Boolean(savedTarget),
    existing: savedTarget,
    urlOptions: { allowPrivate: false },
  });

  const catalogModelId = String(body.catalog_model_id || 'BAAI/bge-m3').trim();
  const catalogRes = await dbPool.query(
    `SELECT id, model_name, dimensions
       FROM public.embedding_models
      WHERE id = $1
      LIMIT 1`,
    [catalogModelId]
  );
  const catalogRow = catalogRes.rows[0] || null;
  const expectedDim = Number(body.expected_dim || catalogRow?.dimensions || 1024);

  const probePayload = {
    workspace_id: req.workspaceId,
    target_id: savedTarget?.id || null,
    name: normalized.name,
    provider: normalized.provider,
    endpoint_url: normalized.endpoint_url,
    api_key: normalized.api_key,
    auth_header_name: normalized.auth_header_name,
    auth_header_prefix: normalized.auth_header_prefix,
    custom_headers: normalized.custom_headers,
    provider_config: normalized.provider_config,
    model_overrides: normalized.model_overrides,
    max_batch_size: normalized.max_batch_size,
    max_concurrent_requests: normalized.max_concurrent_requests,
    connect_timeout_seconds: normalized.connect_timeout_seconds,
    read_timeout_seconds: normalized.read_timeout_seconds,
    catalog_model_id: catalogModelId,
    remote_model_id:
      typeof body.remote_model_id === 'string' && body.remote_model_id.trim()
        ? body.remote_model_id.trim()
        : null,
    expected_dim: expectedDim,
  };

  const pyResp = await ragFetch('/system/embedding-compute/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(probePayload),
    timeoutMs: Math.min(180000, Math.round((normalized.read_timeout_seconds + 10) * 1000)),
    requestId: req.requestId,
  });
  if (!pyResp.ok) {
    const errBody = await pyResp.json().catch(() => ({}));
    const err = new Error(errBody.detail || errBody.error || 'Python compute probe failed.');
    err.status = pyResp.status >= 400 && pyResp.status < 500 ? pyResp.status : 502;
    err.code = 'COMPUTE_PROBE_FAILED';
    throw err;
  }
  return pyResp.json();
}

// POST /api/workspaces/:workspaceId/embedding-compute/targets/test
router.post(
  '/targets/test',
  requireAuth,
  requireWorkspaceRole(['owner']),
  computeWriteLimiter,
  async (req, res, next) => {
    try {
      const result = await runComputeProbe(req, null);
      return res.json(result);
    } catch (err) {
      return next(err);
    }
  }
);

// POST /api/workspaces/:workspaceId/embedding-compute/targets/:id/test
router.post(
  '/targets/:id/test',
  requireAuth,
  requireWorkspaceRole(['owner']),
  computeWriteLimiter,
  async (req, res, next) => {
    try {
      const targetId = String(req.params.id || '').trim();
      if (!isValidUuid(targetId)) {
        throw badRequest('Invalid compute target ID.');
      }

      const existingRes = await dbPool.query(
        `SELECT ${PUBLIC_TARGET_COLUMNS}
           FROM public.workspace_embedding_compute_targets
          WHERE id = $1::uuid
            AND workspace_id = $2::uuid
          LIMIT 1`,
        [targetId, req.workspaceId]
      );
      if (existingRes.rows.length === 0) {
        return res.status(404).json({ error: 'Compute target not found.', code: 'NOT_FOUND' });
      }
      const savedTarget = existingRes.rows[0];
      const result = await runComputeProbe(req, savedTarget);

      const nextVerified = { ...(savedTarget.verified_models || {}) };
      if (result.ok && result.catalog_model_id) {
        nextVerified[result.catalog_model_id] = {
          dimensions: result.discovered_dimensions,
          latency_ms: result.latency_ms,
          tested_at: new Date().toISOString(),
        };
      }

      const { rows } = await dbPool.query(
        `UPDATE public.workspace_embedding_compute_targets
            SET last_tested_at = NOW(),
                last_test_status = $3,
                last_test_error = $4,
                last_probe_latency_ms = $5,
                verified_models = $6::jsonb,
                updated_at = NOW()
          WHERE id = $1::uuid
            AND workspace_id = $2::uuid
          RETURNING ${PUBLIC_TARGET_COLUMNS}`,
        [
          targetId,
          req.workspaceId,
          result.ok ? 'ok' : 'error',
          result.ok ? null : String(result.error || 'Probe failed').slice(0, 400),
          Number.isFinite(Number(result.latency_ms)) ? Math.round(Number(result.latency_ms)) : null,
          JSON.stringify(nextVerified),
        ]
      );

      invalidateEmbeddingCatalogCache();
      await reloadPythonCompute(req.workspaceId, req.requestId);

      return res.json({
        ...result,
        target: rows[0],
      });
    } catch (err) {
      return next(err);
    }
  }
);

// PUT /api/workspaces/:workspaceId/embedding-compute/routes
router.put(
  '/routes',
  requireAuth,
  requireWorkspaceRole(['owner']),
  computeWriteLimiter,
  async (req, res, next) => {
    try {
      const rawRoutes = req.body?.routes;
      if (!Array.isArray(rawRoutes)) {
        throw badRequest('routes must be an array of { model_id, target_id, remote_model_id? }.');
      }

      const seenModels = new Set();
      const cleanRoutes = [];
      for (const item of rawRoutes) {
        const modelId = String(item?.model_id || '').trim();
        const targetId = String(item?.target_id || '').trim();
        const remoteModelId =
          typeof item?.remote_model_id === 'string' && item.remote_model_id.trim()
            ? item.remote_model_id.trim()
            : null;
        if (!modelId) {
          throw badRequest('Every route entry must specify model_id.');
        }
        if (seenModels.has(modelId)) {
          throw badRequest(`Duplicate route for model_id '${modelId}'.`);
        }
        if (!isValidUuid(targetId)) {
          throw badRequest(`Route target_id for '${modelId}' must be a valid UUID.`);
        }
        seenModels.add(modelId);
        cleanRoutes.push({ model_id: modelId, target_id: targetId, remote_model_id: remoteModelId });
      }

      if (cleanRoutes.length > 0) {
        const modelIds = cleanRoutes.map((r) => r.model_id);
        const targetIds = Array.from(new Set(cleanRoutes.map((r) => r.target_id)));

        const [validModelsRes, validTargetsRes] = await Promise.all([
          dbPool.query(
            `SELECT id
               FROM public.embedding_models
              WHERE id = ANY($1::text[])
                AND is_enabled = TRUE
                AND deployment_type = 'local'`,
            [modelIds]
          ),
          dbPool.query(
            `SELECT id
               FROM public.workspace_embedding_compute_targets
              WHERE workspace_id = $1::uuid
                AND id = ANY($2::uuid[])`,
            [req.workspaceId, targetIds]
          ),
        ]);

        const validModelSet = new Set(validModelsRes.rows.map((r) => r.id));
        for (const id of modelIds) {
          if (!validModelSet.has(id)) {
            throw badRequest(`Model '${id}' is not an enabled local catalog embedding model.`);
          }
        }

        const validTargetSet = new Set(validTargetsRes.rows.map((r) => r.id));
        for (const id of targetIds) {
          if (!validTargetSet.has(id)) {
            throw badRequest(`Compute target '${id}' does not exist in this workspace.`);
          }
        }
      }

      const client = await dbPool.connect();
      const savedRows = [];
      try {
        await client.query('BEGIN');
        await client.query(
          `DELETE FROM public.workspace_embedding_compute_routes
            WHERE workspace_id = $1::uuid`,
          [req.workspaceId]
        );
        for (const route of cleanRoutes) {
          const { rows } = await client.query(
            `INSERT INTO public.workspace_embedding_compute_routes (
               workspace_id, model_id, target_id, remote_model_id, updated_by
             )
             VALUES ($1::uuid, $2, $3::uuid, $4, $5::uuid)
             RETURNING model_id, target_id, remote_model_id, updated_by, updated_at`,
            [req.workspaceId, route.model_id, route.target_id, route.remote_model_id, req.user.id]
          );
          savedRows.push(rows[0]);
        }
        await client.query('COMMIT');
      } catch (txErr) {
        await client.query('ROLLBACK');
        throw txErr;
      } finally {
        client.release();
      }

      invalidateEmbeddingCatalogCache();
      const pyReload = await reloadPythonCompute(req.workspaceId, req.requestId);

      await auditWorkspaceCompute(
        req,
        'workspace_embedding_compute.routes_updated',
        req.workspaceId,
        `Updated ${savedRows.length} workspace embedding compute routing rule(s)`,
        { count: savedRows.length }
      );

      return res.json({
        routes: savedRows,
        live_applied: pyReload.liveApplied,
        live_telemetry: pyReload.liveTelemetry,
      });
    } catch (err) {
      return next(err);
    }
  }
);

export default router;
