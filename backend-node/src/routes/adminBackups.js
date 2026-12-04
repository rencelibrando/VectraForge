/**
 * Platform Owner Multi-Cloud Backup Management API (/api/admin/backups/*).
 *
 * Strictly protected by requireAuth + requirePlatformOwner + rate limiting.
 * Never returns decrypted credentials or raw encrypted_credentials ciphertext.
 */

import crypto from 'node:crypto';
import express from 'express';
import { requireAuth } from '../middleware/auth.js';
import {
  recordPlatformAuditLog,
  requirePlatformOwner,
} from '../middleware/platformOwnerAuth.js';
import { isValidUuid } from '../middleware/workspaceAuth.js';
import {
  buildBackupCredentialAad,
  claimBackupRunLock,
  executeClaimedBackupRun,
  instantiateProviderForTarget,
} from '../services/backups/backupRunner.js';
import {
  SNAPSHOT_ID_REGEX,
  normalizePathPrefix,
} from '../services/backups/providers/baseProvider.js';
import {
  BACKUP_PROVIDERS_CATALOG,
  defaultBackupProviderRegistry,
} from '../services/backups/providers/registry.js';
import { dbPool } from '../services/db.js';
import { createInternalRateLimiter } from '../services/rateLimitStore.js';
import { encryptSecret } from '../utils/crypto.js';

const router = express.Router();

const backupActionLimiter = createInternalRateLimiter({
  routeKey: 'admin-backup-actions',
  limitRpm: 20,
});

const PUBLIC_TARGET_COLUMNS = `
  id, name, provider, bucket, region, endpoint_url, path_prefix,
  force_path_style, credentials_hint, retention_max_backups,
  include_storage_files, schedule_enabled, schedule_interval_hours,
  next_scheduled_run_at, is_default, last_tested_at, last_test_status,
  last_test_error, created_by, created_at, updated_at
`;

function badRequest(message, code = 'VALIDATION_ERROR') {
  const err = new Error(message);
  err.status = 400;
  err.code = code;
  return err;
}

function validateBucketName(bucket) {
  const trimmed = typeof bucket === 'string' ? bucket.trim() : '';
  if (!trimmed || trimmed.length > 255 || /\s/.test(trimmed)) {
    throw badRequest('bucket must be a non-empty bucket name without spaces.');
  }
  return trimmed;
}

function validateTargetName(name) {
  const trimmed = typeof name === 'string' ? name.trim() : '';
  if (trimmed.length < 2 || trimmed.length > 100) {
    throw badRequest('Backup target name must be between 2 and 100 characters.');
  }
  return trimmed;
}

function validateRetention(val, fallback = 14) {
  if (val === undefined || val === null) return fallback;
  const num = Number(val);
  if (!Number.isInteger(num) || num < 1 || num > 365) {
    throw badRequest('retention_max_backups must be an integer between 1 and 365.');
  }
  return num;
}

function validateScheduleInterval(enabled, intervalHours) {
  if (!enabled) return null;
  const num = Number(intervalHours ?? 24);
  if (!Number.isInteger(num) || num < 1 || num > 720) {
    throw badRequest('schedule_interval_hours must be an integer between 1 and 720.');
  }
  return num;
}

// GET /api/admin/backups/providers: Supported cloud backup provider metadata.
router.get('/providers', requireAuth, requirePlatformOwner, (_req, res) => {
  return res.json({ providers: BACKUP_PROVIDERS_CATALOG });
});

// GET /api/admin/backups/targets: List configured backup targets (safe fields only).
router.get('/targets', requireAuth, requirePlatformOwner, async (_req, res, next) => {
  try {
    const { rows } = await dbPool.query(
      `SELECT ${PUBLIC_TARGET_COLUMNS}
         FROM public.backup_targets
        ORDER BY is_default DESC, created_at DESC`
    );
    return res.json({ targets: rows });
  } catch (err) {
    return next(err);
  }
});

// POST /api/admin/backups/targets: Create and encrypt a new cloud backup target.
router.post(
  '/targets',
  requireAuth,
  requirePlatformOwner,
  backupActionLimiter,
  async (req, res, next) => {
    try {
      const body = req.body || {};
      const name = validateTargetName(body.name);
      const providerKey = String(body.provider || '').trim().toLowerCase();
      const ProviderClass = defaultBackupProviderRegistry.getClass(providerKey);
      const bucket = validateBucketName(body.bucket);
      const pathPrefix = normalizePathPrefix(body.path_prefix);
      const retention = validateRetention(body.retention_max_backups, 14);
      const includeStorage =
        body.include_storage_files !== undefined ? Boolean(body.include_storage_files) : true;
      const scheduleEnabled = Boolean(body.schedule_enabled);
      const scheduleIntervalHours = validateScheduleInterval(
        scheduleEnabled,
        body.schedule_interval_hours
      );
      const isDefault = Boolean(body.is_default);

      const credentials = body.credentials && typeof body.credentials === 'object'
        ? body.credentials
        : {};

      const normalized = await ProviderClass.validateAndNormalize(
        {
          bucket,
          region: body.region,
          endpoint_url: body.endpoint_url,
          force_path_style: body.force_path_style,
        },
        credentials
      );

      const targetId = crypto.randomUUID();
      const encryptedCredentials = encryptSecret(
        JSON.stringify(credentials),
        buildBackupCredentialAad(targetId)
      );

      const client = await dbPool.connect();
      let created;
      try {
        await client.query('BEGIN');
        if (isDefault) {
          await client.query('UPDATE public.backup_targets SET is_default = FALSE WHERE is_default = TRUE');
        }
        const { rows } = await client.query(
          `INSERT INTO public.backup_targets (
             id, name, provider, bucket, region, endpoint_url, path_prefix,
             force_path_style, encrypted_credentials, credentials_hint,
             retention_max_backups, include_storage_files,
             schedule_enabled, schedule_interval_hours, next_scheduled_run_at,
             is_default, created_by
           )
           VALUES (
             $1::uuid, $2, $3, $4, $5, $6, $7,
             $8, $9, $10,
             $11, $12,
             $13, $14,
             CASE WHEN $13 THEN NOW() + make_interval(hours => COALESCE($14, 24)) ELSE NULL END,
             $15, $16::uuid
           )
           RETURNING ${PUBLIC_TARGET_COLUMNS}`,
          [
            targetId,
            name,
            providerKey,
            bucket,
            normalized.region,
            normalized.endpointUrl,
            pathPrefix,
            normalized.forcePathStyle,
            encryptedCredentials,
            normalized.credentialsHint,
            retention,
            includeStorage,
            scheduleEnabled,
            scheduleIntervalHours,
            isDefault,
            req.user.id,
          ]
        );
        created = rows[0];
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }

      await recordPlatformAuditLog({
        userId: req.user.id,
        email: req.user.email,
        action: 'backup_target.create',
        resourceType: 'backup_target',
        resourceId: created.id,
        details: { provider: providerKey, bucket, name },
      });

      return res.status(201).json({ target: created });
    } catch (err) {
      return next(err);
    }
  }
);

// PATCH /api/admin/backups/targets/:id: Update backup target config and optionally rotate credentials.
router.patch(
  '/targets/:id',
  requireAuth,
  requirePlatformOwner,
  backupActionLimiter,
  async (req, res, next) => {
    try {
      const targetId = String(req.params.id || '').trim();
      if (!isValidUuid(targetId)) {
        return res.status(400).json({ error: 'Invalid backup target ID.', code: 'INVALID_TARGET_ID' });
      }

      const existingRes = await dbPool.query(
        `SELECT * FROM public.backup_targets WHERE id = $1::uuid LIMIT 1`,
        [targetId]
      );
      if (existingRes.rows.length === 0) {
        return res.status(404).json({ error: 'Backup target not found.', code: 'BACKUP_TARGET_NOT_FOUND' });
      }
      const existing = existingRes.rows[0];
      const body = req.body || {};

      const nextName = 'name' in body ? validateTargetName(body.name) : existing.name;
      const nextBucket = 'bucket' in body ? validateBucketName(body.bucket) : existing.bucket;
      const nextPathPrefix =
        'path_prefix' in body ? normalizePathPrefix(body.path_prefix) : existing.path_prefix;
      const nextRetention =
        'retention_max_backups' in body
          ? validateRetention(body.retention_max_backups, existing.retention_max_backups)
          : existing.retention_max_backups;
      const nextIncludeStorage =
        'include_storage_files' in body
          ? Boolean(body.include_storage_files)
          : existing.include_storage_files;
      const nextScheduleEnabled =
        'schedule_enabled' in body ? Boolean(body.schedule_enabled) : existing.schedule_enabled;
      const nextScheduleInterval = validateScheduleInterval(
        nextScheduleEnabled,
        'schedule_interval_hours' in body
          ? body.schedule_interval_hours
          : existing.schedule_interval_hours
      );
      const nextIsDefault = 'is_default' in body ? Boolean(body.is_default) : existing.is_default;

      const ProviderClass = defaultBackupProviderRegistry.getClass(existing.provider);
      let nextRegion = 'region' in body ? String(body.region || '').trim() : existing.region;
      let nextEndpoint =
        'endpoint_url' in body
          ? body.endpoint_url
            ? String(body.endpoint_url).trim()
            : null
          : existing.endpoint_url;
      let nextForcePathStyle =
        'force_path_style' in body ? Boolean(body.force_path_style) : existing.force_path_style;
      let nextEncryptedCredentials = existing.encrypted_credentials;
      let nextCredentialsHint = existing.credentials_hint;

      const hasNewCredentials =
        body.credentials &&
        typeof body.credentials === 'object' &&
        Object.keys(body.credentials).length > 0;

      if (hasNewCredentials) {
        const normalized = await ProviderClass.validateAndNormalize(
          {
            bucket: nextBucket,
            region: nextRegion,
            endpoint_url: nextEndpoint,
            force_path_style: nextForcePathStyle,
          },
          body.credentials
        );
        nextRegion = normalized.region;
        nextEndpoint = normalized.endpointUrl;
        nextForcePathStyle = normalized.forcePathStyle;
        nextCredentialsHint = normalized.credentialsHint;
        nextEncryptedCredentials = encryptSecret(
          JSON.stringify(body.credentials),
          buildBackupCredentialAad(targetId)
        );
      } else if ('endpoint_url' in body && nextEndpoint) {
        const { validateBackupEndpointUrl } = await import('../services/backups/ssrfGuard.js');
        nextEndpoint = await validateBackupEndpointUrl(nextEndpoint);
      }

      const client = await dbPool.connect();
      let updated;
      try {
        await client.query('BEGIN');
        if (nextIsDefault) {
          await client.query(
            'UPDATE public.backup_targets SET is_default = FALSE WHERE is_default = TRUE AND id <> $1::uuid',
            [targetId]
          );
        }
        const { rows } = await client.query(
          `UPDATE public.backup_targets
              SET name = $2,
                  bucket = $3,
                  region = $4,
                  endpoint_url = $5,
                  path_prefix = $6,
                  force_path_style = $7,
                  encrypted_credentials = $8,
                  credentials_hint = $9,
                  retention_max_backups = $10,
                  include_storage_files = $11,
                  schedule_enabled = $12,
                  schedule_interval_hours = $13,
                  next_scheduled_run_at = CASE
                    WHEN $12 THEN NOW() + make_interval(hours => COALESCE($13, 24))
                    ELSE NULL
                  END,
                  is_default = $14,
                  updated_at = NOW()
            WHERE id = $1::uuid
            RETURNING ${PUBLIC_TARGET_COLUMNS}`,
          [
            targetId,
            nextName,
            nextBucket,
            nextRegion,
            nextEndpoint,
            nextPathPrefix,
            nextForcePathStyle,
            nextEncryptedCredentials,
            nextCredentialsHint,
            nextRetention,
            nextIncludeStorage,
            nextScheduleEnabled,
            nextScheduleInterval,
            nextIsDefault,
          ]
        );
        updated = rows[0];
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }

      await recordPlatformAuditLog({
        userId: req.user.id,
        email: req.user.email,
        action: 'backup_target.update',
        resourceType: 'backup_target',
        resourceId: targetId,
        details: { rotated_credentials: hasNewCredentials, bucket: nextBucket },
      });

      return res.json({ target: updated });
    } catch (err) {
      return next(err);
    }
  }
);

// DELETE /api/admin/backups/targets/:id: Remove a configured backup target.
router.delete(
  '/targets/:id',
  requireAuth,
  requirePlatformOwner,
  backupActionLimiter,
  async (req, res, next) => {
    try {
      const targetId = String(req.params.id || '').trim();
      if (!isValidUuid(targetId)) {
        return res.status(400).json({ error: 'Invalid backup target ID.', code: 'INVALID_TARGET_ID' });
      }
      const { rows } = await dbPool.query(
        `DELETE FROM public.backup_targets WHERE id = $1::uuid RETURNING id, name, provider`,
        [targetId]
      );
      if (rows.length === 0) {
        return res.status(404).json({ error: 'Backup target not found.', code: 'BACKUP_TARGET_NOT_FOUND' });
      }
      await recordPlatformAuditLog({
        userId: req.user.id,
        email: req.user.email,
        action: 'backup_target.delete',
        resourceType: 'backup_target',
        resourceId: targetId,
        details: { name: rows[0].name, provider: rows[0].provider },
      });
      return res.json({ deleted: true, id: targetId });
    } catch (err) {
      return next(err);
    }
  }
);

// POST /api/admin/backups/targets/:id/test: Live connectivity test against the cloud bucket.
router.post(
  '/targets/:id/test',
  requireAuth,
  requirePlatformOwner,
  backupActionLimiter,
  async (req, res, next) => {
    try {
      const targetId = String(req.params.id || '').trim();
      if (!isValidUuid(targetId)) {
        return res.status(400).json({ error: 'Invalid backup target ID.', code: 'INVALID_TARGET_ID' });
      }

      const { provider } = await instantiateProviderForTarget(targetId);
      try {
        const result = await provider.testConnection();
        const { rows } = await dbPool.query(
          `UPDATE public.backup_targets
              SET last_tested_at = NOW(),
                  last_test_status = 'ok',
                  last_test_error = NULL,
                  updated_at = NOW()
            WHERE id = $1::uuid
            RETURNING ${PUBLIC_TARGET_COLUMNS}`,
          [targetId]
        );
        return res.json({
          ok: true,
          latency_ms: result.latency_ms,
          message: result.message,
          target: rows[0],
        });
      } catch (connErr) {
        const safeErr = String(connErr?.message || 'Connection test failed').slice(0, 400);
        const { rows } = await dbPool.query(
          `UPDATE public.backup_targets
              SET last_tested_at = NOW(),
                  last_test_status = 'error',
                  last_test_error = $2,
                  updated_at = NOW()
            WHERE id = $1::uuid
            RETURNING ${PUBLIC_TARGET_COLUMNS}`,
          [targetId, safeErr]
        );
        return res.status(200).json({
          ok: false,
          latency_ms: 0,
          error: safeErr,
          target: rows[0],
        });
      }
    } catch (err) {
      return next(err);
    }
  }
);

// POST /api/admin/backups/targets/:id/run: Trigger a live backup (returns 409 if already running).
router.post(
  '/targets/:id/run',
  requireAuth,
  requirePlatformOwner,
  backupActionLimiter,
  async (req, res, next) => {
    try {
      const targetId = String(req.params.id || '').trim();
      if (!isValidUuid(targetId)) {
        return res.status(400).json({ error: 'Invalid backup target ID.', code: 'INVALID_TARGET_ID' });
      }

      // Validate target exists and passes SSRF before claiming the global backup lock.
      const { target, provider } = await instantiateProviderForTarget(targetId);
      const run = await claimBackupRunLock({
        targetId,
        triggerType: 'manual',
        triggeredBy: req.user.id,
      });

      await recordPlatformAuditLog({
        userId: req.user.id,
        email: req.user.email,
        action: 'backup_run.trigger',
        resourceType: 'backup_run',
        resourceId: run.id,
        details: { target_id: targetId, provider: target.provider, bucket: target.bucket },
      });

      const waitForCompletion =
        String(req.query.wait || '').toLowerCase() === 'true' || req.body?.wait === true;

      if (waitForCompletion) {
        const finished = await executeClaimedBackupRun({ run, target, provider });
        return res.status(200).json({ run: finished });
      }

      // Execute asynchronously so the UI can poll /api/admin/backups/runs smoothly.
      setImmediate(() => {
        executeClaimedBackupRun({ run, target, provider }).catch((err) => {
          console.error('[AdminBackups] Unhandled async backup execution error:', err);
        });
      });

      return res.status(202).json({ run });
    } catch (err) {
      return next(err);
    }
  }
);

// GET /api/admin/backups/runs: Paginated backup execution history.
router.get('/runs', requireAuth, requirePlatformOwner, async (req, res, next) => {
  try {
    const limit = Math.max(1, Math.min(100, Number.parseInt(String(req.query.limit || '25'), 10) || 25));
    const targetId = typeof req.query.target_id === 'string' ? req.query.target_id.trim() : '';

    const params = [limit];
    let whereSql = '';
    if (targetId) {
      if (!isValidUuid(targetId)) {
        return res.status(400).json({ error: 'Invalid target_id filter.', code: 'INVALID_TARGET_ID' });
      }
      params.push(targetId);
      whereSql = 'WHERE r.target_id = $2::uuid';
    }

    const { rows } = await dbPool.query(
      `SELECT r.*,
              t.name AS target_name,
              t.provider AS target_provider,
              t.bucket AS target_bucket
         FROM public.backup_runs r
         JOIN public.backup_targets t ON t.id = r.target_id
         ${whereSql}
        ORDER BY r.started_at DESC
        LIMIT $1`,
      params
    );
    return res.json({ runs: rows });
  } catch (err) {
    return next(err);
  }
});

// GET /api/admin/backups/targets/:id/snapshots: List remote snapshots stored on the cloud provider.
router.get('/targets/:id/snapshots', requireAuth, requirePlatformOwner, async (req, res, next) => {
  try {
    const targetId = String(req.params.id || '').trim();
    if (!isValidUuid(targetId)) {
      return res.status(400).json({ error: 'Invalid backup target ID.', code: 'INVALID_TARGET_ID' });
    }
    const { target, provider } = await instantiateProviderForTarget(targetId);
    const snapshots = await provider.listSnapshots(target.path_prefix);
    return res.json({
      target_id: targetId,
      bucket: target.bucket,
      path_prefix: target.path_prefix,
      snapshots,
    });
  } catch (err) {
    return next(err);
  }
});

// DELETE /api/admin/backups/targets/:id/snapshots/:snapshotId: Delete a remote snapshot prefix.
router.delete(
  '/targets/:id/snapshots/:snapshotId',
  requireAuth,
  requirePlatformOwner,
  backupActionLimiter,
  async (req, res, next) => {
    try {
      const targetId = String(req.params.id || '').trim();
      const snapshotId = String(req.params.snapshotId || '').trim();
      if (!isValidUuid(targetId)) {
        return res.status(400).json({ error: 'Invalid backup target ID.', code: 'INVALID_TARGET_ID' });
      }
      if (!SNAPSHOT_ID_REGEX.test(snapshotId)) {
        return res.status(400).json({
          error: 'Invalid snapshotId format. Expected YYYYMMDD_HHMMSS.',
          code: 'INVALID_SNAPSHOT_ID',
        });
      }

      const { target, provider } = await instantiateProviderForTarget(targetId);
      const result = await provider.deleteSnapshot(target.path_prefix, snapshotId);

      await recordPlatformAuditLog({
        userId: req.user.id,
        email: req.user.email,
        action: 'backup_snapshot.delete',
        resourceType: 'backup_snapshot',
        resourceId: `${targetId}/${snapshotId}`,
        details: { deleted_count: result.deleted_count, bucket: target.bucket },
      });

      return res.json({
        deleted: true,
        snapshot_id: snapshotId,
        deleted_count: result.deleted_count,
      });
    } catch (err) {
      return next(err);
    }
  }
);

export default router;
