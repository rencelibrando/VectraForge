/**
 * Platform Owner Runtime Settings API (/api/admin/me, /api/admin/runtime-settings).
 *
 * Strictly gated by requireAuth + requirePlatformOwner (except /me capability probe).
 * Persists overrides to public.platform_runtime_settings, logs high-risk actions to
 * public.platform_audit_logs, and live-syncs updates to Python /system/runtime-config.
 */

import express from 'express';
import { requireAuth } from '../middleware/auth.js';
import {
  evaluatePlatformOwner,
  recordPlatformAuditLog,
  requirePlatformOwner,
  resolveOptionalWorkspaceId,
} from '../middleware/platformOwnerAuth.js';
import { dbPool } from '../services/db.js';
import { invalidateEmbeddingCatalogCache } from '../services/embeddingCatalog.js';
import { createInternalRateLimiter } from '../services/rateLimitStore.js';
import { ragFetch } from '../utils/ragClient.js';

const router = express.Router();

const adminWriteLimiter = createInternalRateLimiter({
  routeKey: 'admin-runtime-write',
  limitRpm: 30,
});

const ALLOWED_DEVICES = new Set(['cpu', 'auto', 'cuda', 'mps']);

function badRequest(message, code = 'VALIDATION_ERROR') {
  const err = new Error(message);
  err.status = 400;
  err.code = code;
  return err;
}

function parseIntInRange(value, field, min, max) {
  const num = Number(value);
  if (!Number.isInteger(num) || num < min || num > max) {
    throw badRequest(`${field} must be an integer between ${min} and ${max}.`);
  }
  return num;
}

function parseBooleanField(value, field) {
  if (typeof value !== 'boolean') {
    throw badRequest(`${field} must be a boolean.`);
  }
  return value;
}

async function fetchDbSettingsRow() {
  const { rows } = await dbPool.query(
    `SELECT *
       FROM public.platform_runtime_settings
      WHERE id = 'default'
      LIMIT 1`
  );
  return rows[0] || null;
}

async function fetchRecentAuditLogs(limit = 15) {
  try {
    const { rows } = await dbPool.query(
      `SELECT id, actor_email, action, resource_type, resource_id, details, created_at
         FROM public.platform_audit_logs
        WHERE resource_type = 'platform_runtime_settings'
        ORDER BY created_at DESC
        LIMIT $1`,
      [limit]
    );
    return rows;
  } catch {
    return [];
  }
}

async function fetchPythonRuntimeSnapshot(requestId) {
  try {
    const [cfgResp, statusResp] = await Promise.all([
      ragFetch('/system/runtime-config', { method: 'GET', timeoutMs: 4000, requestId }),
      ragFetch('/system/status', { method: 'GET', timeoutMs: 4000, requestId }),
    ]);
    const runtimeConfig = cfgResp.ok ? await cfgResp.json() : null;
    const liveStatus = statusResp.ok ? await statusResp.json() : null;
    return {
      pythonReachable: Boolean(runtimeConfig),
      runtimeConfig,
      liveStatus,
    };
  } catch {
    return {
      pythonReachable: false,
      runtimeConfig: null,
      liveStatus: null,
    };
  }
}

function buildFallbackEffectiveSettings(dbRow) {
  const row = dbRow || {};
  const envDefaults = {
    embedding_device: (process.env.EMBEDDING_DEVICE || 'cpu').toLowerCase(),
    allow_trust_remote_code_models:
      String(process.env.ALLOW_TRUST_REMOTE_CODE_MODELS || 'false').toLowerCase() === 'true',
    hf_hub_offline: String(process.env.HF_HUB_OFFLINE || '0') === '1',
    transformers_offline: String(process.env.TRANSFORMERS_OFFLINE || '0') === '1',
    enable_ingestion_worker:
      String(process.env.ENABLE_INGESTION_WORKER || 'true').toLowerCase() === 'true',
    ingestion_max_concurrent: Number.parseInt(process.env.INGESTION_MAX_CONCURRENT || '2', 10) || 2,
    default_max_chunks_per_document:
      Number.parseInt(process.env.MAX_CHUNKS_PER_DOCUMENT || '2000', 10) || 2000,
    max_chunks_per_document_ceiling: 100000,
    default_max_ocr_pages: Number.parseInt(process.env.MAX_OCR_PAGES || '50', 10) || 50,
    max_ocr_pages_ceiling: 500,
    max_local_gpu_concurrent:
      Number.parseInt(
        process.env.MAX_LOCAL_GPU_CONCURRENT || process.env.MAX_CONCURRENT_QUERIES || '1',
        10
      ) || 1,
    max_queue_size: Number.parseInt(process.env.MAX_QUEUE_SIZE || '50', 10) || 50,
    queue_timeout_seconds: Number.parseInt(process.env.QUEUE_TIMEOUT_SECONDS || '180', 10) || 180,
  };

  return {
    embedding_device: row.embedding_device ?? envDefaults.embedding_device,
    resolved_embedding_device: row.embedding_device ?? envDefaults.embedding_device,
    cuda_available: false,
    allow_trust_remote_code_models:
      row.allow_trust_remote_code_models ?? envDefaults.allow_trust_remote_code_models,
    hf_hub_offline: row.hf_hub_offline ?? envDefaults.hf_hub_offline,
    transformers_offline: row.transformers_offline ?? envDefaults.transformers_offline,
    enable_ingestion_worker: row.enable_ingestion_worker ?? envDefaults.enable_ingestion_worker,
    ingestion_worker_running: false,
    active_ingestion_jobs: 0,
    ingestion_max_concurrent: row.ingestion_max_concurrent ?? envDefaults.ingestion_max_concurrent,
    default_max_chunks_per_document:
      row.default_max_chunks_per_document ?? envDefaults.default_max_chunks_per_document,
    max_chunks_per_document_ceiling:
      row.max_chunks_per_document_ceiling ?? envDefaults.max_chunks_per_document_ceiling,
    default_max_ocr_pages: row.default_max_ocr_pages ?? envDefaults.default_max_ocr_pages,
    max_ocr_pages_ceiling: row.max_ocr_pages_ceiling ?? envDefaults.max_ocr_pages_ceiling,
    max_local_gpu_concurrent: row.max_local_gpu_concurrent ?? envDefaults.max_local_gpu_concurrent,
    max_queue_size: row.max_queue_size ?? envDefaults.max_queue_size,
    queue_timeout_seconds: row.queue_timeout_seconds ?? envDefaults.queue_timeout_seconds,
    embedding_compute_mode: row.embedding_compute_mode || 'local_only',
    default_embedding_compute_target_id: row.default_embedding_compute_target_id || null,
    embedding_compute_fallback_policy: row.embedding_compute_fallback_policy || 'fail_closed',
    env_defaults: envDefaults,
    applied_overrides: {},
  };
}

// GET /api/admin/me: Safe capability check so the frontend only mounts owner control tabs.
router.get('/me', requireAuth, async (req, res, next) => {
  try {
    const workspaceId = resolveOptionalWorkspaceId(req);
    const evaluation = await evaluatePlatformOwner(req.user, { workspaceId });
    return res.json({
      is_platform_owner: evaluation.isPlatformOwner,
      reason: evaluation.reason,
    });
  } catch (err) {
    return next(err);
  }
});

// GET /api/admin/runtime-settings: Effective live runtime settings + env defaults + telemetry.
router.get('/runtime-settings', requireAuth, requirePlatformOwner, async (req, res, next) => {
  try {
    const [dbRow, pySnap, auditLogs] = await Promise.all([
      fetchDbSettingsRow(),
      fetchPythonRuntimeSnapshot(req.requestId),
      fetchRecentAuditLogs(15),
    ]);

    const settings = pySnap.runtimeConfig || buildFallbackEffectiveSettings(dbRow);
    return res.json({
      settings,
      db_overrides: dbRow,
      live_telemetry: pySnap.liveStatus,
      python_reachable: pySnap.pythonReachable,
      recent_audit_logs: auditLogs,
    });
  } catch (err) {
    return next(err);
  }
});

// PATCH /api/admin/runtime-settings: Validate, live-apply to Python, persist to DB, and audit.
router.patch(
  '/runtime-settings',
  requireAuth,
  requirePlatformOwner,
  adminWriteLimiter,
  async (req, res, next) => {
    try {
      const body = req.body || {};
      const existingRow = (await fetchDbSettingsRow()) || {};
      const patch = {};

      if ('embedding_device' in body) {
        const dev = String(body.embedding_device || '').trim().toLowerCase();
        if (!ALLOWED_DEVICES.has(dev)) {
          throw badRequest('embedding_device must be one of: cpu, auto, cuda, mps.');
        }
        patch.embedding_device = dev;
      }

      if ('allow_trust_remote_code_models' in body) {
        const allow = parseBooleanField(
          body.allow_trust_remote_code_models,
          'allow_trust_remote_code_models'
        );
        const wasEnabled = Boolean(existingRow.allow_trust_remote_code_models);
        if (allow && !wasEnabled && body.confirm_trust_remote_code !== true) {
          throw badRequest(
            'Enabling ALLOW_TRUST_REMOTE_CODE_MODELS requires explicit confirmation (confirm_trust_remote_code: true).',
            'REMOTE_CODE_CONFIRMATION_REQUIRED'
          );
        }
        patch.allow_trust_remote_code_models = allow;
      }

      if ('hf_hub_offline' in body) {
        patch.hf_hub_offline = parseBooleanField(body.hf_hub_offline, 'hf_hub_offline');
      }
      if ('transformers_offline' in body) {
        patch.transformers_offline = parseBooleanField(
          body.transformers_offline,
          'transformers_offline'
        );
      }
      if ('enable_ingestion_worker' in body) {
        patch.enable_ingestion_worker = parseBooleanField(
          body.enable_ingestion_worker,
          'enable_ingestion_worker'
        );
      }
      if ('ingestion_max_concurrent' in body) {
        patch.ingestion_max_concurrent = parseIntInRange(
          body.ingestion_max_concurrent,
          'ingestion_max_concurrent',
          1,
          8
        );
      }
      if ('max_chunks_per_document_ceiling' in body) {
        patch.max_chunks_per_document_ceiling = parseIntInRange(
          body.max_chunks_per_document_ceiling,
          'max_chunks_per_document_ceiling',
          100,
          250000
        );
      }
      if ('default_max_chunks_per_document' in body) {
        patch.default_max_chunks_per_document = parseIntInRange(
          body.default_max_chunks_per_document,
          'default_max_chunks_per_document',
          1,
          100000
        );
      }
      if ('max_ocr_pages_ceiling' in body) {
        patch.max_ocr_pages_ceiling = parseIntInRange(
          body.max_ocr_pages_ceiling,
          'max_ocr_pages_ceiling',
          1,
          1000
        );
      }
      if ('default_max_ocr_pages' in body) {
        patch.default_max_ocr_pages = parseIntInRange(
          body.default_max_ocr_pages,
          'default_max_ocr_pages',
          0,
          500
        );
      }

      // Accept both canonical max_local_gpu_concurrent and legacy alias max_concurrent_queries.
      if ('max_local_gpu_concurrent' in body || 'max_concurrent_queries' in body) {
        const rawGpu =
          body.max_local_gpu_concurrent !== undefined
            ? body.max_local_gpu_concurrent
            : body.max_concurrent_queries;
        patch.max_local_gpu_concurrent = parseIntInRange(
          rawGpu,
          'max_local_gpu_concurrent',
          1,
          32
        );
      }
      if ('max_queue_size' in body) {
        patch.max_queue_size = parseIntInRange(body.max_queue_size, 'max_queue_size', 1, 500);
      }
      if ('queue_timeout_seconds' in body) {
        patch.queue_timeout_seconds = parseIntInRange(
          body.queue_timeout_seconds,
          'queue_timeout_seconds',
          10,
          600
        );
      }

      if (Object.keys(patch).length === 0) {
        throw badRequest('No valid runtime settings fields were supplied.', 'EMPTY_UPDATE');
      }

      // Cross-field ceiling validation before live apply.
      const effectiveChunksCeiling =
        patch.max_chunks_per_document_ceiling ??
        existingRow.max_chunks_per_document_ceiling ??
        100000;
      const effectiveChunksDefault =
        patch.default_max_chunks_per_document ??
        existingRow.default_max_chunks_per_document ??
        2000;
      if (effectiveChunksDefault > effectiveChunksCeiling) {
        throw badRequest(
          `default_max_chunks_per_document (${effectiveChunksDefault}) cannot exceed ceiling (${effectiveChunksCeiling}).`
        );
      }

      const effectiveOcrCeiling =
        patch.max_ocr_pages_ceiling ?? existingRow.max_ocr_pages_ceiling ?? 500;
      const effectiveOcrDefault =
        patch.default_max_ocr_pages ?? existingRow.default_max_ocr_pages ?? 50;
      if (effectiveOcrDefault > effectiveOcrCeiling) {
        throw badRequest(
          `default_max_ocr_pages (${effectiveOcrDefault}) cannot exceed ceiling (${effectiveOcrCeiling}).`
        );
      }

      // Live-sync to Python first so hardware checks (e.g. CUDA availability) fail fast before DB write.
      let liveSettings = null;
      let liveApplied = false;
      try {
        const pyResp = await ragFetch('/system/runtime-config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
          timeoutMs: 8000,
          requestId: req.requestId,
        });
        if (pyResp.status >= 400 && pyResp.status < 500) {
          const errBody = await pyResp.json().catch(() => ({}));
          return res.status(400).json({
            error: errBody.detail || errBody.error || 'Python runtime rejected configuration patch.',
            code: 'RUNTIME_APPLY_REJECTED',
          });
        }
        if (pyResp.ok) {
          liveSettings = await pyResp.json();
          liveApplied = true;
        }
      } catch (pyErr) {
        console.warn('[AdminRuntime] Python live-sync unavailable; persisting to DB:', pyErr?.message);
      }

      // Persist overrides to singleton row in public.platform_runtime_settings.
      const setClauses = [];
      const values = [];
      let idx = 1;
      for (const [col, val] of Object.entries(patch)) {
        setClauses.push(`${col} = $${idx++}`);
        values.push(val);
      }
      setClauses.push(`updated_by = $${idx++}::uuid`);
      values.push(req.user.id);
      setClauses.push('updated_at = NOW()');

      const { rows } = await dbPool.query(
        `UPDATE public.platform_runtime_settings
            SET ${setClauses.join(', ')}
          WHERE id = 'default'
          RETURNING *`,
        values
      );
      const updatedRow = rows[0];
      invalidateEmbeddingCatalogCache();

      await recordPlatformAuditLog({
        userId: req.user.id,
        email: req.user.email,
        action:
          patch.allow_trust_remote_code_models === true
            ? 'runtime_settings.enable_trust_remote_code'
            : 'runtime_settings.update',
        resourceType: 'platform_runtime_settings',
        resourceId: 'default',
        details: { changed_fields: patch, live_applied: liveApplied },
      });

      return res.json({
        settings: liveSettings || buildFallbackEffectiveSettings(updatedRow),
        db_overrides: updatedRow,
        live_applied: liveApplied,
      });
    } catch (err) {
      return next(err);
    }
  }
);

// POST /api/admin/runtime-settings/reset: Clear all DB overrides back to process .env defaults.
router.post(
  '/runtime-settings/reset',
  requireAuth,
  requirePlatformOwner,
  adminWriteLimiter,
  async (req, res, next) => {
    try {
      const { rows } = await dbPool.query(
        `UPDATE public.platform_runtime_settings
            SET embedding_device = NULL,
                allow_trust_remote_code_models = NULL,
                hf_hub_offline = NULL,
                transformers_offline = NULL,
                enable_ingestion_worker = NULL,
                ingestion_max_concurrent = NULL,
                default_max_chunks_per_document = NULL,
                max_chunks_per_document_ceiling = 100000,
                default_max_ocr_pages = NULL,
                max_ocr_pages_ceiling = 500,
                max_local_gpu_concurrent = NULL,
                max_queue_size = NULL,
                queue_timeout_seconds = NULL,
                updated_by = $1::uuid,
                updated_at = NOW()
          WHERE id = 'default'
          RETURNING *`,
        [req.user.id]
      );
      const resetRow = rows[0];
      invalidateEmbeddingCatalogCache();

      let liveSettings = null;
      let liveApplied = false;
      try {
        const pyResp = await ragFetch('/system/runtime-config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reset_to_env_defaults: true }),
          timeoutMs: 8000,
          requestId: req.requestId,
        });
        if (pyResp.ok) {
          liveSettings = await pyResp.json();
          liveApplied = true;
        }
      } catch (pyErr) {
        console.warn('[AdminRuntime] Python reset live-sync unavailable:', pyErr?.message);
      }

      await recordPlatformAuditLog({
        userId: req.user.id,
        email: req.user.email,
        action: 'runtime_settings.reset',
        resourceType: 'platform_runtime_settings',
        resourceId: 'default',
        details: { live_applied: liveApplied },
      });

      return res.json({
        settings: liveSettings || buildFallbackEffectiveSettings(resetRow),
        db_overrides: resetRow,
        live_applied: liveApplied,
      });
    } catch (err) {
      return next(err);
    }
  }
);

export default router;
