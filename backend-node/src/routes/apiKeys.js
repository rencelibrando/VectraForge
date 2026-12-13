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
  CORE_API_KEY_SCOPES,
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

function formatUsage30d(row) {
  const inputTokens = Number(row?.input_tokens_30d || 0);
  const outputTokens = Number(row?.output_tokens_30d || 0);
  return {
    requests: Number(row?.requests_30d || 0),
    errors: Number(row?.errors_30d || 0),
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    total_tokens: inputTokens + outputTokens,
    avg_latency_ms:
      row?.avg_latency_ms_30d !== null && row?.avg_latency_ms_30d !== undefined
        ? Number(row.avg_latency_ms_30d)
        : null,
  };
}

function formatApiKeyRow(row) {
  if (!row) return null;
  const formatted = {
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
  if ('requests_30d' in row) {
    formatted.usage_30d = formatUsage30d(row);
  }
  return formatted;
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
    return [...CORE_API_KEY_SCOPES];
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

// GET /api/api-keys — List non-secret API key records and 30d usage telemetry for the active workspace
router.get('/', requireAuth, requireWorkspaceRole(null), async (req, res, next) => {
  try {
    const includeRevoked = String(req.query.include_revoked ?? 'true').toLowerCase() !== 'false';
    const whereRevoked = includeRevoked ? '' : 'AND k.revoked_at IS NULL';

    const [keysRes, summaryRes] = await Promise.all([
      dbPool.query(
        `WITH usage_by_key AS (
           SELECT
             u.api_key_id,
             COUNT(*)::int AS requests_30d,
             COUNT(*) FILTER (WHERE u.error_code IS NOT NULL)::int AS errors_30d,
             COALESCE(SUM(u.input_tokens), 0)::bigint AS input_tokens_30d,
             COALESCE(SUM(u.output_tokens), 0)::bigint AS output_tokens_30d,
             ROUND(AVG(u.latency_ms) FILTER (WHERE u.latency_ms > 0))::int AS avg_latency_ms_30d
           FROM public.usage_events u
           WHERE u.workspace_id = $1::uuid
             AND u.api_key_id IS NOT NULL
             AND u.created_at >= NOW() - INTERVAL '30 days'
           GROUP BY u.api_key_id
         )
         SELECT
           k.id,
           k.workspace_id,
           k.created_by,
           k.name,
           k.key_prefix,
           k.allowed_kb_ids,
           k.scopes,
           k.rate_limit_rpm,
           k.last_used_at,
           k.expires_at,
           k.revoked_at,
           k.created_at,
           COALESCE(ub.requests_30d, 0)::int AS requests_30d,
           COALESCE(ub.errors_30d, 0)::int AS errors_30d,
           COALESCE(ub.input_tokens_30d, 0)::bigint AS input_tokens_30d,
           COALESCE(ub.output_tokens_30d, 0)::bigint AS output_tokens_30d,
           ub.avg_latency_ms_30d
         FROM public.api_keys k
         LEFT JOIN usage_by_key ub ON ub.api_key_id = k.id
         WHERE k.workspace_id = $1::uuid
         ${whereRevoked}
         ORDER BY (k.revoked_at IS NOT NULL) ASC, k.created_at DESC`,
        [req.workspaceId]
      ),
      dbPool.query(
        `SELECT
           (SELECT COUNT(*)::int FROM public.api_keys WHERE workspace_id = $1::uuid) AS total_keys,
           (SELECT COUNT(*)::int FROM public.api_keys
             WHERE workspace_id = $1::uuid
               AND revoked_at IS NULL
               AND (expires_at IS NULL OR expires_at > NOW())) AS active_keys,
           COUNT(*)::int AS requests_30d,
           COUNT(*) FILTER (WHERE error_code IS NOT NULL)::int AS errors_30d,
           COALESCE(SUM(input_tokens + output_tokens), 0)::bigint AS total_tokens_30d,
           ROUND((PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY latency_ms)
             FILTER (WHERE latency_ms > 0))::numeric)::int AS p50_latency_ms,
           ROUND((PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY latency_ms)
             FILTER (WHERE latency_ms > 0))::numeric)::int AS p95_latency_ms
         FROM public.usage_events
         WHERE workspace_id = $1::uuid
           AND api_key_id IS NOT NULL
           AND created_at >= NOW() - INTERVAL '30 days'`,
        [req.workspaceId]
      ),
    ]);

    const s = summaryRes.rows[0] || {};
    const totalKeys = Number(s.total_keys || 0);
    const activeKeys = Number(s.active_keys || 0);
    return res.json({
      api_keys: (keysRes.rows || []).map(formatApiKeyRow),
      summary: {
        total_keys: totalKeys,
        active_keys: activeKeys,
        revoked_or_expired_keys: Math.max(0, totalKeys - activeKeys),
        requests_30d: Number(s.requests_30d || 0),
        errors_30d: Number(s.errors_30d || 0),
        total_tokens_30d: Number(s.total_tokens_30d || 0),
        p50_latency_ms: s.p50_latency_ms !== null && s.p50_latency_ms !== undefined ? Number(s.p50_latency_ms) : null,
        p95_latency_ms: s.p95_latency_ms !== null && s.p95_latency_ms !== undefined ? Number(s.p95_latency_ms) : null,
      },
    });
  } catch (err) {
    return next(err);
  }
});

// GET /api/api-keys/:id — Fetch a single API key record and 30d usage breakdown
router.get('/:id', requireAuth, requireWorkspaceRole(null), async (req, res, next) => {
  try {
    const id = String(req.params.id || '').trim();
    if (!isValidUuid(id)) {
      throw createHttpError(400, 'Invalid API key ID.', 'INVALID_API_KEY_ID');
    }

    const [keyRes, usageRes, breakdownRes] = await Promise.all([
      dbPool.query(
        `SELECT ${API_KEY_PUBLIC_COLUMNS}
           FROM public.api_keys
          WHERE id = $1::uuid AND workspace_id = $2::uuid
          LIMIT 1`,
        [id, req.workspaceId]
      ),
      dbPool.query(
        `SELECT
           COUNT(*)::int AS requests_30d,
           COUNT(*) FILTER (WHERE error_code IS NOT NULL)::int AS errors_30d,
           COALESCE(SUM(input_tokens), 0)::bigint AS input_tokens_30d,
           COALESCE(SUM(output_tokens), 0)::bigint AS output_tokens_30d,
           ROUND(AVG(latency_ms) FILTER (WHERE latency_ms > 0))::int AS avg_latency_ms_30d
         FROM public.usage_events
         WHERE workspace_id = $1::uuid
           AND api_key_id = $2::uuid
           AND created_at >= NOW() - INTERVAL '30 days'`,
        [req.workspaceId, id]
      ),
      dbPool.query(
        `SELECT
           event_type,
           COUNT(*)::int AS requests,
           COUNT(*) FILTER (WHERE error_code IS NOT NULL)::int AS errors,
           COALESCE(SUM(input_tokens + output_tokens), 0)::bigint AS tokens,
           ROUND(AVG(latency_ms) FILTER (WHERE latency_ms > 0))::int AS avg_latency_ms
         FROM public.usage_events
         WHERE workspace_id = $1::uuid
           AND api_key_id = $2::uuid
           AND created_at >= NOW() - INTERVAL '30 days'
         GROUP BY event_type
         ORDER BY requests DESC`,
        [req.workspaceId, id]
      ),
    ]);

    if (keyRes.rows.length === 0) {
      throw createHttpError(404, 'API key not found in this workspace.', 'API_KEY_NOT_FOUND');
    }

    const formatted = formatApiKeyRow(keyRes.rows[0]);
    formatted.usage_30d = formatUsage30d(usageRes.rows[0] || {});

    return res.json({
      api_key: formatted,
      breakdown_by_event: (breakdownRes.rows || []).map((r) => ({
        event_type: r.event_type,
        requests: Number(r.requests || 0),
        errors: Number(r.errors || 0),
        tokens: Number(r.tokens || 0),
        avg_latency_ms: r.avg_latency_ms !== null && r.avg_latency_ms !== undefined ? Number(r.avg_latency_ms) : null,
      })),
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

// PATCH /api/api-keys/:id — Update name, KB allowlist, scopes, RPM limit, or expiry
router.patch(
  '/:id',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin']),
  async (req, res, next) => {
    try {
      const id = String(req.params.id || '').trim();
      if (!isValidUuid(id)) {
        throw createHttpError(400, 'Invalid API key ID.', 'INVALID_API_KEY_ID');
      }

      const existingRes = await dbPool.query(
        `SELECT ${API_KEY_PUBLIC_COLUMNS}
           FROM public.api_keys
          WHERE id = $1::uuid AND workspace_id = $2::uuid
          LIMIT 1`,
        [id, req.workspaceId]
      );
      if (existingRes.rows.length === 0) {
        throw createHttpError(404, 'API key not found in this workspace.', 'API_KEY_NOT_FOUND');
      }
      const existing = existingRes.rows[0];
      if (existing.revoked_at) {
        throw createHttpError(409, 'Cannot modify a revoked API key.', 'API_KEY_REVOKED');
      }

      const body = isPlainObject(req.body) ? req.body : {};
      const updates = [];
      const values = [];
      const diffMetadata = {};
      let idx = 1;

      if ('name' in body) {
        const name = validateKeyName(body.name);
        updates.push(`name = $${idx++}`);
        values.push(name);
        diffMetadata.name = name;
      }

      if ('scopes' in body) {
        const scopes = validateScopes(body.scopes);
        updates.push(`scopes = $${idx++}::text[]`);
        values.push(scopes);
        diffMetadata.scopes = scopes;
      }

      if ('rate_limit_rpm' in body) {
        const rpm = validateRateLimitRpm(body.rate_limit_rpm);
        updates.push(`rate_limit_rpm = $${idx++}`);
        values.push(rpm);
        diffMetadata.rate_limit_rpm = rpm;
      }

      if ('allowed_kb_ids' in body) {
        const allowedKbIds = await validateAllowedKbIds(req.workspaceId, body.allowed_kb_ids);
        updates.push(`allowed_kb_ids = $${idx++}::uuid[]`);
        values.push(allowedKbIds);
        diffMetadata.allowed_kb_ids = allowedKbIds;
      }

      if (body.clear_expiry === true || body.expires_at === null) {
        updates.push(`expires_at = NULL`);
        diffMetadata.expires_at = null;
      } else if ('expires_at' in body || 'expires_in_days' in body) {
        const expiresAt = validateExpiresAt(body.expires_at, body.expires_in_days);
        updates.push(`expires_at = $${idx++}::timestamptz`);
        values.push(expiresAt);
        diffMetadata.expires_at = expiresAt;
      }

      if (updates.length === 0) {
        throw createHttpError(400, 'No valid updatable fields were supplied.', 'EMPTY_UPDATE');
      }

      values.push(id, req.workspaceId);
      const { rows } = await dbPool.query(
        `UPDATE public.api_keys
            SET ${updates.join(', ')}
          WHERE id = $${idx++}::uuid
            AND workspace_id = $${idx}::uuid
            AND revoked_at IS NULL
         RETURNING ${API_KEY_PUBLIC_COLUMNS}`,
        values
      );

      if (rows.length === 0) {
        throw createHttpError(409, 'API key could not be updated.', 'API_KEY_CONFLICT');
      }

      invalidateApiKeyCache({ id });

      const updatedKey = formatApiKeyRow(rows[0]);
      await recordWorkspaceAuditEvent({
        workspaceId: req.workspaceId,
        ...extractAuditActor(req),
        action: 'api_key.updated',
        resourceType: 'api_key',
        resourceId: updatedKey.id,
        summary: `Updated API key ${updatedKey.name} (${updatedKey.key_prefix}...)`,
        diffMetadata,
      });

      return res.json({ api_key: updatedKey });
    } catch (err) {
      return next(err);
    }
  }
);

// POST /api/api-keys/:id/rotate — Rotate secret in-place while preserving key ID, scopes, and telemetry
router.post(
  '/:id/rotate',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin']),
  async (req, res, next) => {
    try {
      const id = String(req.params.id || '').trim();
      if (!isValidUuid(id)) {
        throw createHttpError(400, 'Invalid API key ID.', 'INVALID_API_KEY_ID');
      }

      const existingRes = await dbPool.query(
        `SELECT ${API_KEY_PUBLIC_COLUMNS}
           FROM public.api_keys
          WHERE id = $1::uuid AND workspace_id = $2::uuid
          LIMIT 1`,
        [id, req.workspaceId]
      );
      if (existingRes.rows.length === 0) {
        throw createHttpError(404, 'API key not found in this workspace.', 'API_KEY_NOT_FOUND');
      }
      if (existingRes.rows[0].revoked_at) {
        throw createHttpError(409, 'Cannot rotate a revoked API key. Create a new key instead.', 'API_KEY_REVOKED');
      }

      const body = isPlainObject(req.body) ? req.body : {};
      let nextExpiresAt = existingRes.rows[0].expires_at || null;
      if (body.clear_expiry === true || body.expires_at === null) {
        nextExpiresAt = null;
      } else if ('expires_at' in body || 'expires_in_days' in body) {
        nextExpiresAt = validateExpiresAt(body.expires_at, body.expires_in_days);
      }

      const { rawKey, keyPrefix, keyHash } = generateApiKeySecret();
      const { rows } = await dbPool.query(
        `UPDATE public.api_keys
            SET key_prefix = $1,
                key_hash = $2,
                expires_at = $3::timestamptz
          WHERE id = $4::uuid
            AND workspace_id = $5::uuid
            AND revoked_at IS NULL
         RETURNING ${API_KEY_PUBLIC_COLUMNS}`,
        [keyPrefix, keyHash, nextExpiresAt, id, req.workspaceId]
      );

      if (rows.length === 0) {
        throw createHttpError(409, 'API key could not be rotated.', 'API_KEY_CONFLICT');
      }

      invalidateApiKeyCache({ id });

      const rotatedKey = formatApiKeyRow(rows[0]);
      await recordWorkspaceAuditEvent({
        workspaceId: req.workspaceId,
        ...extractAuditActor(req),
        action: 'api_key.rotated',
        resourceType: 'api_key',
        resourceId: rotatedKey.id,
        summary: `Rotated API key ${rotatedKey.name} (new prefix ${keyPrefix}...)`,
        diffMetadata: { name: rotatedKey.name, key_prefix: keyPrefix },
      });

      return res.json({
        api_key: rotatedKey,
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
