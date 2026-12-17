/**
 * Workspace-scoped database & storage backup execution engine.
 *
 * Security & Isolation invariants:
 * - Exports strictly rows belonging to the target `workspace_id` (zero pg_dump, zero auth.*, zero platform_*).
 * - Explicitly omits encrypted credentials, API key hashes, and webhook signing secrets.
 * - Enforces public-only SSRF (`allowPrivate: false`) so tenants cannot target internal host/Docker services.
 * - Uses per-workspace atomic concurrency lock (`idx_ws_backup_runs_single_active`).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { dbPool } from '../db.js';
import { decryptSecret } from '../../utils/crypto.js';
import { normalizePathPrefix } from './providers/baseProvider.js';
import { defaultBackupProviderRegistry } from './providers/registry.js';
import { validateBackupEndpointUrl } from './ssrfGuard.js';
import { createTarGzArchive } from './tarGzip.js';

export const WORKSPACE_BACKUP_AAD_PREFIX = 'workspace_backup_target:';
const STORAGE_BUCKET = 'documents';
const SCHEDULER_POLL_MS = 60_000;
const CHUNK_EXPORT_BATCH_SIZE = 500;

export function buildWorkspaceBackupCredentialAad(workspaceId, targetId) {
  return `${WORKSPACE_BACKUP_AAD_PREFIX}${String(workspaceId || '').trim()}:${String(targetId || '').trim()}`;
}

export function formatSnapshotTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return [
    date.getUTCFullYear(),
    pad(date.getUTCMonth() + 1),
    pad(date.getUTCDate()),
    '_',
    pad(date.getUTCHours()),
    pad(date.getUTCMinutes()),
    pad(date.getUTCSeconds()),
  ].join('');
}

export function sanitizeBackupError(err) {
  const raw = String(err?.message || err || 'Backup failed')
    .replace(/postgresql?:\/\/[^\s@]+@/gi, 'postgresql://***@')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer ***')
    .trim();
  return raw.length > 500 ? `${raw.slice(0, 497)}...` : raw;
}

export function buildWorkspaceSnapshotPrefix(pathPrefix, workspaceId) {
  const cleanPrefix = normalizePathPrefix(pathPrefix);
  const cleanWs = String(workspaceId || '').trim();
  return `${cleanPrefix}/${cleanWs}`;
}

const SIMPLE_WORKSPACE_EXPORTS = [
  {
    name: 'workspaces',
    sql: `SELECT id, name, slug, owner_id, settings, created_at, updated_at
            FROM public.workspaces
           WHERE id = $1::uuid`,
  },
  {
    name: 'workspace_members',
    sql: `SELECT wm.workspace_id, wm.user_id, wm.role, wm.invited_by, wm.created_at, p.full_name
            FROM public.workspace_members wm
            LEFT JOIN public.profiles p ON p.id = wm.user_id
           WHERE wm.workspace_id = $1::uuid
           ORDER BY wm.created_at ASC`,
  },
  {
    name: 'knowledge_bases',
    sql: `SELECT *
            FROM public.knowledge_bases
           WHERE workspace_id = $1::uuid
           ORDER BY created_at ASC`,
  },
  {
    name: 'kb_profiles',
    sql: `SELECT *
            FROM public.kb_profiles
           WHERE workspace_id = $1::uuid
           ORDER BY created_at ASC`,
  },
  {
    name: 'kb_config_versions',
    sql: `SELECT *
            FROM public.kb_config_versions
           WHERE workspace_id = $1::uuid
           ORDER BY created_at ASC`,
  },
  {
    name: 'pipeline_blueprints',
    sql: `SELECT *
            FROM public.pipeline_blueprints
           WHERE workspace_id = $1::uuid
           ORDER BY created_at ASC`,
  },
  {
    name: 'workspace_metadata_taxonomy',
    sql: `SELECT *
            FROM public.workspace_metadata_taxonomy
           WHERE workspace_id = $1::uuid
           ORDER BY created_at ASC`,
  },
  {
    name: 'kb_documents',
    sql: `SELECT *
            FROM public.kb_documents
           WHERE workspace_id = $1::uuid
           ORDER BY created_at ASC`,
  },
  {
    name: 'chat_sessions',
    sql: `SELECT *
            FROM public.chat_sessions
           WHERE workspace_id = $1::uuid
           ORDER BY created_at ASC`,
  },
  {
    name: 'chat_messages',
    sql: `SELECT cm.*
            FROM public.chat_messages cm
            INNER JOIN public.chat_sessions cs ON cs.id = cm.session_id
           WHERE cs.workspace_id = $1::uuid
           ORDER BY cm.created_at ASC`,
  },
  {
    name: 'eval_datasets',
    sql: `SELECT *
            FROM public.eval_datasets
           WHERE workspace_id = $1::uuid
           ORDER BY created_at ASC`,
  },
  {
    name: 'eval_cases',
    sql: `SELECT *
            FROM public.eval_cases
           WHERE workspace_id = $1::uuid
           ORDER BY created_at ASC`,
  },
  {
    name: 'eval_runs',
    sql: `SELECT *
            FROM public.eval_runs
           WHERE workspace_id = $1::uuid
           ORDER BY created_at ASC`,
  },
  {
    name: 'eval_results',
    sql: `SELECT *
            FROM public.eval_results
           WHERE workspace_id = $1::uuid
           ORDER BY created_at ASC`,
  },
  {
    name: 'llm_connections',
    sql: `SELECT id, workspace_id, name, purpose, provider, base_url, model_id,
                 api_key_hint, auth_header_name, auth_header_prefix, custom_headers,
                 request_adapter, default_params, context_window_tokens, embedding_dim,
                 is_default, last_tested_at, last_test_status, last_test_error,
                 created_at, updated_at
            FROM public.llm_connections
           WHERE workspace_id = $1::uuid
           ORDER BY created_at ASC`,
  },
  {
    name: 'api_keys',
    sql: `SELECT id, workspace_id, created_by, name, key_prefix, allowed_kb_ids,
                 scopes, rate_limit_rpm, last_used_at, expires_at, revoked_at, created_at
            FROM public.api_keys
           WHERE workspace_id = $1::uuid
           ORDER BY created_at ASC`,
  },
  {
    name: 'workspace_webhooks',
    sql: `SELECT id, workspace_id, name, target_url, secret_hint, subscribed_events,
                 is_enabled, last_status_code, last_delivered_at, last_error,
                 created_by, created_at, updated_at
            FROM public.workspace_webhooks
           WHERE workspace_id = $1::uuid
           ORDER BY created_at ASC`,
  },
  {
    name: 'workspace_alert_rules',
    sql: `SELECT id, workspace_id, name, rule_type, channel_type, webhook_id,
                 channel_target_hint, threshold_config, is_enabled, last_triggered_at,
                 trigger_count, created_by, created_at, updated_at
            FROM public.workspace_alert_rules
           WHERE workspace_id = $1::uuid
           ORDER BY created_at ASC`,
  },
];

function rowsToJsonlBuffer(rows) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return Buffer.alloc(0);
  }
  const lines = rows.map((row) => JSON.stringify(row)).join('\n');
  return Buffer.from(`${lines}\n`, 'utf8');
}

/**
 * Export strictly one workspace's rows into a compressed `workspace-data.tar.gz` archive.
 *
 * @param {string} workspaceId
 * @param {string} outTarGzPath
 * @param {{ queryFn?: (sql: string, params: any[]) => Promise<{ rows: any[] }> }} [options]
 * @returns {Promise<{ bytes: number, recordCounts: Record<string, number> }>}
 */
export async function exportWorkspaceDataToTarGz(workspaceId, outTarGzPath, options = {}) {
  const queryFn = options.queryFn || ((sql, params) => dbPool.query(sql, params));
  const archive = createTarGzArchive(outTarGzPath);
  const recordCounts = {};

  for (const spec of SIMPLE_WORKSPACE_EXPORTS) {
    const { rows } = await queryFn(spec.sql, [workspaceId]);
    recordCounts[spec.name] = rows.length;
    if (rows.length > 0) {
      const gzPart = zlib.gzipSync(rowsToJsonlBuffer(rows), { level: 6 });
      await archive.addBuffer(`${spec.name}.jsonl.gz`, gzPart);
    }
  }

  let chunkTotal = 0;
  let lastChunkId = '';
  let partIdx = 0;

  while (true) {
    const { rows } = await queryFn(
      `SELECT chunk_id, workspace_id, kb_id, document_id, index_version, chunk_index,
              content, token_count, metadata, embedding_model_id, embedding_dim,
              embedding::text AS embedding_text, created_at
         FROM public.document_chunks
        WHERE workspace_id = $1::uuid
          AND chunk_id > $2
        ORDER BY chunk_id ASC
        LIMIT $3`,
      [workspaceId, lastChunkId, CHUNK_EXPORT_BATCH_SIZE]
    );
    if (!rows || rows.length === 0) break;

    partIdx += 1;
    chunkTotal += rows.length;
    lastChunkId = String(rows[rows.length - 1].chunk_id || '');
    const gzPart = zlib.gzipSync(rowsToJsonlBuffer(rows), { level: 6 });
    const padded = String(partIdx).padStart(4, '0');
    await archive.addBuffer(`document_chunks/part_${padded}.jsonl.gz`, gzPart);

    if (rows.length < CHUNK_EXPORT_BATCH_SIZE || !lastChunkId) break;
  }

  recordCounts.document_chunks = chunkTotal;
  const bytes = await archive.finalize();
  return { bytes, recordCounts };
}

/**
 * Archive only the Storage objects referenced by `kb_documents` in this workspace.
 *
 * @param {string} workspaceId
 * @param {string} outTarGzPath
 * @param {{ queryFn?: (sql: string, params: any[]) => Promise<{ rows: any[] }>, fetchFn?: typeof fetch }} [options]
 * @returns {Promise<{ bytes: number, objectCount: number }>}
 */
export async function archiveWorkspaceStorageToTarGz(workspaceId, outTarGzPath, options = {}) {
  const queryFn = options.queryFn || ((sql, params) => dbPool.query(sql, params));
  const fetchFn = options.fetchFn || fetch;
  const supabaseUrl = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!supabaseUrl || !serviceKey) {
    return { bytes: 0, objectCount: 0 };
  }

  let paths = [];
  try {
    const { rows } = await queryFn(
      `SELECT DISTINCT storage_path
         FROM public.kb_documents
        WHERE workspace_id = $1::uuid
          AND storage_path IS NOT NULL
          AND storage_path <> ''
        ORDER BY storage_path ASC`,
      [workspaceId]
    );
    paths = rows
      .map((r) => String(r.storage_path || '').trim())
      .filter((p) => p && !p.includes('..'));
  } catch (err) {
    console.warn('[WorkspaceBackup] Unable to enumerate workspace kb_documents:', err?.message || err);
    return { bytes: 0, objectCount: 0 };
  }

  if (paths.length === 0) {
    return { bytes: 0, objectCount: 0 };
  }

  const archive = createTarGzArchive(outTarGzPath);
  let archivedCount = 0;

  for (const objPath of paths) {
    const encoded = objPath
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    const url = `${supabaseUrl}/storage/v1/object/authenticated/${STORAGE_BUCKET}/${encoded}`;
    const resp = await fetchFn(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${serviceKey}`,
        apikey: serviceKey,
      },
      signal: AbortSignal.timeout(30_000),
    });
    if (!resp.ok) {
      console.warn(`[WorkspaceBackup] Skipping storage object '${objPath}' (HTTP ${resp.status})`);
      continue;
    }
    const buf = Buffer.from(await resp.arrayBuffer());
    await archive.addBuffer(`documents/${objPath}`, buf);
    archivedCount += 1;
  }

  if (archivedCount === 0) {
    return { bytes: 0, objectCount: 0 };
  }

  const bytes = await archive.finalize();
  return { bytes, objectCount: archivedCount };
}

/**
 * Load a workspace backup target, decrypt its AES-256-GCM credentials, enforce public SSRF,
 * and instantiate the matching backup storage provider.
 */
export async function instantiateProviderForWorkspaceTarget(workspaceId, targetId, options = {}) {
  const { rows } = await dbPool.query(
    `SELECT *
       FROM public.workspace_backup_targets
      WHERE id = $1::uuid
        AND workspace_id = $2::uuid
      LIMIT 1`,
    [targetId, workspaceId]
  );
  if (rows.length === 0) {
    const err = new Error('Backup target not found for this workspace.');
    err.status = 404;
    err.code = 'BACKUP_TARGET_NOT_FOUND';
    throw err;
  }
  const target = rows[0];
  const rawCreds = decryptSecret(
    target.encrypted_credentials,
    buildWorkspaceBackupCredentialAad(workspaceId, target.id)
  );
  const credentials = JSON.parse(rawCreds);

  // Tenant backup endpoints are always restricted to public HTTPS endpoints.
  if (target.endpoint_url) {
    await validateBackupEndpointUrl(target.endpoint_url, {
      allowPrivate: false,
      lookupFn: options.lookupFn,
    });
  }

  const provider = await defaultBackupProviderRegistry.create(
    target.provider,
    {
      bucket: target.bucket,
      region: target.region,
      endpoint_url: target.endpoint_url,
      force_path_style: target.force_path_style,
    },
    credentials,
    { allowPrivate: false, lookupFn: options.lookupFn }
  );

  return { target, provider };
}

/**
 * Atomically claim the per-workspace running backup slot.
 * Throws HTTP 409 BACKUP_ALREADY_RUNNING if this workspace already has a backup in flight.
 */
export async function claimWorkspaceBackupRunLock({
  workspaceId,
  targetId,
  triggerType = 'manual',
  triggeredBy = null,
}) {
  try {
    const { rows } = await dbPool.query(
      `INSERT INTO public.workspace_backup_runs (
         workspace_id, target_id, status, trigger_type, triggered_by
       )
       VALUES ($1::uuid, $2::uuid, 'running', $3, $4::uuid)
       RETURNING *`,
      [workspaceId, targetId, triggerType, triggeredBy || null]
    );
    return rows[0];
  } catch (err) {
    if (err && err.code === '23505') {
      const conflict = new Error('Another backup run is already in progress for this workspace.');
      conflict.status = 409;
      conflict.code = 'BACKUP_ALREADY_RUNNING';
      throw conflict;
    }
    throw err;
  }
}

/**
 * Execute a claimed workspace-only backup run and persist results/retention pruning.
 */
export async function executeClaimedWorkspaceBackupRun({
  run,
  target,
  provider,
  exportDataFn = exportWorkspaceDataToTarGz,
  archiveStorageFn = archiveWorkspaceStorageToTarGz,
}) {
  const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'vf-ws-backup-'));
  const snapshotId = formatSnapshotTimestamp();
  const basePrefix = buildWorkspaceSnapshotPrefix(target.path_prefix, target.workspace_id);
  const snapshotPrefix = `${basePrefix}/${snapshotId}/`;

  try {
    const dataArchivePath = path.join(tempDir, 'workspace-data.tar.gz');
    const storagePath = path.join(tempDir, 'storage.tar.gz');
    const manifestPath = path.join(tempDir, 'manifest.json');

    const { bytes: dataBytes, recordCounts } = await exportDataFn(
      target.workspace_id,
      dataArchivePath
    );

    let storageBytes = 0;
    let storageObjectCount = 0;
    if (target.include_storage_files) {
      const storageArchive = await archiveStorageFn(target.workspace_id, storagePath);
      storageBytes = storageArchive.bytes;
      storageObjectCount = storageArchive.objectCount;
    }

    const uploadedFiles = [];
    const dataUpload = await provider.uploadFile(
      `${snapshotPrefix}workspace-data.tar.gz`,
      dataArchivePath,
      'application/gzip'
    );
    uploadedFiles.push(dataUpload);

    if (storageBytes > 0) {
      const storageUpload = await provider.uploadFile(
        `${snapshotPrefix}storage.tar.gz`,
        storagePath,
        'application/gzip'
      );
      uploadedFiles.push(storageUpload);
    }

    const manifest = {
      manifest_version: 'vectraforge-workspace-backup-v1',
      workspace_id: target.workspace_id,
      snapshot_id: snapshotId,
      created_at: new Date().toISOString(),
      provider: target.provider,
      bucket: target.bucket,
      record_counts: recordCounts,
      data_bytes: dataBytes,
      storage_bytes: storageBytes,
      storage_objects: storageObjectCount,
      files: uploadedFiles,
    };
    await fs.promises.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    const manifestUpload = await provider.uploadFile(
      `${snapshotPrefix}manifest.json`,
      manifestPath,
      'application/json'
    );

    const totalBytes = dataBytes + storageBytes + (manifestUpload.size_bytes || 0);

    const retentionCap = Math.max(1, Number(target.retention_max_backups) || 14);
    const prunedSnapshots = [];
    try {
      const snapshots = await provider.listSnapshots(basePrefix);
      if (snapshots.length > retentionCap) {
        const toPrune = snapshots.slice(retentionCap);
        for (const oldSnap of toPrune) {
          await provider.deleteSnapshot(basePrefix, oldSnap.snapshot_id);
          prunedSnapshots.push(oldSnap.snapshot_id);
        }
      }
    } catch (pruneErr) {
      console.warn('[WorkspaceBackup] Retention pruning warning:', sanitizeBackupError(pruneErr));
    }

    const { rows } = await dbPool.query(
      `UPDATE public.workspace_backup_runs
          SET status = 'completed',
              snapshot_prefix = $2,
              record_counts = $3::jsonb,
              data_bytes = $4,
              storage_bytes = $5,
              total_bytes = $6,
              pruned_snapshots = $7::jsonb,
              error_message = NULL,
              completed_at = NOW()
        WHERE id = $1::uuid
        RETURNING *`,
      [
        run.id,
        snapshotPrefix,
        JSON.stringify(recordCounts),
        dataBytes,
        storageBytes,
        totalBytes,
        JSON.stringify(prunedSnapshots),
      ]
    );
    return rows[0];
  } catch (err) {
    const safeError = sanitizeBackupError(err);
    const { rows } = await dbPool.query(
      `UPDATE public.workspace_backup_runs
          SET status = 'failed',
              snapshot_prefix = COALESCE($2, snapshot_prefix),
              error_message = $3,
              completed_at = NOW()
        WHERE id = $1::uuid
        RETURNING *`,
      [run.id, snapshotPrefix, safeError]
    );
    return rows[0];
  } finally {
    await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

let wsSchedulerInterval = null;

export function startWorkspaceBackupScheduler() {
  if (wsSchedulerInterval) return;
  wsSchedulerInterval = setInterval(async () => {
    try {
      const { rows: dueTargets } = await dbPool.query(
        `SELECT id, workspace_id, schedule_interval_hours
           FROM public.workspace_backup_targets
          WHERE schedule_enabled = TRUE
            AND schedule_interval_hours IS NOT NULL
            AND (next_scheduled_run_at IS NULL OR next_scheduled_run_at <= NOW())
          ORDER BY next_scheduled_run_at ASC NULLS FIRST
          LIMIT 1`
      );
      if (dueTargets.length === 0) return;

      const due = dueTargets[0];
      const intervalHours = Math.max(1, Number(due.schedule_interval_hours) || 24);
      await dbPool.query(
        `UPDATE public.workspace_backup_targets
            SET next_scheduled_run_at = NOW() + make_interval(hours => $2),
                updated_at = NOW()
          WHERE id = $1::uuid`,
        [due.id, intervalHours]
      );

      let run;
      try {
        run = await claimWorkspaceBackupRunLock({
          workspaceId: due.workspace_id,
          targetId: due.id,
          triggerType: 'scheduled',
        });
      } catch (err) {
        if (err?.code === 'BACKUP_ALREADY_RUNNING') return;
        throw err;
      }

      const { target, provider } = await instantiateProviderForWorkspaceTarget(
        due.workspace_id,
        due.id
      );
      await executeClaimedWorkspaceBackupRun({ run, target, provider });
    } catch (err) {
      console.warn('[WorkspaceBackupScheduler] Scheduled check error:', sanitizeBackupError(err));
    }
  }, SCHEDULER_POLL_MS);

  if (typeof wsSchedulerInterval.unref === 'function') {
    wsSchedulerInterval.unref();
  }
}

export function stopWorkspaceBackupScheduler() {
  if (wsSchedulerInterval) {
    clearInterval(wsSchedulerInterval);
    wsSchedulerInterval = null;
  }
}
