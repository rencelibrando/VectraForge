/**
 * Workspace audit logging, secret scrubbing, and CSV export formula neutralization.
 */

import { dbPool } from './db.js';

const SENSITIVE_KEY_SUBSTRINGS = [
  'secret',
  'token',
  'password',
  'api_key',
  'apikey',
  'authorization',
  'encrypted_',
  'credential',
  'private_key',
  'cookie',
];

const FORMULA_PREFIX_RE = /^\s*[=+\-@\t\r]/;
const MAX_SCRUB_DEPTH = 8;
const MAX_STRING_PREVIEW = 512;

function isSensitiveKey(key) {
  const low = String(key || '').toLowerCase();
  return SENSITIVE_KEY_SUBSTRINGS.some((needle) => low.includes(needle));
}

export function scrubAuditMetadata(value, depth = 0) {
  if (depth > MAX_SCRUB_DEPTH) return '[TRUNCATED]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return value.length > MAX_STRING_PREVIEW
      ? `${value.slice(0, MAX_STRING_PREVIEW - 3)}...`
      : value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => scrubAuditMetadata(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (isSensitiveKey(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = scrubAuditMetadata(v, depth + 1);
      }
    }
    return out;
  }
  return String(value).slice(0, MAX_STRING_PREVIEW);
}

export function extractAuditActor(req) {
  const rawIp =
    (Array.isArray(req?.headers?.['x-forwarded-for'])
      ? req.headers['x-forwarded-for'][0]
      : req?.headers?.['x-forwarded-for']) ||
    req?.ip ||
    req?.socket?.remoteAddress ||
    null;
  const ipAddress = rawIp ? String(rawIp).split(',')[0].trim().slice(0, 64) : null;
  const requestId = req?.requestId ? String(req.requestId).slice(0, 128) : null;

  if (req?.apiKey) {
    return {
      actorType: 'api_key',
      actorUserId: null,
      actorEmail: req.apiKey.name ? `api_key:${req.apiKey.name}` : null,
      apiKeyId: req.apiKey.id || null,
      ipAddress,
      requestId,
    };
  }
  if (req?.user) {
    return {
      actorType: 'user',
      actorUserId: req.user.id || null,
      actorEmail: req.user.email || null,
      apiKeyId: null,
      ipAddress,
      requestId,
    };
  }
  return {
    actorType: 'system',
    actorUserId: null,
    actorEmail: null,
    apiKeyId: null,
    ipAddress,
    requestId,
  };
}

export async function recordWorkspaceAuditEvent({
  workspaceId,
  actorUserId = null,
  actorEmail = null,
  actorType = 'user',
  apiKeyId = null,
  action,
  resourceType,
  resourceId = null,
  summary,
  diffMetadata = {},
  ipAddress = null,
  requestId = null,
  client = null,
}) {
  if (!workspaceId || !action || !resourceType) return null;
  const safeDiff = scrubAuditMetadata(diffMetadata || {});
  const queryRunner = client || dbPool;
  const params = [
    workspaceId,
    actorUserId || null,
    actorEmail ? String(actorEmail).slice(0, 255) : null,
    ['user', 'api_key', 'system'].includes(actorType) ? actorType : 'user',
    apiKeyId || null,
    String(action).slice(0, 120),
    String(resourceType).slice(0, 80),
    resourceId !== null && resourceId !== undefined ? String(resourceId).slice(0, 200) : null,
    String(summary || action).slice(0, 500),
    JSON.stringify(safeDiff || {}),
    ipAddress ? String(ipAddress).slice(0, 64) : null,
    requestId ? String(requestId).slice(0, 128) : null,
  ];

  const sql = `
    INSERT INTO public.workspace_audit_logs (
      workspace_id,
      actor_user_id,
      actor_email,
      actor_type,
      api_key_id,
      action,
      resource_type,
      resource_id,
      summary,
      diff_metadata,
      ip_address,
      request_id
    )
    VALUES ($1::uuid, $2::uuid, $3, $4, $5::uuid, $6, $7, $8, $9, $10::jsonb, $11, $12)
    RETURNING id, created_at
  `;

  if (client) {
    const { rows } = await client.query(sql, params);
    return rows[0] || null;
  }

  try {
    const { rows } = await queryRunner.query(sql, params);
    return rows[0] || null;
  } catch (err) {
    console.warn(`[AuditLogger] Failed to write audit event ${action}:`, err?.message || err);
    return null;
  }
}

export function escapeCsvCell(rawValue) {
  let str = '';
  if (rawValue === null || rawValue === undefined) {
    str = '';
  } else if (typeof rawValue === 'object') {
    str = JSON.stringify(rawValue);
  } else {
    str = String(rawValue);
  }
  if (FORMULA_PREFIX_RE.test(str)) {
    str = `'${str}`;
  }
  const escapedQuotes = str.replace(/"/g, '""');
  return `"${escapedQuotes}"`;
}

export function formatAuditLogsCsv(rows) {
  const header = [
    'id',
    'created_at',
    'actor_type',
    'actor_email',
    'actor_user_id',
    'api_key_id',
    'action',
    'resource_type',
    'resource_id',
    'summary',
    'ip_address',
    'request_id',
    'diff_metadata',
  ].join(',');

  const lines = rows.map((row) =>
    [
      row.id,
      row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
      row.actor_type,
      row.actor_email,
      row.actor_user_id,
      row.api_key_id,
      row.action,
      row.resource_type,
      row.resource_id,
      row.summary,
      row.ip_address,
      row.request_id,
      row.diff_metadata,
    ]
      .map(escapeCsvCell)
      .join(',')
  );

  return `${header}\n${lines.join('\n')}${lines.length > 0 ? '\n' : ''}`;
}
