/**
 * Workspace-scoped Pipelines & Jobs service and Semantic Cache management.
 */

import { isValidUuid } from '../middleware/workspaceAuth.js';
import { recordWorkspaceAuditEvent } from './auditLogger.js';
import { dbPool } from './db.js';
import { cancelIngestionJobs, nudgeIngestionWorker, ragFetch } from '../utils/ragClient.js';

const VALID_JOB_STATUSES = new Set(['queued', 'running', 'completed', 'failed', 'cancelled']);
const VALID_JOB_TYPES = new Set(['ingest_document', 'reindex_kb', 'run_eval']);
const REINDEX_PAYLOAD_KEYS = [
  'reparse',
  'embedding_model_id',
  'embedding_dim',
  'embedding_connection_id',
  'chunk_size',
  'chunk_overlap',
  'chunking_strategy',
  'chunking_config',
];

function httpError(status, message, code) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function clampLimit(raw, defaultValue = 25, max = 100) {
  const parsed = Number.parseInt(String(raw ?? defaultValue), 10);
  if (!Number.isInteger(parsed) || parsed < 1) return defaultValue;
  return Math.min(max, parsed);
}

function clampOffset(raw) {
  const parsed = Number.parseInt(String(raw ?? 0), 10);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0;
}

function sanitizeReindexPayload(rawPayload, nextTargetVersion) {
  const src = rawPayload && typeof rawPayload === 'object' ? rawPayload : {};
  const clean = { target_version: nextTargetVersion };
  for (const key of REINDEX_PAYLOAD_KEYS) {
    if (src[key] !== undefined) {
      clean[key] = src[key];
    }
  }
  return clean;
}

const JOB_RETRYABLE_SQL = `
  (
    j.status IN ('failed', 'cancelled')
    AND (
      (
        j.job_type = 'ingest_document'
        AND d.id IS NOT NULL
        AND d.status = 'error'
        AND NOT EXISTS (
          SELECT 1
            FROM public.ingestion_jobs j2
           WHERE j2.workspace_id = j.workspace_id
             AND j2.document_id = j.document_id
             AND j2.job_type = 'ingest_document'
             AND (
               j2.status IN ('queued', 'running')
               OR (j2.created_at, j2.id) > (j.created_at, j.id)
             )
        )
      )
      OR (
        j.job_type = 'reindex_kb'
        AND kb.id IS NOT NULL
        AND kb.status = 'ready'
        AND NOT EXISTS (
          SELECT 1
            FROM public.ingestion_jobs j2
           WHERE j2.workspace_id = j.workspace_id
             AND j2.kb_id = j.kb_id
             AND j2.job_type = 'reindex_kb'
             AND (
               j2.status IN ('queued', 'running')
               OR (j2.created_at, j2.id) > (j.created_at, j.id)
             )
        )
      )
    )
  )
`;

function formatJobRow(row) {
  const docMeta = row.document_metadata && typeof row.document_metadata === 'object'
    ? row.document_metadata
    : {};
  const warnings = Array.isArray(docMeta.warnings) ? docMeta.warnings : [];
  let progress = null;
  if (row.job_type === 'ingest_document' && row.document_progress !== null && row.document_progress !== undefined) {
    progress = Number(row.document_progress);
  } else if (row.job_type === 'reindex_kb' && row.kb_reindex_progress !== null && row.kb_reindex_progress !== undefined) {
    progress = row.status === 'completed' ? 100 : Number(row.kb_reindex_progress);
  } else if (row.job_type === 'run_eval' && Number(row.eval_total_cases || 0) > 0) {
    progress = Math.min(
      100,
      Math.round((Number(row.eval_completed_cases || 0) / Number(row.eval_total_cases)) * 100)
    );
  }

  let targetName = row.kb_name || 'Knowledge Base';
  if (row.job_type === 'ingest_document') {
    targetName = row.document_filename || 'Deleted document';
  } else if (row.job_type === 'run_eval') {
    targetName = row.eval_run_name || 'Evaluation run';
  }

  return {
    id: row.id,
    workspace_id: row.workspace_id,
    kb_id: row.kb_id,
    kb_name: row.kb_name || null,
    kb_status: row.kb_status || null,
    document_id: row.document_id || null,
    document_filename: row.document_filename || null,
    document_status: row.document_status || null,
    eval_run_id: row.eval_run_id || null,
    eval_run_name: row.eval_run_name || null,
    eval_run_status: row.eval_run_status || null,
    eval_completed_cases: row.eval_completed_cases != null ? Number(row.eval_completed_cases) : null,
    eval_total_cases: row.eval_total_cases != null ? Number(row.eval_total_cases) : null,
    job_type: row.job_type,
    status: row.status,
    retryable: Boolean(row.retryable),
    target_name: targetName,
    progress,
    attempts: Number(row.attempts || 0),
    max_attempts: Number(row.max_attempts || 3),
    last_error: row.last_error || null,
    warnings,
    actor_name: row.actor_name || null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function getWorkspaceJobsSummary({
  workspaceId,
  requestId = null,
  allowedKbIds = null,
}) {
  const scopedIds = Array.isArray(allowedKbIds) ? allowedKbIds : null;
  const defaultGpuQueue = {
    active_queries: 0,
    queued_queries: 0,
    max_concurrent: Number.parseInt(
      process.env.MAX_LOCAL_GPU_CONCURRENT || process.env.MAX_CONCURRENT_QUERIES || '1',
      10
    ) || 1,
    offline: true,
  };

  const [dbRes, gpuQueue] = await Promise.all([
    dbPool.query(
      `SELECT
         COUNT(*) FILTER (WHERE j.status = 'queued')::int AS queued_count,
         COUNT(*) FILTER (WHERE j.status = 'running')::int AS running_count,
         COUNT(*) FILTER (
           WHERE j.status = 'failed'
             AND j.updated_at >= NOW() - INTERVAL '24 hours'
             AND (${JOB_RETRYABLE_SQL} OR j.job_type = 'run_eval')
         )::int AS failed_24h_count,
         COUNT(*) FILTER (
           WHERE j.status = 'failed'
             AND j.updated_at >= NOW() - INTERVAL '24 hours'
             AND ${JOB_RETRYABLE_SQL}
         )::int AS retryable_failed_count
       FROM public.ingestion_jobs j
       LEFT JOIN public.knowledge_bases kb
         ON kb.id = j.kb_id AND kb.workspace_id = j.workspace_id
       LEFT JOIN public.kb_documents d
         ON d.id = j.document_id AND d.workspace_id = j.workspace_id
       WHERE j.workspace_id = $1::uuid
         AND ($2::uuid[] IS NULL OR j.kb_id = ANY($2::uuid[]))`,
      [workspaceId, scopedIds]
    ),
    ragFetch('/system/queue-status', { timeoutMs: 1500, requestId })
      .then(async (resp) => {
        if (!resp.ok) {
          await resp.body?.cancel?.().catch(() => {});
          return defaultGpuQueue;
        }
        const data = await resp.json().catch(() => null);
        if (!data || typeof data !== 'object') return defaultGpuQueue;
        return {
          active_queries: Number(data.active_queries || 0),
          queued_queries: Number(data.queued_queries || 0),
          max_concurrent: Number(data.max_concurrent || defaultGpuQueue.max_concurrent),
          offline: Boolean(data.offline),
        };
      })
      .catch(() => defaultGpuQueue),
  ]);

  const row = dbRes.rows[0] || {};
  const queuedCount = Number(row.queued_count || 0);
  const runningCount = Number(row.running_count || 0);
  return {
    active_count: queuedCount + runningCount,
    queued_count: queuedCount,
    running_count: runningCount,
    failed_24h_count: Number(row.failed_24h_count || 0),
    retryable_failed_count: Number(row.retryable_failed_count || 0),
    gpu_queue: gpuQueue,
  };
}

export async function listWorkspaceJobs({
  workspaceId,
  status = '',
  jobType = '',
  kbId = '',
  search = '',
  limit = 25,
  offset = 0,
  allowedKbIds = null,
}) {
  const safeLimit = clampLimit(limit, 25, 100);
  const safeOffset = clampOffset(offset);
  const scopedIds = Array.isArray(allowedKbIds) ? allowedKbIds : null;
  const conditions = ['j.workspace_id = $1::uuid'];
  const params = [workspaceId];

  if (scopedIds) {
    params.push(scopedIds);
    conditions.push(`j.kb_id = ANY($${params.length}::uuid[])`);
  }

  const cleanStatus = String(status || '').trim().toLowerCase();
  if (cleanStatus && cleanStatus !== 'all') {
    if (!VALID_JOB_STATUSES.has(cleanStatus)) {
      throw httpError(400, `Unsupported job status filter '${cleanStatus}'.`, 'INVALID_JOB_STATUS');
    }
    params.push(cleanStatus);
    conditions.push(`j.status = $${params.length}`);
  }

  const cleanType = String(jobType || '').trim().toLowerCase();
  if (cleanType && cleanType !== 'all') {
    if (!VALID_JOB_TYPES.has(cleanType)) {
      throw httpError(400, `Unsupported job_type filter '${cleanType}'.`, 'INVALID_JOB_TYPE');
    }
    params.push(cleanType);
    conditions.push(`j.job_type = $${params.length}`);
  }

  const cleanKbId = String(kbId || '').trim();
  if (cleanKbId && cleanKbId !== 'all') {
    if (!isValidUuid(cleanKbId)) {
      throw httpError(400, 'kb_id filter must be a valid UUID.', 'INVALID_KB_ID');
    }
    if (scopedIds && !scopedIds.includes(cleanKbId)) {
      throw httpError(403, 'This API key is not authorized to access the requested Knowledge Base.', 'KB_ACCESS_DENIED');
    }
    params.push(cleanKbId);
    conditions.push(`j.kb_id = $${params.length}::uuid`);
  }

  const cleanSearch = String(search || '').trim();
  if (cleanSearch) {
    params.push(`%${cleanSearch}%`);
    const p = `$${params.length}`;
    conditions.push(
      `(COALESCE(d.filename, '') ILIKE ${p} OR COALESCE(kb.name, '') ILIKE ${p} OR COALESCE(er.name, '') ILIKE ${p} OR COALESCE(j.last_error, '') ILIKE ${p})`
    );
  }

  const whereSql = conditions.join(' AND ');
  const baseJoins = `
    FROM public.ingestion_jobs j
    LEFT JOIN public.knowledge_bases kb
      ON kb.id = j.kb_id AND kb.workspace_id = j.workspace_id
    LEFT JOIN public.kb_documents d
      ON d.id = j.document_id AND d.workspace_id = j.workspace_id
    LEFT JOIN public.eval_runs er
      ON er.id = CASE
        WHEN j.job_type = 'run_eval'
         AND (j.payload->>'eval_run_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
        THEN (j.payload->>'eval_run_id')::uuid
        ELSE NULL
      END
     AND er.workspace_id = j.workspace_id
    LEFT JOIN public.profiles p
      ON p.id = COALESCE(d.uploaded_by, er.created_by)
  `;

  const limitIdx = params.length + 1;
  const offsetIdx = params.length + 2;

  const [countRes, rowsRes] = await Promise.all([
    dbPool.query(`SELECT COUNT(*)::int AS total ${baseJoins} WHERE ${whereSql}`, params),
    dbPool.query(
      `SELECT
         j.id,
         j.workspace_id,
         j.kb_id,
         j.document_id,
         j.job_type,
         j.status,
         j.attempts,
         j.max_attempts,
         j.last_error,
         j.created_at,
         j.updated_at,
         kb.name AS kb_name,
         kb.status AS kb_status,
         kb.reindex_progress AS kb_reindex_progress,
         d.filename AS document_filename,
         d.status AS document_status,
         d.progress AS document_progress,
         d.metadata AS document_metadata,
         er.id AS eval_run_id,
         er.name AS eval_run_name,
         er.status AS eval_run_status,
         er.completed_cases AS eval_completed_cases,
         er.total_cases AS eval_total_cases,
         p.full_name AS actor_name,
         ${JOB_RETRYABLE_SQL} AS retryable
       ${baseJoins}
       WHERE ${whereSql}
       ORDER BY
         (CASE j.status WHEN 'running' THEN 0 WHEN 'queued' THEN 1 ELSE 2 END) ASC,
         j.created_at DESC,
         j.id DESC
       LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
      [...params, safeLimit, safeOffset]
    ),
  ]);

  return {
    jobs: rowsRes.rows.map(formatJobRow),
    total: Number(countRes.rows[0]?.total || 0),
    limit: safeLimit,
    offset: safeOffset,
  };
}

async function fetchJoinedJobRow(client, { workspaceId, jobId }) {
  const res = await client.query(
    `SELECT
       j.id, j.workspace_id, j.kb_id, j.document_id, j.job_type, j.status,
       j.attempts, j.max_attempts, j.last_error, j.created_at, j.updated_at,
       kb.name AS kb_name,
       kb.status AS kb_status,
       kb.reindex_progress AS kb_reindex_progress,
       d.filename AS document_filename,
       d.status AS document_status,
       d.progress AS document_progress,
       d.metadata AS document_metadata,
       er.id AS eval_run_id,
       er.name AS eval_run_name,
       er.status AS eval_run_status,
       er.completed_cases AS eval_completed_cases,
       er.total_cases AS eval_total_cases,
       p.full_name AS actor_name,
       ${JOB_RETRYABLE_SQL} AS retryable
     FROM public.ingestion_jobs j
     LEFT JOIN public.knowledge_bases kb
       ON kb.id = j.kb_id AND kb.workspace_id = j.workspace_id
     LEFT JOIN public.kb_documents d
       ON d.id = j.document_id AND d.workspace_id = j.workspace_id
     LEFT JOIN public.eval_runs er
       ON er.id = CASE
         WHEN j.job_type = 'run_eval'
          AND (j.payload->>'eval_run_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
         THEN (j.payload->>'eval_run_id')::uuid
         ELSE NULL
       END
      AND er.workspace_id = j.workspace_id
     LEFT JOIN public.profiles p
       ON p.id = COALESCE(d.uploaded_by, er.created_by)
     WHERE j.id = $1::uuid AND j.workspace_id = $2::uuid
     LIMIT 1`,
    [jobId, workspaceId]
  );
  return res.rows[0] || null;
}

export async function getWorkspaceJob({ workspaceId, jobId, allowedKbIds = null }) {
  if (!isValidUuid(jobId)) {
    throw httpError(400, 'Invalid job ID.', 'INVALID_JOB_ID');
  }
  const row = await fetchJoinedJobRow(dbPool, { workspaceId, jobId });
  if (!row) {
    throw httpError(404, 'Pipeline job not found.', 'JOB_NOT_FOUND');
  }
  if (Array.isArray(allowedKbIds) && (!row.kb_id || !allowedKbIds.includes(String(row.kb_id)))) {
    throw httpError(403, 'This API key is not authorized to access the Knowledge Base for this job.', 'KB_ACCESS_DENIED');
  }
  return formatJobRow(row);
}

export async function cancelWorkspaceJob({ workspaceId, jobId, requestId = null, actor = {} }) {
  if (!isValidUuid(jobId)) {
    throw httpError(400, 'Invalid job ID.', 'INVALID_JOB_ID');
  }

  const client = await dbPool.connect();
  let cancelledRow = null;
  let originalJob = null;

  try {
    await client.query('BEGIN');
    const existingRes = await client.query(
      `SELECT *
         FROM public.ingestion_jobs
        WHERE id = $1::uuid AND workspace_id = $2::uuid
        FOR UPDATE`,
      [jobId, workspaceId]
    );
    if (existingRes.rows.length === 0) {
      await client.query('ROLLBACK');
      throw httpError(404, 'Pipeline job not found.', 'JOB_NOT_FOUND');
    }

    originalJob = existingRes.rows[0];
    if (!['queued', 'running'].includes(originalJob.status)) {
      await client.query('ROLLBACK');
      throw httpError(
        409,
        `Job is already in terminal status '${originalJob.status}'.`,
        'JOB_ALREADY_TERMINAL'
      );
    }

    const updatedRes = await client.query(
      `UPDATE public.ingestion_jobs
          SET status = 'cancelled',
              locked_until = NULL,
              last_error = 'Cancelled by user.',
              updated_at = NOW()
        WHERE id = $1::uuid AND workspace_id = $2::uuid
        RETURNING *`,
      [jobId, workspaceId]
    );
    cancelledRow = updatedRes.rows[0];

    if (originalJob.job_type === 'ingest_document' && originalJob.document_id) {
      await client.query(
        `UPDATE public.kb_documents
            SET status = 'error',
                error_message = 'Ingestion cancelled by user.',
                updated_at = NOW()
          WHERE id = $1::uuid
            AND workspace_id = $2::uuid
            AND status IN ('queued', 'extracting', 'chunking', 'embedding')`,
        [originalJob.document_id, workspaceId]
      );
    } else if (originalJob.job_type === 'reindex_kb' && originalJob.kb_id) {
      const kbRes = await client.query(
        `UPDATE public.knowledge_bases
            SET status = 'ready',
                reindex_progress = 100,
                last_reindex_error = 'Re-index cancelled by user.',
                updated_at = NOW()
          WHERE id = $1::uuid
            AND workspace_id = $2::uuid
            AND status = 'reindexing'
          RETURNING active_index_version`,
        [originalJob.kb_id, workspaceId]
      );
      if (kbRes.rows.length > 0) {
        const activeVersion = Number(kbRes.rows[0].active_index_version || 1);
        await client.query(
          `DELETE FROM public.document_chunks
            WHERE workspace_id = $1::uuid
              AND kb_id = $2::uuid
              AND index_version > $3::int`,
          [workspaceId, originalJob.kb_id, activeVersion]
        );
      }
    } else if (originalJob.job_type === 'run_eval') {
      const evalRunId = String(originalJob.payload?.eval_run_id || '').trim();
      if (isValidUuid(evalRunId)) {
        await client.query(
          `UPDATE public.eval_runs
              SET status = 'cancelled',
                  error_message = COALESCE(error_message, 'Cancelled by user.'),
                  completed_at = COALESCE(completed_at, NOW()),
                  updated_at = NOW()
            WHERE id = $1::uuid
              AND workspace_id = $2::uuid
              AND status IN ('queued', 'running')`,
          [evalRunId, workspaceId]
        );
      }
    }

    const joinedCancel = await fetchJoinedJobRow(client, { workspaceId, jobId });
    if (joinedCancel) {
      cancelledRow = joinedCancel;
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  await cancelIngestionJobs({
    workspaceId,
    kbId: originalJob.kb_id,
    jobIds: [originalJob.id],
    documentIds: originalJob.document_id ? [originalJob.document_id] : [],
    requestId,
  });

  await recordWorkspaceAuditEvent({
    workspaceId,
    ...actor,
    action: 'job.cancelled',
    resourceType: 'ingestion_job',
    resourceId: originalJob.id,
    summary: `Cancelled ${originalJob.job_type} job`,
    diffMetadata: {
      job_type: originalJob.job_type,
      kb_id: originalJob.kb_id,
      document_id: originalJob.document_id || null,
      previous_status: originalJob.status,
    },
  });

  return {
    cancelled: true,
    job: formatJobRow(cancelledRow),
  };
}

export async function retryWorkspaceJob({ workspaceId, jobId, requestId = null, actor = {} }) {
  if (!isValidUuid(jobId)) {
    throw httpError(400, 'Invalid job ID.', 'INVALID_JOB_ID');
  }

  const client = await dbPool.connect();
  let originalJob = null;
  let newJobRow = null;

  try {
    await client.query('BEGIN');
    const existingRes = await client.query(
      `SELECT *
         FROM public.ingestion_jobs
        WHERE id = $1::uuid AND workspace_id = $2::uuid
        FOR UPDATE`,
      [jobId, workspaceId]
    );
    if (existingRes.rows.length === 0) {
      await client.query('ROLLBACK');
      throw httpError(404, 'Pipeline job not found.', 'JOB_NOT_FOUND');
    }

    originalJob = existingRes.rows[0];
    if (originalJob.job_type === 'run_eval') {
      await client.query('ROLLBACK');
      throw httpError(
        400,
        'Evaluation runs cannot be retried directly from the job queue. Launch a new run from Evaluations.',
        'UNSUPPORTED_JOB_RETRY'
      );
    }

    if (!['failed', 'cancelled'].includes(originalJob.status)) {
      await client.query('ROLLBACK');
      throw httpError(
        409,
        `Only failed or cancelled jobs can be retried (current status: '${originalJob.status}').`,
        'JOB_NOT_RETRYABLE'
      );
    }

    if (originalJob.job_type === 'ingest_document') {
      if (!originalJob.document_id) {
        await client.query('ROLLBACK');
        throw httpError(404, 'Associated document no longer exists.', 'DOCUMENT_NOT_FOUND');
      }
      const docRes = await client.query(
        `SELECT id, kb_id, filename, status
           FROM public.kb_documents
          WHERE id = $1::uuid AND workspace_id = $2::uuid
          FOR UPDATE`,
        [originalJob.document_id, workspaceId]
      );
      if (docRes.rows.length === 0) {
        await client.query('ROLLBACK');
        throw httpError(404, 'Associated document no longer exists.', 'DOCUMENT_NOT_FOUND');
      }
      const doc = docRes.rows[0];
      if (doc.status !== 'error') {
        await client.query('ROLLBACK');
        throw httpError(
          409,
          `Document '${doc.filename}' is currently '${doc.status}' and cannot be retried.`,
          'DOCUMENT_NOT_RETRYABLE'
        );
      }

      const activeDocJob = await client.query(
        `SELECT id
           FROM public.ingestion_jobs
          WHERE workspace_id = $1::uuid
            AND document_id = $2::uuid
            AND job_type = 'ingest_document'
            AND status IN ('queued', 'running')
          LIMIT 1`,
        [workspaceId, doc.id]
      );
      if (activeDocJob.rows.length > 0) {
        await client.query('ROLLBACK');
        throw httpError(
          409,
          `Document '${doc.filename}' already has an active ingestion job.`,
          'DOCUMENT_ALREADY_QUEUED'
        );
      }

      await client.query(
        `UPDATE public.kb_documents
            SET status = 'queued',
                progress = 0,
                error_message = NULL,
                updated_at = NOW()
          WHERE id = $1::uuid AND workspace_id = $2::uuid`,
        [doc.id, workspaceId]
      );

      const insertRes = await client.query(
        `INSERT INTO public.ingestion_jobs (workspace_id, kb_id, document_id, job_type, payload, status)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'ingest_document', '{}'::jsonb, 'queued')
         RETURNING *`,
        [workspaceId, doc.kb_id, doc.id]
      );
      newJobRow = { ...insertRes.rows[0], document_filename: doc.filename, document_status: 'queued', document_progress: 0 };
    } else if (originalJob.job_type === 'reindex_kb') {
      const casRes = await client.query(
        `UPDATE public.knowledge_bases
            SET status = 'reindexing',
                reindex_progress = 0,
                last_reindex_error = NULL,
                updated_at = NOW()
          WHERE id = $1::uuid
            AND workspace_id = $2::uuid
            AND status = 'ready'
          RETURNING id, name, active_index_version`,
        [originalJob.kb_id, workspaceId]
      );
      if (casRes.rows.length === 0) {
        const kbCheck = await client.query(
          `SELECT status FROM public.knowledge_bases WHERE id = $1::uuid AND workspace_id = $2::uuid LIMIT 1`,
          [originalJob.kb_id, workspaceId]
        );
        await client.query('ROLLBACK');
        if (kbCheck.rows.length === 0) {
          throw httpError(404, 'Knowledge base no longer exists.', 'KB_NOT_FOUND');
        }
        throw httpError(
          409,
          'A re-index is already in progress or this Knowledge Base is not ready.',
          'REINDEX_ALREADY_IN_PROGRESS'
        );
      }

      const kb = casRes.rows[0];
      const nextTargetVersion = Number(kb.active_index_version || 1) + 1;
      const sanitizedPayload = sanitizeReindexPayload(originalJob.payload, nextTargetVersion);
      const insertRes = await client.query(
        `INSERT INTO public.ingestion_jobs (workspace_id, kb_id, document_id, job_type, payload, status)
         VALUES ($1::uuid, $2::uuid, NULL, 'reindex_kb', $3::jsonb, 'queued')
         RETURNING *`,
        [workspaceId, kb.id, JSON.stringify(sanitizedPayload)]
      );
      newJobRow = { ...insertRes.rows[0], kb_name: kb.name, kb_reindex_progress: 0 };
    } else {
      await client.query('ROLLBACK');
      throw httpError(400, `Unsupported job_type '${originalJob.job_type}'.`, 'UNSUPPORTED_JOB_RETRY');
    }

    const joinedNew = await fetchJoinedJobRow(client, { workspaceId, jobId: newJobRow.id });
    if (joinedNew) {
      newJobRow = joinedNew;
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  nudgeIngestionWorker(requestId);

  await recordWorkspaceAuditEvent({
    workspaceId,
    ...actor,
    action: 'job.retried',
    resourceType: 'ingestion_job',
    resourceId: newJobRow.id,
    summary: `Retried ${originalJob.job_type} job`,
    diffMetadata: {
      retried_from_job_id: originalJob.id,
      new_job_id: newJobRow.id,
      job_type: originalJob.job_type,
      kb_id: originalJob.kb_id,
      document_id: originalJob.document_id || null,
    },
  });

  return {
    retried_from_job_id: originalJob.id,
    job: formatJobRow(newJobRow),
  };
}

export async function getWorkspaceCacheSummary(workspaceId, { allowedKbIds = null } = {}) {
  const scopedIds = Array.isArray(allowedKbIds) ? allowedKbIds : null;
  const { rows } = await dbPool.query(
    `SELECT
       kb.id AS kb_id,
       kb.name AS kb_name,
       COUNT(c.id) FILTER (WHERE c.expires_at > NOW())::int AS active_entries,
       COUNT(c.id) FILTER (WHERE c.expires_at <= NOW())::int AS expired_entries,
       COALESCE(SUM(c.hit_count), 0)::int AS total_hits,
       MAX(c.last_hit_at) AS last_hit_at
     FROM public.knowledge_bases kb
     LEFT JOIN public.semantic_cache_entries c
       ON c.kb_id = kb.id AND c.workspace_id = kb.workspace_id
     WHERE kb.workspace_id = $1::uuid
       AND ($2::uuid[] IS NULL OR kb.id = ANY($2::uuid[]))
     GROUP BY kb.id, kb.name
     ORDER BY active_entries DESC, total_hits DESC, kb.name ASC`,
    [workspaceId, scopedIds]
  );

  let totalActive = 0;
  let totalExpired = 0;
  let totalHits = 0;
  const kbs = rows.map((r) => {
    const activeEntries = Number(r.active_entries || 0);
    const expiredEntries = Number(r.expired_entries || 0);
    const hits = Number(r.total_hits || 0);
    totalActive += activeEntries;
    totalExpired += expiredEntries;
    totalHits += hits;
    return {
      kb_id: r.kb_id,
      kb_name: r.kb_name,
      active_entries: activeEntries,
      expired_entries: expiredEntries,
      total_hits: hits,
      last_hit_at: r.last_hit_at || null,
    };
  });

  return {
    total_active_entries: totalActive,
    total_expired_entries: totalExpired,
    total_hits: totalHits,
    kbs,
  };
}

export async function flushWorkspaceSemanticCache({ workspaceId, kbId = null, actor = {} }) {
  const cleanKbId = typeof kbId === 'string' && kbId.trim() ? kbId.trim() : null;
  if (cleanKbId && !isValidUuid(cleanKbId)) {
    throw httpError(400, 'kb_id must be a valid UUID.', 'INVALID_KB_ID');
  }

  let deletedCount = 0;
  if (cleanKbId) {
    const kbCheck = await dbPool.query(
      'SELECT id, name FROM public.knowledge_bases WHERE id = $1::uuid AND workspace_id = $2::uuid LIMIT 1',
      [cleanKbId, workspaceId]
    );
    if (kbCheck.rows.length === 0) {
      throw httpError(404, 'Knowledge base not found in this workspace.', 'KB_NOT_FOUND');
    }
    const delRes = await dbPool.query(
      'DELETE FROM public.semantic_cache_entries WHERE workspace_id = $1::uuid AND kb_id = $2::uuid',
      [workspaceId, cleanKbId]
    );
    deletedCount = Number(delRes.rowCount || 0);
  } else {
    const delRes = await dbPool.query(
      'DELETE FROM public.semantic_cache_entries WHERE workspace_id = $1::uuid',
      [workspaceId]
    );
    deletedCount = Number(delRes.rowCount || 0);
  }

  await recordWorkspaceAuditEvent({
    workspaceId,
    ...actor,
    action: 'semantic_cache.flushed',
    resourceType: 'semantic_cache',
    resourceId: cleanKbId,
    summary: cleanKbId
      ? `Flushed ${deletedCount} semantic cache entries for KB`
      : `Flushed ${deletedCount} semantic cache entries across workspace`,
    diffMetadata: {
      kb_id: cleanKbId,
      deleted_count: deletedCount,
    },
  });

  return {
    deleted_count: deletedCount,
    kb_id: cleanKbId,
  };
}
