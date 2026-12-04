/**
 * Database & Storage backup execution engine, retention pruner, and scheduler.
 *
 * Security & Reliability invariants:
 * - Zero shell interpolation: executes pg_dump via child_process.spawn(..., { shell: false })
 *   passing DB credentials via child env (PGPASSWORD), never CLI args or logs.
 * - Atomic concurrency lock via PostgreSQL unique index idx_backup_runs_single_active
 *   (maps unique violation 23505 to HTTP 409 BACKUP_ALREADY_RUNNING).
 * - Cleans temporary backup files in finally on both success and failure.
 * - Redacts credentials and secrets from persisted error messages.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import { dbPool } from '../db.js';
import { decryptSecret } from '../../utils/crypto.js';
import { normalizePathPrefix } from './providers/baseProvider.js';
import { defaultBackupProviderRegistry } from './providers/registry.js';
import { validateBackupEndpointUrl } from './ssrfGuard.js';
import { createTarGzArchive } from './tarGzip.js';

export const BACKUP_AAD_PREFIX = 'platform_backup_target:';
const STORAGE_BUCKET = 'documents';
const SCHEDULER_POLL_MS = 60_000;

export function buildBackupCredentialAad(targetId) {
  return `${BACKUP_AAD_PREFIX}${String(targetId || '').trim()}`;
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

function sanitizeBackupError(err) {
  const raw = String(err?.message || err || 'Backup failed')
    .replace(/postgresql?:\/\/[^\s@]+@/gi, 'postgresql://***@')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer ***')
    .trim();
  return raw.length > 500 ? `${raw.slice(0, 497)}...` : raw;
}

function resolveDatabaseConnectionArgs() {
  const rawUrl = (process.env.DATABASE_URL || process.env.POSTGRES_DB_URL || '').trim();
  if (!rawUrl) {
    throw new Error('DATABASE_URL or POSTGRES_DB_URL must be configured to run pg_dump backups.');
  }
  const parsed = new URL(rawUrl);
  const args = [
    '-h',
    parsed.hostname || '127.0.0.1',
    '-p',
    String(parsed.port || '54422'),
    '-U',
    decodeURIComponent(parsed.username || 'postgres'),
    '-d',
    decodeURIComponent((parsed.pathname || '/postgres').replace(/^\/+/, '') || 'postgres'),
  ];
  const env = { ...process.env };
  if (parsed.password) {
    env.PGPASSWORD = decodeURIComponent(parsed.password);
  }
  const sslMode = parsed.searchParams.get('sslmode');
  if (sslMode) {
    env.PGSSLMODE = sslMode;
  }
  return { args, env };
}

/**
 * Execute pg_dump without a shell and stream stdout directly into a gzipped output file.
 *
 * @param {string[]} dumpFlags
 * @param {string} outGzPath
 * @returns {Promise<number>} Gzipped file size in bytes
 */
export async function runPgDumpToGzip(dumpFlags, outGzPath) {
  const pgDumpBin = (process.env.PG_DUMP_BIN || 'pg_dump').trim() || 'pg_dump';
  const { args: connArgs, env } = resolveDatabaseConnectionArgs();
  const fullArgs = [...connArgs, ...dumpFlags];

  const child = spawn(pgDumpBin, fullArgs, {
    shell: false,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderrBuf = '';
  child.stderr.on('data', (chunk) => {
    if (stderrBuf.length < 4000) {
      stderrBuf += chunk.toString('utf8');
    }
  });

  const exitPromise = new Promise((resolve, reject) => {
    child.on('error', (err) => {
      if (err?.code === 'ENOENT') {
        reject(
          new Error(
            `pg_dump binary '${pgDumpBin}' was not found in PATH. Install postgresql-client or set PG_DUMP_BIN.`
          )
        );
        return;
      }
      reject(err);
    });
    child.on('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(
          new Error(
            `pg_dump exited with code ${code}: ${stderrBuf.trim() || 'unknown error'}`
          )
        );
      }
    });
  });

  const gzip = zlib.createGzip({ level: 6 });
  const outStream = fs.createWriteStream(outGzPath);
  const pipePromise = pipeline(child.stdout, gzip, outStream);

  await Promise.all([pipePromise, exitPromise]);
  const stat = await fs.promises.stat(outGzPath);
  return stat.size;
}

/**
 * Archive private Supabase Storage `documents` bucket objects into a streaming .tar.gz file.
 *
 * @param {string} outTarGzPath
 * @returns {Promise<{ bytes: number, objectCount: number }>}
 */
async function archiveStorageObjectsToTarGz(outTarGzPath) {
  const supabaseUrl = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!supabaseUrl || !serviceKey) {
    return { bytes: 0, objectCount: 0 };
  }

  let objects = [];
  try {
    const { rows } = await dbPool.query(
      `SELECT name
         FROM storage.objects
        WHERE bucket_id = $1
        ORDER BY created_at ASC`,
      [STORAGE_BUCKET]
    );
    objects = rows.map((r) => String(r.name || '')).filter(Boolean);
  } catch (err) {
    console.warn('[BackupRunner] Unable to enumerate storage.objects:', err?.message || err);
    return { bytes: 0, objectCount: 0 };
  }

  if (objects.length === 0) {
    return { bytes: 0, objectCount: 0 };
  }

  const archive = createTarGzArchive(outTarGzPath);
  let archivedCount = 0;

  for (const objPath of objects) {
    const encoded = objPath
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    const url = `${supabaseUrl}/storage/v1/object/authenticated/${STORAGE_BUCKET}/${encoded}`;
    const resp = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${serviceKey}`,
        apikey: serviceKey,
      },
      signal: AbortSignal.timeout(30_000),
    });
    if (!resp.ok) {
      throw new Error(`Failed to download storage object '${objPath}' (HTTP ${resp.status}).`);
    }
    const arrayBuf = await resp.arrayBuffer();
    await archive.addBuffer(`${STORAGE_BUCKET}/${objPath}`, Buffer.from(arrayBuf));
    archivedCount += 1;
  }

  const totalBytes = await archive.finalize();
  return { bytes: totalBytes, objectCount: archivedCount };
}

/**
 * Load a backup target row, decrypt its AES-256-GCM credentials, validate SSRF, and instantiate its provider.
 *
 * @param {string} targetId
 * @param {{ registry?: any, ssrfOptions?: any }} [options]
 */
export async function instantiateProviderForTarget(targetId, options = {}) {
  const { rows } = await dbPool.query(
    `SELECT * FROM public.backup_targets WHERE id = $1::uuid LIMIT 1`,
    [targetId]
  );
  if (rows.length === 0) {
    const err = new Error('Backup target not found.');
    err.status = 404;
    err.code = 'BACKUP_TARGET_NOT_FOUND';
    throw err;
  }
  const target = rows[0];

  if (target.endpoint_url) {
    await validateBackupEndpointUrl(target.endpoint_url, options.ssrfOptions || {});
  }

  const decryptedJson = decryptSecret(
    target.encrypted_credentials,
    buildBackupCredentialAad(target.id)
  );
  const credentials = JSON.parse(decryptedJson);
  const registry = options.registry || defaultBackupProviderRegistry;
  const provider = registry.create(target, credentials);
  return { target, provider };
}

/**
 * Reserve a running backup slot in public.backup_runs atomically.
 * Throws HTTP 409 BACKUP_ALREADY_RUNNING if another backup is already in flight.
 */
export async function claimBackupRunLock({ targetId, triggerType = 'manual', triggeredBy = null }) {
  try {
    const { rows } = await dbPool.query(
      `INSERT INTO public.backup_runs (target_id, status, trigger_type, triggered_by)
       VALUES ($1::uuid, 'running', $2, $3::uuid)
       RETURNING *`,
      [targetId, triggerType, triggeredBy || null]
    );
    return rows[0];
  } catch (err) {
    if (err?.code === '23505') {
      const conflict = new Error('Another backup run is already in progress.');
      conflict.status = 409;
      conflict.code = 'BACKUP_ALREADY_RUNNING';
      throw conflict;
    }
    throw err;
  }
}

/**
 * Execute a full backup run (schema + data + optional storage + retention pruning) for an already-claimed run row.
 *
 * @param {{
 *   run: Record<string, any>,
 *   target: Record<string, any>,
 *   provider: any,
 *   dumpFn?: (flags: string[], outPath: string) => Promise<number>,
 *   archiveStorageFn?: (outPath: string) => Promise<{ bytes: number, objectCount: number }>
 * }} params
 */
export async function executeClaimedBackupRun({
  run,
  target,
  provider,
  dumpFn = runPgDumpToGzip,
  archiveStorageFn = archiveStorageObjectsToTarGz,
}) {
  const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'vectraforge-backup-'));
  const snapshotId = formatSnapshotTimestamp();
  const basePrefix = normalizePathPrefix(target.path_prefix);
  const snapshotPrefix = `${basePrefix}/${snapshotId}/`;

  try {
    const schemaPath = path.join(tempDir, 'schema.sql.gz');
    const dataPath = path.join(tempDir, 'data.sql.gz');
    const storagePath = path.join(tempDir, 'storage.tar.gz');
    const manifestPath = path.join(tempDir, 'manifest.json');

    const schemaBytes = await dumpFn(
      ['--schema-only', '--schema=public', '--no-owner', '--no-privileges'],
      schemaPath
    );

    let dataBytes = 0;
    try {
      dataBytes = await dumpFn(
        [
          '--data-only',
          '--schema=public',
          '--schema=auth',
          '--schema=storage',
          '--no-owner',
          '--no-privileges',
        ],
        dataPath
      );
    } catch (multiSchemaErr) {
      // Managed Postgres instances without superuser access to auth/storage fall back to public data.
      console.warn(
        '[BackupRunner] Full multi-schema data dump failed, retrying public schema only:',
        sanitizeBackupError(multiSchemaErr)
      );
      dataBytes = await dumpFn(
        ['--data-only', '--schema=public', '--no-owner', '--no-privileges'],
        dataPath
      );
    }

    let storageBytes = 0;
    let storageObjectCount = 0;
    if (target.include_storage_files) {
      const storageArchive = await archiveStorageFn(storagePath);
      storageBytes = storageArchive.bytes;
      storageObjectCount = storageArchive.objectCount;
    }

    const uploadedFiles = [];
    const schemaUpload = await provider.uploadFile(
      `${snapshotPrefix}schema.sql.gz`,
      schemaPath,
      'application/gzip'
    );
    uploadedFiles.push(schemaUpload);

    const dataUpload = await provider.uploadFile(
      `${snapshotPrefix}data.sql.gz`,
      dataPath,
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
      snapshot_id: snapshotId,
      created_at: new Date().toISOString(),
      provider: target.provider,
      bucket: target.bucket,
      schema_bytes: schemaBytes,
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

    const totalBytes = schemaBytes + dataBytes + storageBytes + (manifestUpload.size_bytes || 0);

    // Enforce retention_max_backups by deleting oldest snapshots beyond the configured cap.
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
      console.warn('[BackupRunner] Retention pruning warning:', sanitizeBackupError(pruneErr));
    }

    const { rows } = await dbPool.query(
      `UPDATE public.backup_runs
          SET status = 'completed',
              snapshot_prefix = $2,
              schema_bytes = $3,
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
        schemaBytes,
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
      `UPDATE public.backup_runs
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

let schedulerInterval = null;

/**
 * Start a lightweight 60s backup scheduler loop for targets with schedule_enabled=true.
 */
export function startBackupScheduler() {
  if (schedulerInterval) return;
  schedulerInterval = setInterval(async () => {
    try {
      const { rows: dueTargets } = await dbPool.query(
        `SELECT id, schedule_interval_hours
           FROM public.backup_targets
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
        `UPDATE public.backup_targets
            SET next_scheduled_run_at = NOW() + make_interval(hours => $2),
                updated_at = NOW()
          WHERE id = $1::uuid`,
        [due.id, intervalHours]
      );

      let run;
      try {
        run = await claimBackupRunLock({ targetId: due.id, triggerType: 'scheduled' });
      } catch (err) {
        if (err?.code === 'BACKUP_ALREADY_RUNNING') return;
        throw err;
      }
      const { target, provider } = await instantiateProviderForTarget(due.id);
      await executeClaimedBackupRun({ run, target, provider });
    } catch (err) {
      console.warn('[BackupScheduler] Scheduled check error:', sanitizeBackupError(err));
    }
  }, SCHEDULER_POLL_MS);

  if (typeof schedulerInterval.unref === 'function') {
    schedulerInterval.unref();
  }
}

export function stopBackupScheduler() {
  if (schedulerInterval) {
    clearInterval(schedulerInterval);
    schedulerInterval = null;
  }
}
