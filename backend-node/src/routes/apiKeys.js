/**
 * Workspace-scoped Developer API key management routes (/api/api-keys).
 *
 * Security invariants:
 * - Generates 256-bit CSPRNG keys prefixed with `rag_sk_live_`.
 * - Stores only the SHA-256 hex digest (`key_hash`) and short prefix (`key_prefix`).
 * - Returns the raw `secret_key` exactly once on POST /api/api-keys; never returns `key_hash`.
 * - Verifies all `allowed_kb_ids` belong to the caller's active workspace before persisting.
 * - Restricts key creation and revocation to workspace owners and admins.
 */

import crypto from 'crypto';
import express from 'express';
import {
  API_KEY_PREFIX,
  VALID_API_KEY_SCOPES,
  hashApiKey,
  invalidateApiKeyCache,
  isValidApiKeyScope,
} from '../middleware/apiKeyAuth.js';
import { requireAuth } from '../middleware/auth.js';
import { isValidUuid, requireWorkspaceRole } from '../middleware/workspaceAuth.js';
import { extractAuditActor, recordWorkspaceAuditEvent } from '../services/auditLogger.js';
import { dbPool } from '../services/db.js';

const router = express.Router();

const CONTROL_CHARS_RE = /[\r\n\x00]/;
const MIN_RPM = 1;
const MAX_RPM = 10_000;
const DEFAULT_RPM = 60;
const MAX_EXPIRY_DAYS = 3650;

const API_KEY_PUBLIC_COLUMNS = `
  id,
  workspace_id,
  created_by,
  name,
  key_prefix,
  allowed_kb_ids,
  scopes,
  rate_limit_rpm,
  last_used_at,
  expires_at,
  revoked_at,
  created_at
`;

function createHttpError(status, message, code) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Generate a fresh 256-bit `rag_sk_live_...` developer API secret and its stored metadata.
 *
 * @returns {{ rawKey: string, keyPrefix: string, keyHash: string }}
 */
export function generateApiKeySecret() {
  const randomHex = crypto.randomBytes(32).toString('hex');
  const rawKey = `${API_KEY_PREFIX}${randomHex}`;
  const keyPrefix = rawKey.slice(0, API_KEY_PREFIX.length + 8);
  const keyHash = hashApiKey(rawKey);
  return { rawKey, keyPrefix, keyHash };
}

function formatApiKeyRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    workspace_id: row.workspace_id,
    created_by: row.created_by || null,
    name: row.name,
    key_prefix: row.key_prefix,
    allowed_kb_ids: Array.isArray(row.allowed_kb_ids) ? row.allowed_kb_ids.map(String) : null,
    scopes: Array.isArray(row.scopes) ? row.scopes.map(String) : [],
    rate_limit_rpm: Number(row.rate_limit_rpm || DEFAULT_RPM),
    last_used_at: row.last_used_at || null,
    expires_at: row.expires_at || null,
    revoked_at: row.revoked_at || null,
    created_at: row.created_at,
  };
}

function validateKeyName(rawName) {
  if (typeof rawName !== 'string') {
    throw createHttpError(400, 'name is required.', 'VALIDATION_ERROR');
  }
  const trimmed = rawName.trim();
  if (!trimmed) {
    throw createHttpError(400, 'name cannot be empty.', 'VALIDATION_ERROR');
  }
  if (CONTROL_CHARS_RE.test(trimmed)) {
    throw createHttpError(400, 'name contains forbidden control characters.', 'VALIDATION_ERROR');
  }
  if (trimmed.length > 120) {
    throw createHttpError(400, 'name cannot exceed 120 characters.', 'VALIDATION_ERROR');
  }
  return trimmed;
}

function validateScopes(rawScopes) {
  if (rawScopes === undefined || rawScopes === null) {
    return [...VALID_API_KEY_SCOPES];
  }
  if (!Array.isArray(rawScopes) || rawScopes.length === 0) {
    throw createHttpError(
      400,
      `scopes must be a non-empty array of: ${VALID_API_KEY_SCOPES.join(', ')}.`,
      'INVALID_SCOPES'
    );
  }
  const unique = [];
  const seen = new Set();
  for (const item of rawScopes) {
    const scope = typeof item === 'string' ? item.trim() : '';
    if (!isValidApiKeyScope(scope)) {
      throw createHttpError(
        400,
        `Unsupported scope '${scope}'. Allowed scopes: ${VALID_API_KEY_SCOPES.join(', ')}.`,
        'INVALID_SCOPES'
      );
    }
    if (!seen.has(scope)) {
      seen.add(scope);
      unique.push(scope);
    }
  }
  return unique;
}

function validateRateLimitRpm(rawRpm) {
  if (rawRpm === undefined || rawRpm === null || rawRpm === '') {
    return DEFAULT_RPM;
  }
  const rpm = Number(rawRpm);
  if (!Number.isInteger(rpm) || rpm < MIN_RPM || rpm > MAX_RPM) {
    throw createHttpError(
      400,
      `rate_limit_rpm must be an integer between ${MIN_RPM} and ${MAX_RPM}.`,
      'INVALID_RATE_LIMIT'
    );
  }
  return rpm;
}

function validateExpiresAt(rawExpiresAt, rawExpiresInDays) {
  if (rawExpiresAt !== undefined && rawExpiresAt !== null && rawExpiresAt !== '') {
    const parsed = new Date(String(rawExpiresAt));
    if (Number.isNaN(parsed.getTime())) {
      throw createHttpError(400, 'expires_at must be a valid ISO-8601 timestamp.', 'INVALID_EXPIRY');
    }
    if (parsed.getTime() <= Date.now()) {
      throw createHttpError(400, 'expires_at must be in the future.', 'INVALID_EXPIRY');
    }
    return parsed.toISOString();
  }

  if (rawExpiresInDays !== undefined && rawExpiresInDays !== null && rawExpiresInDays !== '') {
    const days = Number(rawExpiresInDays);
    if (!Number.isInteger(days) || days < 1 || days > MAX_EXPIRY_DAYS) {
      throw createHttpError(
        400,
        `expires_in_days must be an integer between 1 and ${MAX_EXPIRY_DAYS}.`,
        'INVALID_EXPIRY'
      );
    }
    return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
  }

  return null;
}

async function validateAllowedKbIds(workspaceId, rawAllowedKbIds) {
  if (rawAllowedKbIds === undefined || rawAllowedKbIds === null) {
    return null;
  }
  if (!Array.isArray(rawAllowedKbIds)) {
    throw createHttpError(
      400,
      'allowed_kb_ids must be null (all KBs) or an array of Knowledge Base UUIDs.',
      'INVALID_ALLOWED_KBS'
    );
  }
  if (rawAllowedKbIds.length === 0) {
    throw createHttpError(
      400,
      'Select at least one Knowledge Base or set allowed_kb_ids to null for all workspace KBs.',
      'INVALID_ALLOWED_KBS'
    );
  }

  const uniqueIds = [];
  const seen = new Set();
  for (const rawId of rawAllowedKbIds) {
    const kbId = typeof rawId === 'string' ? rawId.trim() : '';
    if (!isValidUuid(kbId)) {
      throw createHttpError(400, 'Every entry in allowed_kb_ids must be a valid UUID.', 'INVALID_ALLOWED_KBS');
    }
    if (!seen.has(kbId)) {
      seen.add(kbId);
      uniqueIds.push(kbId);
    }
  }

  const { rows } = await dbPool.query(
    `SELECT id
       FROM public.knowledge_bases
      WHERE workspace_id = $1::uuid
        AND id = ANY($2::uuid[])`,
    [workspaceId, uniqueIds]
  );

  if (rows.length !== uniqueIds.length) {
    throw createHttpError(
      400,
      'One or more allowed_kb_ids do not belong to the active workspace.',
      'INVALID_ALLOWED_KBS'
    );
  }

  return uniqueIds;
}

// GET /api/api-keys — List non-secret API key records for the active workspace
router.get('/', requireAuth, requireWorkspaceRole(null), async (req, res, next) => {
  try {
    const includeRevoked = String(req.query.include_revoked ?? 'true').toLowerCase() !== 'false';
    const whereRevoked = includeRevoked ? '' : 'AND revoked_at IS NULL';

    const { rows } = await dbPool.query(
      `SELECT ${API_KEY_PUBLIC_COLUMNS}
         FROM public.api_keys
        WHERE workspace_id = $1::uuid
        ${whereRevoked}
        ORDER BY (revoked_at IS NOT NULL) ASC, created_at DESC`,
      [req.workspaceId]
    );

    return res.json({
      api_keys: (rows || []).map(formatApiKeyRow),
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/api-keys — Generate a scoped rag_sk_live_... API key (returned once)
router.post(
  '/',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin']),
  async (req, res, next) => {
    try {
      const body = isPlainObject(req.body) ? req.body : {};
      const name = validateKeyName(body.name);
      const scopes = validateScopes(body.scopes);
      const rateLimitRpm = validateRateLimitRpm(body.rate_limit_rpm);
      const expiresAt = validateExpiresAt(body.expires_at, body.expires_in_days);
      const allowedKbIds = await validateAllowedKbIds(req.workspaceId, body.allowed_kb_ids);

      const { rawKey, keyPrefix, keyHash } = generateApiKeySecret();

      const { rows } = await dbPool.query(
        `INSERT INTO public.api_keys (
           workspace_id,
           created_by,
           name,
           key_prefix,
           key_hash,
           allowed_kb_ids,
           scopes,
           rate_limit_rpm,
           expires_at
         )
         VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6::uuid[], $7::text[], $8, $9::timestamptz)
         RETURNING ${API_KEY_PUBLIC_COLUMNS}`,
        [
          req.workspaceId,
          req.user.id,
          name,
          keyPrefix,
          keyHash,
          allowedKbIds,
          scopes,
          rateLimitRpm,
          expiresAt,
        ]
      );

      const createdKey = formatApiKeyRow(rows[0]);
      await recordWorkspaceAuditEvent({
        workspaceId: req.workspaceId,
        ...extractAuditActor(req),
        action: 'api_key.created',
        resourceType: 'api_key',
        resourceId: createdKey.id,
        summary: `Created API key ${name} (${keyPrefix}...)`,
        diffMetadata: { name, key_prefix: keyPrefix, scopes, allowed_kb_ids: allowedKbIds },
      });

      return res.status(201).json({
        api_key: createdKey,
        secret_key: rawKey,
      });
    } catch (err) {
      return next(err);
    }
  }
);

// DELETE /api/api-keys/:id — Soft-revoke an API key immediately
router.delete(
  '/:id',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin']),
  async (req, res, next) => {
    try {
      const id = String(req.params.id || '').trim();
      if (!isValidUuid(id)) {
        throw createHttpError(400, 'Invalid API key ID.', 'INVALID_API_KEY_ID');
      }

      const { rows } = await dbPool.query(
        `UPDATE public.api_keys
            SET revoked_at = COALESCE(revoked_at, NOW())
          WHERE id = $1::uuid
            AND workspace_id = $2::uuid
         RETURNING ${API_KEY_PUBLIC_COLUMNS}`,
        [id, req.workspaceId]
      );

      if (rows.length === 0) {
        throw createHttpError(404, 'API key not found in this workspace.', 'API_KEY_NOT_FOUND');
      }

      invalidateApiKeyCache({ id });

      const revokedKey = formatApiKeyRow(rows[0]);
      await recordWorkspaceAuditEvent({
        workspaceId: req.workspaceId,
        ...extractAuditActor(req),
        action: 'api_key.revoked',
        resourceType: 'api_key',
        resourceId: revokedKey.id,
        summary: `Revoked API key ${revokedKey.name} (${revokedKey.key_prefix}...)`,
        diffMetadata: { name: revokedKey.name, key_prefix: revokedKey.key_prefix },
      });

      return res.json({
        revoked: true,
        api_key: revokedKey,
      });
    } catch (err) {
      return next(err);
    }
  }
);

export default router;
