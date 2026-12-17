/**
 * Workspace-Scoped Cloud Backup Management API (/api/workspaces/:workspaceId/backups/*).
 *
 * Strictly gated by requireAuth + requireWorkspaceRole(['owner']) + rate limiting.
 * Never returns decrypted credentials or raw encrypted_credentials ciphertext.
 */

import crypto from 'node:crypto';
import express from 'express';
import { requireAuth } from '../middleware/auth.js';
import { isValidUuid, requireWorkspaceRole } from '../middleware/workspaceAuth.js';
import { extractAuditActor, recordWorkspaceAuditEvent } from '../services/auditLogger.js';
import {
  SNAPSHOT_ID_REGEX,
  normalizePathPrefix,
} from '../services/backups/providers/baseProvider.js';
import {
  BACKUP_PROVIDERS_CATALOG,
  defaultBackupProviderRegistry,
} from '../services/backups/providers/registry.js';
import { validateBackupEndpointUrl } from '../services/backups/ssrfGuard.js';
import {
  buildWorkspaceBackupCredentialAad,
  buildWorkspaceSnapshotPrefix,
  claimWorkspaceBackupRunLock,
  executeClaimedWorkspaceBackupRun,
  instantiateProviderForWorkspaceTarget,
  sanitizeBackupError,
} from '../services/backups/workspaceBackupRunner.js';
import { dbPool } from '../services/db.js';
import { createInternalRateLimiter } from '../services/rateLimitStore.js';
import { encryptSecret } from '../utils/crypto.js';

const router = express.Router({ mergeParams: true });

const backupActionLimiter = createInternalRateLimiter({
  routeKey: 'workspace-backup-actions',
  limitRpm: 20,
});

const PUBLIC_TARGET_COLUMNS = `
  id, workspace_id, name, provider, bucket, region, endpoint_url, path_prefix,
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

async function auditWorkspaceBackup(req, action, resourceId, summary, diffMetadata = {}) {
  const actor = extractAuditActor(req);
  await recordWorkspaceAuditEvent({
    workspaceId: req.workspaceId,
    actorUserId: actor.actorUserId,
    actorEmail: actor.actorEmail,
    actorType: actor.actorType,
    apiKeyId: actor.apiKeyId,
    action,
    resourceType: 'workspace_backup_target',
    resourceId,
    summary,
    diffMetadata,
    ipAddress: actor.ipAddress,
    requestId: actor.requestId,
  }).catch(() => {});
}

// GET /api/workspaces/:workspaceId/backups/providers
router.get('/providers', requireAuth, requireWorkspaceRole(['owner']), (_req, res) => {
  return res.json({ providers: BACKUP_PROVIDERS_CATALOG });
});

// GET /api/workspaces/:workspaceId/backups/targets
router.get('/targets', requireAuth, requireWorkspaceRole(['owner']), async (req, res, next) => {
  try {
    const { rows } = await dbPool.query(
      `SELECT ${PUBLIC_TARGET_COLUMNS}
         FROM public.workspace_backup_targets
        WHERE workspace_id = $1::uuid
        ORDER BY is_default DESC, created_at DESC`,
      [req.workspaceId]
    );
    return res.json({ targets: rows });
  } catch (err) {
    return next(err);
  }
});

// POST /api/workspaces/:workspaceId/backups/targets
router.post(
  '/targets',
  requireAuth,
  requireWorkspaceRole(['owner']),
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
      const credentials =
        body.credentials && typeof body.credentials === 'object' ? body.credentials : {};

      // Enforce public-only SSRF on all tenant backup endpoints.
      const normalized = await ProviderClass.validateAndNormalize(
        {
          bucket,
          region: body.region,
          endpoint_url: body.endpoint_url,
          force_path_style: body.force_path_style,
        },
        credentials,
        { allowPrivate: false }
      );

      const targetId = crypto.randomUUID();
      const encryptedCredentials = encryptSecret(
        JSON.stringify(credentials),
        buildWorkspaceBackupCredentialAad(req.workspaceId, targetId)
      );

      const client = await dbPool.connect();
      let created;
      try {
        await client.query('BEGIN');
        if (isDefault) {
          await client.query(
            `UPDATE public.workspace_backup_targets
                SET is_default = FALSE
              WHERE workspace_id = $1::uuid
                AND is_default = TRUE`,
            [req.workspaceId]
          );
        }
        const { rows } = await client.query(
          `INSERT INTO public.workspace_backup_targets (
             id, workspace_id, name, provider, bucket, region, endpoint_url, path_prefix,
             force_path_style, encrypted_credentials, credentials_hint,
             retention_max_backups, include_storage_files,
             schedule_enabled, schedule_interval_hours, next_scheduled_run_at,
             is_default, created_by
           )
           VALUES (
             $1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8,
             $9, $10, $11,
             $12, $13,
             $14, $15,
             CASE WHEN $14 THEN NOW() + make_interval(hours => COALESCE($15, 24)) ELSE NULL END,
             $16, $17::uuid
           )
           RETURNING ${PUBLIC_TARGET_COLUMNS}`,
          [
            targetId,
            req.workspaceId,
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

      await auditWorkspaceBackup(
        req,
        'workspace_backup_target.create',
        created.id,
        `Added workspace backup target "${name}"`,
        { provider: providerKey, bucket }
      );

      return res.status(201).json({ target: created });
    } catch (err) {
      return next(err);
    }
  }
);

// PATCH /api/workspaces/:workspaceId/backups/targets/:id
router.patch(
  '/targets/:id',
  requireAuth,
  requireWorkspaceRole(['owner']),
  backupActionLimiter,
  async (req, res, next) => {
    try {
      const targetId = String(req.params.id || '').trim();
      if (!isValidUuid(targetId)) {
        return res.status(400).json({ error: 'Invalid backup target ID.', code: 'INVALID_TARGET_ID' });
      }

      const existingRes = await dbPool.query(
        `SELECT *
           FROM public.workspace_backup_targets
          WHERE id = $1::uuid
            AND workspace_id = $2::uuid
          LIMIT 1`,
        [targetId, req.workspaceId]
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
          body.credentials,
          { allowPrivate: false }
        );
        nextRegion = normalized.region;
        nextEndpoint = normalized.endpointUrl;
        nextForcePathStyle = normalized.forcePathStyle;
        nextCredentialsHint = normalized.credentialsHint;
        nextEncryptedCredentials = encryptSecret(
          JSON.stringify(body.credentials),
          buildWorkspaceBackupCredentialAad(req.workspaceId, targetId)
        );
      } else if ('endpoint_url' in body && nextEndpoint) {
        nextEndpoint = await validateBackupEndpointUrl(nextEndpoint, { allowPrivate: false });
      }

      const client = await dbPool.connect();
      let updated;
      try {
        await client.query('BEGIN');
        if (nextIsDefault) {
          await client.query(
            `UPDATE public.workspace_backup_targets
                SET is_default = FALSE
              WHERE workspace_id = $1::uuid
                AND is_default = TRUE
                AND id <> $2::uuid`,
            [req.workspaceId, targetId]
          );
        }
        const { rows } = await client.query(
          `UPDATE public.workspace_backup_targets
              SET name = $3,
                  bucket = $4,
                  region = $5,
                  endpoint_url = $6,
                  path_prefix = $7,
                  force_path_style = $8,
                  encrypted_credentials = $9,
                  credentials_hint = $10,
                  retention_max_backups = $11,
                  include_storage_files = $12,
                  schedule_enabled = $13,
                  schedule_interval_hours = $14,
                  next_scheduled_run_at = CASE
                    WHEN $13 THEN COALESCE(next_scheduled_run_at, NOW() + make_interval(hours => COALESCE($14, 24)))
                    ELSE NULL
                  END,
                  is_default = $15,
                  updated_at = NOW()
            WHERE id = $1::uuid
              AND workspace_id = $2::uuid
            RETURNING ${PUBLIC_TARGET_COLUMNS}`,
          [
            targetId,
            req.workspaceId,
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

      await auditWorkspaceBackup(
        req,
        'workspace_backup_target.update',
        targetId,
        `Updated workspace backup target "${nextName}"`,
        { bucket: nextBucket, credentials_rotated: Boolean(hasNewCredentials) }
      );

      return res.json({ target: updated });
    } catch (err) {
      return next(err);
    }
  }
);

// DELETE /api/workspaces/:workspaceId/backups/targets/:id
router.delete(
  '/targets/:id',
  requireAuth,
  requireWorkspaceRole(['owner']),
  backupActionLimiter,
  async (req, res, next) => {
    try {
      const targetId = String(req.params.id || '').trim();
      if (!isValidUuid(targetId)) {
        return res.status(400).json({ error: 'Invalid backup target ID.', code: 'INVALID_TARGET_ID' });
      }
      const { rows } = await dbPool.query(
        `DELETE FROM public.workspace_backup_targets
          WHERE id = $1::uuid
            AND workspace_id = $2::uuid
          RETURNING id, name, bucket`,
        [targetId, req.workspaceId]
      );
      if (rows.length === 0) {
        return res.status(404).json({ error: 'Backup target not found.', code: 'BACKUP_TARGET_NOT_FOUND' });
      }

      await auditWorkspaceBackup(
        req,
        'workspace_backup_target.delete',
        targetId,
        `Deleted workspace backup target "${rows[0].name}"`,
        { bucket: rows[0].bucket }
      );

      return res.json({ deleted: true, id: targetId });
    } catch (err) {
      return next(err);
    }
  }
);

// POST /api/workspaces/:workspaceId/backups/targets/:id/test
router.post(
  '/targets/:id/test',
  requireAuth,
  requireWorkspaceRole(['owner']),
  backupActionLimiter,
  async (req, res, next) => {
    try {
      const targetId = String(req.params.id || '').trim();
      if (!isValidUuid(targetId)) {
        return res.status(400).json({ error: 'Invalid backup target ID.', code: 'INVALID_TARGET_ID' });
      }

      const { target, provider } = await instantiateProviderForWorkspaceTarget(
        req.workspaceId,
        targetId
      );
      try {
        const result = await provider.testConnection();
        await dbPool.query(
          `UPDATE public.workspace_backup_targets
              SET last_tested_at = NOW(),
                  last_test_status = 'ok',
                  last_test_error = NULL,
                  updated_at = NOW()
            WHERE id = $1::uuid
              AND workspace_id = $2::uuid`,
          [target.id, req.workspaceId]
        );
        return res.status(200).json({
          ok: true,
          latency_ms: result.latency_ms,
          message: result.message,
        });
      } catch (connErr) {
        const errText = sanitizeBackupError(connErr).slice(0, 400);
        await dbPool.query(
          `UPDATE public.workspace_backup_targets
              SET last_tested_at = NOW(),
                  last_test_status = 'error',
                  last_test_error = $3,
                  updated_at = NOW()
            WHERE id = $1::uuid
              AND workspace_id = $2::uuid`,
          [target.id, req.workspaceId, errText]
        );
        return res.status(200).json({
          ok: false,
          latency_ms: 0,
          error: errText,
        });
      }
    } catch (err) {
      return next(err);
    }
  }
);

// POST /api/workspaces/:workspaceId/backups/targets/:id/run
router.post(
  '/targets/:id/run',
  requireAuth,
  requireWorkspaceRole(['owner']),
  backupActionLimiter,
  async (req, res, next) => {
    try {
      const targetId = String(req.params.id || '').trim();
      if (!isValidUuid(targetId)) {
        return res.status(400).json({ error: 'Invalid backup target ID.', code: 'INVALID_TARGET_ID' });
      }

      const { target, provider } = await instantiateProviderForWorkspaceTarget(
        req.workspaceId,
        targetId
      );
      const run = await claimWorkspaceBackupRunLock({
        workspaceId: req.workspaceId,
        targetId: target.id,
        triggerType: 'manual',
        triggeredBy: req.user.id,
      });

      await auditWorkspaceBackup(
        req,
        'workspace_backup_run.start',
        run.id,
        `Started workspace backup run on "${target.name}"`,
        { target_id: target.id, bucket: target.bucket }
      );

      setImmediate(() => {
        executeClaimedWorkspaceBackupRun({ run, target, provider }).catch((err) => {
          console.error('[WorkspaceBackupRun] Async execution failure:', sanitizeBackupError(err));
        });
      });

      return res.status(202).json({ run });
    } catch (err) {
      return next(err);
    }
  }
);

// GET /api/workspaces/:workspaceId/backups/runs
router.get('/runs', requireAuth, requireWorkspaceRole(['owner']), async (req, res, next) => {
  try {
    const rawLimit = Number.parseInt(String(req.query?.limit || '20'), 10);
    const limit = Number.isInteger(rawLimit) ? Math.max(1, Math.min(100, rawLimit)) : 20;
    const { rows } = await dbPool.query(
      `SELECT r.*,
              t.name AS target_name,
              t.provider AS target_provider,
              t.bucket AS target_bucket
         FROM public.workspace_backup_runs r
         LEFT JOIN public.workspace_backup_targets t
           ON t.id = r.target_id AND t.workspace_id = r.workspace_id
        WHERE r.workspace_id = $1::uuid
        ORDER BY r.started_at DESC
        LIMIT $2`,
      [req.workspaceId, limit]
    );
    return res.json({ runs: rows });
  } catch (err) {
    return next(err);
  }
});

// GET /api/workspaces/:workspaceId/backups/targets/:id/snapshots
router.get(
  '/targets/:id/snapshots',
  requireAuth,
  requireWorkspaceRole(['owner']),
  async (req, res, next) => {
    try {
      const targetId = String(req.params.id || '').trim();
      if (!isValidUuid(targetId)) {
        return res.status(400).json({ error: 'Invalid backup target ID.', code: 'INVALID_TARGET_ID' });
      }
      const { target, provider } = await instantiateProviderForWorkspaceTarget(
        req.workspaceId,
        targetId
      );
      const basePrefix = buildWorkspaceSnapshotPrefix(target.path_prefix, req.workspaceId);
      const snapshots = await provider.listSnapshots(basePrefix);
      return res.json({ snapshots });
    } catch (err) {
      return next(err);
    }
  }
);

// DELETE /api/workspaces/:workspaceId/backups/targets/:id/snapshots/:snapshotId
router.delete(
  '/targets/:id/snapshots/:snapshotId',
  requireAuth,
  requireWorkspaceRole(['owner']),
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
          error: 'snapshotId must match YYYYMMDD_HHMMSS format.',
          code: 'INVALID_SNAPSHOT_ID',
        });
      }

      const { target, provider } = await instantiateProviderForWorkspaceTarget(
        req.workspaceId,
        targetId
      );
      const basePrefix = buildWorkspaceSnapshotPrefix(target.path_prefix, req.workspaceId);
      const result = await provider.deleteSnapshot(basePrefix, snapshotId);

      await auditWorkspaceBackup(
        req,
        'workspace_backup_snapshot.delete',
        snapshotId,
        `Deleted workspace backup snapshot ${snapshotId}`,
        { target_id: targetId, deleted_count: result.deleted_count }
      );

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
