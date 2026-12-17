/**
 * Workspace-Scoped Runtime Settings & Telemetry API (/api/workspaces/:workspaceId/runtime/*).
 *
 * Protected by requireAuth + requireWorkspaceRole(['owner']).
 * Allows workspace owners to tune per-workspace ingestion/query quotas clamped to
 * host-wide platform ceilings and inspect workspace-only ingestion queue telemetry.
 */

import express from 'express';
import { requireAuth } from '../middleware/auth.js';
import { requireWorkspaceRole } from '../middleware/workspaceAuth.js';
import { extractAuditActor, recordWorkspaceAuditEvent } from '../services/auditLogger.js';
import { dbPool } from '../services/db.js';
import { createInternalRateLimiter } from '../services/rateLimitStore.js';
import { ragFetch } from '../utils/ragClient.js';

const router = express.Router({ mergeParams: true });

const runtimeWriteLimiter = createInternalRateLimiter({
  routeKey: 'workspace-runtime-write',
  limitRpm: 30,
});

function badRequest(message, code = 'VALIDATION_ERROR') {
  const err = new Error(message);
  err.status = 400;
  err.code = code;
  return err;
}

function parseNullableIntInRange(value, field, min, max) {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  const num = Number(value);
  if (!Number.isInteger(num) || num < min || num > max) {
    throw badRequest(`${field} must be an integer between ${min} and ${max} (or null).`);
  }
  return num;
}

function resolveHostCeilings(platformRow) {
  const row = platformRow || {};
  const ingestionMaxConcurrent =
    Number(row.ingestion_max_concurrent) ||
    Number.parseInt(process.env.INGESTION_MAX_CONCURRENT || '2', 10) ||
    2;
  const maxChunksCeiling = Number(row.max_chunks_per_document_ceiling) || 100000;
  const defaultChunks = Math.min(
    maxChunksCeiling,
    Number(row.default_max_chunks_per_document) ||
      Number.parseInt(process.env.MAX_CHUNKS_PER_DOCUMENT || '2000', 10) ||
      2000
  );
  const maxOcrCeiling = Number(row.max_ocr_pages_ceiling) || 500;
  const defaultOcr = Math.min(
    maxOcrCeiling,
    Number(row.default_max_ocr_pages) ||
      Number.parseInt(process.env.MAX_OCR_PAGES || '50', 10) ||
      50
  );
  const queueTimeoutMax =
    Number(row.queue_timeout_seconds) ||
    Number.parseInt(process.env.QUEUE_TIMEOUT_SECONDS || '180', 10) ||
    180;

  return {
    embedding_device: row.embedding_device || (process.env.EMBEDDING_DEVICE || 'cpu').toLowerCase(),
    enable_ingestion_worker:
      row.enable_ingestion_worker ??
      String(process.env.ENABLE_INGESTION_WORKER || 'true').toLowerCase() === 'true',
    ingestion_max_concurrent_ceiling: Math.max(1, ingestionMaxConcurrent),
    default_max_chunks_per_document_host: defaultChunks,
    max_chunks_per_document_ceiling: maxChunksCeiling,
    default_max_ocr_pages_host: defaultOcr,
    max_ocr_pages_ceiling: maxOcrCeiling,
    queue_timeout_seconds_ceiling: Math.max(10, queueTimeoutMax),
    embedding_compute_mode: row.embedding_compute_mode || 'local_only',
  };
}

function buildEffectiveWorkspaceSettings(wsRow, ceilings) {
  const row = wsRow || {};
  const maxConcurrentJobs =
    row.max_concurrent_ingestion_jobs !== null && row.max_concurrent_ingestion_jobs !== undefined
      ? Math.min(Number(row.max_concurrent_ingestion_jobs), ceilings.ingestion_max_concurrent_ceiling)
      : ceilings.ingestion_max_concurrent_ceiling;

  const defaultMaxChunks =
    row.default_max_chunks_per_document !== null && row.default_max_chunks_per_document !== undefined
      ? Math.min(
          Number(row.default_max_chunks_per_document),
          ceilings.max_chunks_per_document_ceiling
        )
      : ceilings.default_max_chunks_per_document_host;

  const defaultMaxOcr =
    row.default_max_ocr_pages !== null && row.default_max_ocr_pages !== undefined
      ? Math.min(Number(row.default_max_ocr_pages), ceilings.max_ocr_pages_ceiling)
      : ceilings.default_max_ocr_pages_host;

  const queueTimeoutSeconds =
    row.query_queue_timeout_seconds !== null && row.query_queue_timeout_seconds !== undefined
      ? Math.min(Number(row.query_queue_timeout_seconds), ceilings.queue_timeout_seconds_ceiling)
      : ceilings.queue_timeout_seconds_ceiling;

  return {
    max_concurrent_ingestion_jobs: maxConcurrentJobs,
    default_max_chunks_per_document: defaultMaxChunks,
    default_max_ocr_pages: defaultMaxOcr,
    query_queue_timeout_seconds: queueTimeoutSeconds,
    overrides: {
      max_concurrent_ingestion_jobs: row.max_concurrent_ingestion_jobs ?? null,
      default_max_chunks_per_document: row.default_max_chunks_per_document ?? null,
      default_max_ocr_pages: row.default_max_ocr_pages ?? null,
      query_queue_timeout_seconds: row.query_queue_timeout_seconds ?? null,
    },
    host_ceilings: ceilings,
    updated_at: row.updated_at || null,
  };
}

async function fetchHostAndWorkspaceRows(workspaceId) {
  const [platformRes, wsRes, jobStatsRes, docStatsRes] = await Promise.all([
    dbPool.query(
      `SELECT *
         FROM public.platform_runtime_settings
        WHERE id = 'default'
        LIMIT 1`
    ),
    dbPool.query(
      `SELECT *
         FROM public.workspace_runtime_settings
        WHERE workspace_id = $1::uuid
        LIMIT 1`,
      [workspaceId]
    ),
    dbPool.query(
      `SELECT COUNT(*) FILTER (WHERE status = 'running')::int AS running_jobs,
              COUNT(*) FILTER (WHERE status = 'queued')::int AS queued_jobs,
              COUNT(*) FILTER (WHERE status = 'completed' AND completed_at >= NOW() - INTERVAL '24 hours')::int AS completed_24h,
              COUNT(*) FILTER (WHERE status = 'failed' AND updated_at >= NOW() - INTERVAL '24 hours')::int AS failed_24h
         FROM public.ingestion_jobs
        WHERE workspace_id = $1::uuid`,
      [workspaceId]
    ),
    dbPool.query(
      `SELECT COUNT(*)::int AS total_documents,
              COUNT(*) FILTER (WHERE status = 'ready')::int AS ready_documents
         FROM public.kb_documents
        WHERE workspace_id = $1::uuid`,
      [workspaceId]
    ),
  ]);

  return {
    platformRow: platformRes.rows[0] || null,
    wsRow: wsRes.rows[0] || null,
    jobStats: jobStatsRes.rows[0] || {
      running_jobs: 0,
      queued_jobs: 0,
      completed_24h: 0,
      failed_24h: 0,
    },
    docStats: docStatsRes.rows[0] || { total_documents: 0, ready_documents: 0 },
  };
}

async function checkPythonReachable(requestId) {
  try {
    const resp = await ragFetch('/health', { method: 'GET', timeoutMs: 3000, requestId });
    return resp.ok;
  } catch {
    return false;
  }
}

// GET /api/workspaces/:workspaceId/runtime
router.get('/', requireAuth, requireWorkspaceRole(['owner']), async (req, res, next) => {
  try {
    const [{ platformRow, wsRow, jobStats, docStats }, pythonReachable] = await Promise.all([
      fetchHostAndWorkspaceRows(req.workspaceId),
      checkPythonReachable(req.requestId),
    ]);

    const ceilings = resolveHostCeilings(platformRow);
    const settings = buildEffectiveWorkspaceSettings(wsRow, ceilings);

    return res.json({
      settings,
      workspace_telemetry: {
        ...jobStats,
        ...docStats,
        python_reachable: pythonReachable,
      },
    });
  } catch (err) {
    return next(err);
  }
});

// PATCH /api/workspaces/:workspaceId/runtime
router.patch(
  '/',
  requireAuth,
  requireWorkspaceRole(['owner']),
  runtimeWriteLimiter,
  async (req, res, next) => {
    try {
      const body = req.body || {};
      const { platformRow, wsRow } = await fetchHostAndWorkspaceRows(req.workspaceId);
      const ceilings = resolveHostCeilings(platformRow);
      const existing = wsRow || {};

      const maxConcurrent =
        'max_concurrent_ingestion_jobs' in body
          ? parseNullableIntInRange(
              body.max_concurrent_ingestion_jobs,
              'max_concurrent_ingestion_jobs',
              1,
              ceilings.ingestion_max_concurrent_ceiling
            )
          : existing.max_concurrent_ingestion_jobs ?? null;

      const defaultMaxChunks =
        'default_max_chunks_per_document' in body
          ? parseNullableIntInRange(
              body.default_max_chunks_per_document,
              'default_max_chunks_per_document',
              1,
              ceilings.max_chunks_per_document_ceiling
            )
          : existing.default_max_chunks_per_document ?? null;

      const defaultMaxOcr =
        'default_max_ocr_pages' in body
          ? parseNullableIntInRange(
              body.default_max_ocr_pages,
              'default_max_ocr_pages',
              0,
              ceilings.max_ocr_pages_ceiling
            )
          : existing.default_max_ocr_pages ?? null;

      const queueTimeout =
        'query_queue_timeout_seconds' in body
          ? parseNullableIntInRange(
              body.query_queue_timeout_seconds,
              'query_queue_timeout_seconds',
              10,
              ceilings.queue_timeout_seconds_ceiling
            )
          : existing.query_queue_timeout_seconds ?? null;

      const { rows } = await dbPool.query(
        `INSERT INTO public.workspace_runtime_settings (
           workspace_id, max_concurrent_ingestion_jobs, default_max_chunks_per_document,
           default_max_ocr_pages, query_queue_timeout_seconds, updated_by
         )
         VALUES ($1::uuid, $2, $3, $4, $5, $6::uuid)
         ON CONFLICT (workspace_id) DO UPDATE SET
           max_concurrent_ingestion_jobs = EXCLUDED.max_concurrent_ingestion_jobs,
           default_max_chunks_per_document = EXCLUDED.default_max_chunks_per_document,
           default_max_ocr_pages = EXCLUDED.default_max_ocr_pages,
           query_queue_timeout_seconds = EXCLUDED.query_queue_timeout_seconds,
           updated_by = EXCLUDED.updated_by,
           updated_at = NOW()
         RETURNING *`,
        [
          req.workspaceId,
          maxConcurrent,
          defaultMaxChunks,
          defaultMaxOcr,
          queueTimeout,
          req.user.id,
        ]
      );

      const actor = extractAuditActor(req);
      await recordWorkspaceAuditEvent({
        workspaceId: req.workspaceId,
        actorUserId: actor.actorUserId,
        actorEmail: actor.actorEmail,
        actorType: actor.actorType,
        action: 'workspace_runtime_settings.update',
        resourceType: 'workspace_runtime_settings',
        resourceId: req.workspaceId,
        summary: 'Updated workspace runtime quotas and guardrails',
        diffMetadata: {
          max_concurrent_ingestion_jobs: maxConcurrent,
          default_max_chunks_per_document: defaultMaxChunks,
          default_max_ocr_pages: defaultMaxOcr,
          query_queue_timeout_seconds: queueTimeout,
        },
        ipAddress: actor.ipAddress,
        requestId: actor.requestId,
      }).catch(() => {});

      return res.json({
        settings: buildEffectiveWorkspaceSettings(rows[0], ceilings),
      });
    } catch (err) {
      return next(err);
    }
  }
);

// POST /api/workspaces/:workspaceId/runtime/reset
router.post(
  '/reset',
  requireAuth,
  requireWorkspaceRole(['owner']),
  runtimeWriteLimiter,
  async (req, res, next) => {
    try {
      await dbPool.query(
        `DELETE FROM public.workspace_runtime_settings
          WHERE workspace_id = $1::uuid`,
        [req.workspaceId]
      );
      const { platformRow } = await fetchHostAndWorkspaceRows(req.workspaceId);
      const ceilings = resolveHostCeilings(platformRow);

      const actor = extractAuditActor(req);
      await recordWorkspaceAuditEvent({
        workspaceId: req.workspaceId,
        actorUserId: actor.actorUserId,
        actorEmail: actor.actorEmail,
        actorType: actor.actorType,
        action: 'workspace_runtime_settings.reset',
        resourceType: 'workspace_runtime_settings',
        resourceId: req.workspaceId,
        summary: 'Reset workspace runtime quotas to host defaults',
        ipAddress: actor.ipAddress,
        requestId: actor.requestId,
      }).catch(() => {});

      return res.json({
        reset: true,
        settings: buildEffectiveWorkspaceSettings(null, ceilings),
      });
    } catch (err) {
      return next(err);
    }
  }
);

export default router;
