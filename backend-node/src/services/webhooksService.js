/**
 * Outbound Webhooks, HMAC-SHA256 signing, SSRF validation, bounded retry delivery, and Team Alert Rules.
 */

import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { isValidUuid } from '../middleware/workspaceAuth.js';
import { decryptSecret, encryptSecret } from '../utils/crypto.js';
import { recordWorkspaceAuditEvent } from './auditLogger.js';
import { isPrivateOrRestrictedIp } from './backups/ssrfGuard.js';
import { dbPool } from './db.js';
import { formatChannelPayload } from './webhooks/channelAdapters.js';

export const WEBHOOK_EVENTS = Object.freeze([
  'document.ready',
  'document.failed',
  'kb.reindexed',
  'eval.completed',
  'eval.regressed',
  'alert.triggered',
  'webhook.test',
]);
const SUBSCRIBABLE_EVENTS = new Set([
  'document.ready',
  'document.failed',
  'kb.reindexed',
  'eval.completed',
  'eval.regressed',
  'alert.triggered',
]);
const VALID_RULE_TYPES = new Set([
  'document_failed',
  'document_expiring',
  'eval_regressed',
  'kb_reindexed',
  'rate_limit_spike',
]);
const VALID_CHANNEL_TYPES = new Set(['webhook', 'slack', 'teams', 'discord', 'email']);
const RULE_TYPE_BY_EVENT = Object.freeze({
  'document.failed': 'document_failed',
  'kb.reindexed': 'kb_reindexed',
  'eval.regressed': 'eval_regressed',
});
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const WEBHOOK_PUBLIC_COLS = `
  id, workspace_id, name, target_url, secret_hint, subscribed_events,
  is_enabled, last_status_code, last_delivered_at, last_error,
  created_by, created_at, updated_at
`;

const ALERT_PUBLIC_COLS = `
  id, workspace_id, name, rule_type, channel_type, webhook_id,
  channel_target_hint, threshold_config, is_enabled,
  last_triggered_at, trigger_count, created_by, created_at, updated_at
`;

function httpError(status, message, code) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

const MAX_RESPONSE_BYTES = 4096;

async function resolveAndValidateOutboundTarget(rawUrl, options = {}) {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!trimmed || trimmed.length > 1024) {
    throw httpError(400, 'target_url must be a valid HTTP or HTTPS URL (max 1024 chars).', 'INVALID_WEBHOOK_URL');
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw httpError(400, 'target_url must be a valid HTTP or HTTPS URL.', 'INVALID_WEBHOOK_URL');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw httpError(400, 'Only http:// and https:// webhook URLs are supported.', 'SSRF_BLOCKED');
  }
  if (parsed.username || parsed.password) {
    throw httpError(400, 'Webhook URL must not embed credentials.', 'INVALID_WEBHOOK_URL');
  }

  const allowPrivate =
    options.allowPrivate !== undefined
      ? Boolean(options.allowPrivate)
      : String(process.env.ALLOW_PRIVATE_WEBHOOK_URLS || 'false').toLowerCase() === 'true';

  if (process.env.NODE_ENV === 'production' && !allowPrivate && parsed.protocol !== 'https:') {
    throw httpError(400, 'Webhook URLs must use https:// in production.', 'SSRF_HTTPS_REQUIRED');
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!host) {
    throw httpError(400, 'Webhook URL is missing a hostname.', 'INVALID_WEBHOOK_URL');
  }

  let pinnedAddress = null;
  let pinnedFamily = null;
  const hostIpVersion = net.isIP(host);

  if (!allowPrivate) {
    if (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host === 'metadata.google.internal'
    ) {
      throw httpError(400, `Blocked restricted webhook host '${host}' (SSRF policy).`, 'SSRF_BLOCKED');
    }
    if (hostIpVersion) {
      if (isPrivateOrRestrictedIp(host)) {
        throw httpError(400, `Blocked private or metadata IP '${host}' (SSRF policy).`, 'SSRF_BLOCKED');
      }
      pinnedAddress = host;
      pinnedFamily = hostIpVersion;
    } else {
      const lookup = options.lookupFn || ((h) => dns.lookup(h, { all: true }));
      let resolved;
      try {
        resolved = await lookup(host);
      } catch {
        throw httpError(400, `Could not resolve webhook hostname '${host}'.`, 'WEBHOOK_DNS_FAILED');
      }
      if (!Array.isArray(resolved) || resolved.length === 0) {
        throw httpError(400, `Webhook hostname '${host}' resolved to no addresses.`, 'WEBHOOK_DNS_FAILED');
      }
      for (const entry of resolved) {
        if (isPrivateOrRestrictedIp(entry.address)) {
          throw httpError(
            400,
            `Webhook hostname '${host}' resolved to restricted IP '${entry.address}' (SSRF policy).`,
            'SSRF_BLOCKED'
          );
        }
      }
      const first = resolved[0];
      pinnedAddress = first.address;
      pinnedFamily = first.family || net.isIP(first.address) || 4;
    }
  } else if (hostIpVersion) {
    pinnedAddress = host;
    pinnedFamily = hostIpVersion;
  }

  return {
    url: parsed.toString(),
    parsedUrl: parsed,
    hostname: host,
    pinnedAddress,
    pinnedFamily,
  };
}

export async function validateOutboundWebhookUrl(rawUrl, options = {}) {
  const validated = await resolveAndValidateOutboundTarget(rawUrl, options);
  return validated.url;
}

export function generateWebhookSigningSecret() {
  const secret = `whsec_${crypto.randomBytes(24).toString('hex')}`;
  const hint = `whsec_****${secret.slice(-4)}`;
  return { secret, hint };
}

export function signWebhookPayload(secret, timestampSec, rawBody) {
  const mac = crypto
    .createHmac('sha256', String(secret))
    .update(`${timestampSec}.${rawBody}`, 'utf8')
    .digest('hex');
  return `sha256=${mac}`;
}

export function verifyWebhookSignature(secret, timestampSec, rawBody, signatureHeader) {
  if (!secret || !timestampSec || !signatureHeader || typeof signatureHeader !== 'string') {
    return false;
  }
  const expected = signWebhookPayload(secret, timestampSec, rawBody);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signatureHeader.trim(), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function validateSubscribedEvents(rawEvents) {
  if (!Array.isArray(rawEvents) || rawEvents.length === 0) {
    throw httpError(400, 'Select at least one subscribed event.', 'INVALID_WEBHOOK_EVENTS');
  }
  const deduped = [];
  const seen = new Set();
  for (const item of rawEvents) {
    const ev = String(item || '').trim();
    if (!SUBSCRIBABLE_EVENTS.has(ev)) {
      throw httpError(400, `Unsupported webhook event '${ev}'.`, 'INVALID_WEBHOOK_EVENTS');
    }
    if (!seen.has(ev)) {
      seen.add(ev);
      deduped.push(ev);
    }
  }
  return deduped;
}

function maskChannelTarget(channelType, rawTarget) {
  const text = String(rawTarget || '').trim();
  if (!text) return '';
  if (channelType === 'email') {
    const [local, domain] = text.split('@');
    if (!domain) return '***';
    return `${local.slice(0, 2)}***@${domain}`;
  }
  try {
    const u = new URL(text);
    const tail = u.pathname.length > 6 ? `****${u.pathname.slice(-4)}` : '';
    return `${u.origin}/${tail}`;
  } catch {
    return '***';
  }
}

async function deliverHttpOnce({
  url,
  bodyString,
  headers,
  timeoutMs = 8000,
  ssrfOptions = {},
}) {
  const start = Date.now();
  let target;
  try {
    target = await resolveAndValidateOutboundTarget(url, ssrfOptions);
  } catch (err) {
    const ssrfBlocked = err?.code === 'SSRF_BLOCKED' || err?.code === 'SSRF_HTTPS_REQUIRED';
    return {
      ok: false,
      ssrfBlocked,
      httpStatus: null,
      responsePreview: null,
      errorMessage: String(err?.message || 'Webhook target validation failed').slice(0, 300),
      latencyMs: Date.now() - start,
    };
  }

  const parsed = target.parsedUrl;
  const transport = parsed.protocol === 'https:' ? https : http;
  const bodyBuf = Buffer.from(bodyString, 'utf8');
  const reqHeaders = {
    ...headers,
    'Content-Length': String(bodyBuf.length),
  };

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const reqOptions = {
      protocol: parsed.protocol,
      hostname: parsed.hostname.replace(/^\[|\]$/g, ''),
      port: parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80,
      path: `${parsed.pathname}${parsed.search}`,
      method: 'POST',
      headers: reqHeaders,
      timeout: timeoutMs,
      ...(parsed.protocol === 'https:' ? { servername: target.hostname } : {}),
      ...(target.pinnedAddress
        ? {
            lookup: (_host, opts, cb) => {
              const callback = typeof opts === 'function' ? opts : cb;
              if (typeof opts === 'object' && opts?.all) {
                callback(null, [{ address: target.pinnedAddress, family: target.pinnedFamily || 4 }]);
              } else {
                callback(null, target.pinnedAddress, target.pinnedFamily || 4);
              }
            },
          }
        : {}),
    };

    const req = transport.request(reqOptions, (res) => {
      const status = Number(res.statusCode || 0);
      if (status >= 300 && status < 400 && res.headers.location) {
        res.destroy();
        finish({
          ok: false,
          ssrfBlocked: true,
          httpStatus: status,
          responsePreview: null,
          errorMessage: 'Outbound redirect blocked (SSRF policy).',
          latencyMs: Date.now() - start,
        });
        return;
      }

      const chunks = [];
      let totalBytes = 0;
      let truncated = false;
      res.on('data', (chunk) => {
        if (truncated) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        const remaining = MAX_RESPONSE_BYTES - totalBytes;
        if (buf.length >= remaining) {
          chunks.push(buf.subarray(0, remaining));
          totalBytes += remaining;
          truncated = true;
          res.destroy();
        } else {
          chunks.push(buf);
          totalBytes += buf.length;
        }
      });

      const finalizeResponse = () => {
        const text = Buffer.concat(chunks).toString('utf8');
        const ok = status >= 200 && status < 300;
        finish({
          ok,
          ssrfBlocked: false,
          httpStatus: status || null,
          responsePreview: text.slice(0, 500),
          errorMessage: ok ? null : `HTTP ${status}`,
          latencyMs: Date.now() - start,
        });
      };

      res.on('end', finalizeResponse);
      res.on('close', finalizeResponse);
      res.on('error', () => finalizeResponse());
    });

    req.on('timeout', () => {
      req.destroy(new Error('Outbound request timed out'));
    });
    req.on('error', (err) => {
      finish({
        ok: false,
        ssrfBlocked: false,
        httpStatus: null,
        responsePreview: null,
        errorMessage: String(err?.message || 'Outbound request failed').slice(0, 300),
        latencyMs: Date.now() - start,
      });
    });

    req.end(bodyBuf);
  });
}

async function executeWebhookDeliveryRow({
  webhookRow,
  deliveryRow,
  workspaceId,
  ssrfOptions = {},
  maxAttemptsOverride = null,
}) {
  const secret = decryptSecret(webhookRow.encrypted_signing_secret, workspaceId);
  const rawBody = JSON.stringify(deliveryRow.payload);
  const maxAttempts = Math.max(
    1,
    Math.min(5, Number(maxAttemptsOverride || deliveryRow.max_attempts || 3))
  );

  let attempt = Number(deliveryRow.attempt_count || 0);
  let lastResult = null;

  for (let i = 0; i < maxAttempts; i += 1) {
    attempt += 1;
    const timestampSec = String(Math.floor(Date.now() / 1000));
    const signature = signWebhookPayload(secret, timestampSec, rawBody);
    lastResult = await deliverHttpOnce({
      url: webhookRow.target_url,
      bodyString: rawBody,
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'VectraForge-Webhooks/1.0',
        'X-VectraForge-Event': deliveryRow.event_type,
        'X-VectraForge-Delivery': deliveryRow.id,
        'X-VectraForge-Timestamp': timestampSec,
        'X-VectraForge-Signature': signature,
      },
      ssrfOptions,
    });
    if (lastResult.ok || lastResult.ssrfBlocked) break;
    if (i < maxAttempts - 1) {
      await new Promise((resolve) => setTimeout(resolve, 150 * (i + 1)));
    }
  }

  const finalStatus = lastResult?.ok ? 'delivered' : 'failed';
  const updRes = await dbPool.query(
    `UPDATE public.webhook_deliveries
        SET status = $1,
            attempt_count = $2,
            http_status = $3,
            response_preview = $4,
            error_message = $5,
            latency_ms = $6,
            delivered_at = CASE WHEN $1 = 'delivered' THEN NOW() ELSE delivered_at END,
            updated_at = NOW()
      WHERE id = $7::uuid AND workspace_id = $8::uuid
      RETURNING *`,
    [
      finalStatus,
      attempt,
      lastResult?.httpStatus ?? null,
      lastResult?.responsePreview ?? null,
      lastResult?.errorMessage ?? null,
      lastResult?.latencyMs ?? null,
      deliveryRow.id,
      workspaceId,
    ]
  );

  await dbPool.query(
    `UPDATE public.workspace_webhooks
        SET last_status_code = $1,
            last_delivered_at = CASE WHEN $2 = 'delivered' THEN NOW() ELSE last_delivered_at END,
            last_error = $3,
            updated_at = NOW()
      WHERE id = $4::uuid AND workspace_id = $5::uuid`,
    [
      lastResult?.httpStatus ?? null,
      finalStatus,
      lastResult?.errorMessage ?? null,
      webhookRow.id,
      workspaceId,
    ]
  );

  return updRes.rows[0];
}

export async function listWorkspaceWebhooks(workspaceId) {
  const { rows } = await dbPool.query(
    `SELECT ${WEBHOOK_PUBLIC_COLS}
       FROM public.workspace_webhooks
      WHERE workspace_id = $1::uuid
      ORDER BY created_at DESC`,
    [workspaceId]
  );
  return rows;
}

export async function createWorkspaceWebhook({
  workspaceId,
  userId,
  name,
  targetUrl,
  subscribedEvents,
  isEnabled = true,
  actor = {},
  ssrfOptions = {},
}) {
  const cleanName = String(name || '').trim();
  if (cleanName.length < 2 || cleanName.length > 120) {
    throw httpError(400, 'Webhook name must be between 2 and 120 characters.', 'INVALID_WEBHOOK_NAME');
  }
  const normalizedUrl = await validateOutboundWebhookUrl(targetUrl, ssrfOptions);
  const events = validateSubscribedEvents(subscribedEvents);
  const { secret, hint } = generateWebhookSigningSecret();
  const encrypted = encryptSecret(secret, workspaceId);

  const { rows } = await dbPool.query(
    `INSERT INTO public.workspace_webhooks (
       workspace_id, name, target_url, encrypted_signing_secret, secret_hint,
       subscribed_events, is_enabled, created_by
     )
     VALUES ($1::uuid, $2, $3, $4, $5, $6::text[], $7, $8::uuid)
     RETURNING ${WEBHOOK_PUBLIC_COLS}`,
    [workspaceId, cleanName, normalizedUrl, encrypted, hint, events, Boolean(isEnabled), userId || null]
  );

  const webhook = rows[0];
  await recordWorkspaceAuditEvent({
    workspaceId,
    ...actor,
    action: 'webhook.created',
    resourceType: 'webhook',
    resourceId: webhook.id,
    summary: `Created outbound webhook "${webhook.name}"`,
    diffMetadata: { subscribed_events: events, is_enabled: webhook.is_enabled },
  });

  return { webhook, signing_secret: secret };
}

export async function updateWorkspaceWebhook({
  workspaceId,
  webhookId,
  patch = {},
  actor = {},
  ssrfOptions = {},
}) {
  if (!isValidUuid(webhookId)) {
    throw httpError(400, 'Invalid webhook ID.', 'INVALID_WEBHOOK_ID');
  }
  const updates = [];
  const params = [];
  let idx = 1;
  let rotatedSecret = null;

  if (patch.name !== undefined) {
    const cleanName = String(patch.name || '').trim();
    if (cleanName.length < 2 || cleanName.length > 120) {
      throw httpError(400, 'Webhook name must be between 2 and 120 characters.', 'INVALID_WEBHOOK_NAME');
    }
    updates.push(`name = $${idx++}`);
    params.push(cleanName);
  }
  if (patch.target_url !== undefined) {
    const normalizedUrl = await validateOutboundWebhookUrl(patch.target_url, ssrfOptions);
    updates.push(`target_url = $${idx++}`);
    params.push(normalizedUrl);
  }
  if (patch.subscribed_events !== undefined) {
    const events = validateSubscribedEvents(patch.subscribed_events);
    updates.push(`subscribed_events = $${idx++}::text[]`);
    params.push(events);
  }
  if (patch.is_enabled !== undefined) {
    updates.push(`is_enabled = $${idx++}`);
    params.push(Boolean(patch.is_enabled));
  }
  if (patch.rotate_secret === true) {
    const { secret, hint } = generateWebhookSigningSecret();
    rotatedSecret = secret;
    updates.push(`encrypted_signing_secret = $${idx++}`, `secret_hint = $${idx++}`);
    params.push(encryptSecret(secret, workspaceId), hint);
  }
  if (updates.length === 0) {
    throw httpError(400, 'No valid fields provided to update webhook.', 'EMPTY_UPDATE');
  }

  params.push(webhookId, workspaceId);
  const { rows } = await dbPool.query(
    `UPDATE public.workspace_webhooks
        SET ${updates.join(', ')}, updated_at = NOW()
      WHERE id = $${idx++}::uuid AND workspace_id = $${idx}::uuid
      RETURNING ${WEBHOOK_PUBLIC_COLS}`,
    params
  );
  if (rows.length === 0) {
    throw httpError(404, 'Webhook not found.', 'WEBHOOK_NOT_FOUND');
  }

  await recordWorkspaceAuditEvent({
    workspaceId,
    ...actor,
    action: 'webhook.updated',
    resourceType: 'webhook',
    resourceId: webhookId,
    summary: `Updated outbound webhook "${rows[0].name}"`,
    diffMetadata: { rotated_secret: Boolean(rotatedSecret), is_enabled: rows[0].is_enabled },
  });

  return {
    webhook: rows[0],
    ...(rotatedSecret ? { signing_secret: rotatedSecret } : {}),
  };
}

export async function deleteWorkspaceWebhook({ workspaceId, webhookId, actor = {} }) {
  if (!isValidUuid(webhookId)) {
    throw httpError(400, 'Invalid webhook ID.', 'INVALID_WEBHOOK_ID');
  }
  const { rows } = await dbPool.query(
    'DELETE FROM public.workspace_webhooks WHERE id = $1::uuid AND workspace_id = $2::uuid RETURNING id, name',
    [webhookId, workspaceId]
  );
  if (rows.length === 0) {
    throw httpError(404, 'Webhook not found.', 'WEBHOOK_NOT_FOUND');
  }
  await recordWorkspaceAuditEvent({
    workspaceId,
    ...actor,
    action: 'webhook.deleted',
    resourceType: 'webhook',
    resourceId: rows[0].id,
    summary: `Deleted outbound webhook "${rows[0].name}"`,
  });
  return { deleted: true, id: rows[0].id };
}

export async function testWorkspaceWebhook({ workspaceId, webhookId, actor = {}, ssrfOptions = {} }) {
  if (!isValidUuid(webhookId)) {
    throw httpError(400, 'Invalid webhook ID.', 'INVALID_WEBHOOK_ID');
  }
  const hookRes = await dbPool.query(
    'SELECT * FROM public.workspace_webhooks WHERE id = $1::uuid AND workspace_id = $2::uuid LIMIT 1',
    [webhookId, workspaceId]
  );
  if (hookRes.rows.length === 0) {
    throw httpError(404, 'Webhook not found.', 'WEBHOOK_NOT_FOUND');
  }
  const wsRes = await dbPool.query('SELECT name FROM public.workspaces WHERE id = $1::uuid LIMIT 1', [
    workspaceId,
  ]);

  const eventId = crypto.randomUUID();
  const payload = formatChannelPayload('webhook', {
    eventId,
    eventType: 'webhook.test',
    workspaceId,
    workspaceName: wsRes.rows[0]?.name || 'Workspace',
    title: 'Webhook connectivity test',
    summary: `Test notification for "${hookRes.rows[0].name}"`,
    data: { webhook_id: webhookId, test: true },
  });

  const delivInsert = await dbPool.query(
    `INSERT INTO public.webhook_deliveries (workspace_id, webhook_id, event_type, event_id, payload, max_attempts)
     VALUES ($1::uuid, $2::uuid, 'webhook.test', $3::uuid, $4::jsonb, 1)
     RETURNING *`,
    [workspaceId, webhookId, eventId, JSON.stringify(payload)]
  );
  const delivery = await executeWebhookDeliveryRow({
    webhookRow: hookRes.rows[0],
    deliveryRow: delivInsert.rows[0],
    workspaceId,
    ssrfOptions,
    maxAttemptsOverride: 1,
  });

  await recordWorkspaceAuditEvent({
    workspaceId,
    ...actor,
    action: 'webhook.tested',
    resourceType: 'webhook',
    resourceId: webhookId,
    summary: `Tested outbound webhook "${hookRes.rows[0].name}" (${delivery.status})`,
    diffMetadata: { status: delivery.status, http_status: delivery.http_status },
  });

  return { delivery };
}

export async function listWebhookDeliveries({ workspaceId, webhookId = '', status = '', limit = 30, offset = 0 }) {
  const safeLimit = Math.max(1, Math.min(100, Number.parseInt(String(limit ?? 30), 10) || 30));
  const safeOffset = Math.max(0, Number.parseInt(String(offset ?? 0), 10) || 0);
  const conditions = ['d.workspace_id = $1::uuid'];
  const params = [workspaceId];

  const cleanHookId = String(webhookId || '').trim();
  if (cleanHookId && cleanHookId !== 'all') {
    if (!isValidUuid(cleanHookId)) {
      throw httpError(400, 'webhook_id must be a valid UUID.', 'INVALID_WEBHOOK_ID');
    }
    params.push(cleanHookId);
    conditions.push(`d.webhook_id = $${params.length}::uuid`);
  }
  const cleanStatus = String(status || '').trim().toLowerCase();
  if (cleanStatus && cleanStatus !== 'all') {
    if (!['pending', 'delivered', 'failed'].includes(cleanStatus)) {
      throw httpError(400, 'Invalid delivery status filter.', 'INVALID_STATUS');
    }
    params.push(cleanStatus);
    conditions.push(`d.status = $${params.length}`);
  }

  const whereSql = conditions.join(' AND ');
  const [summaryRes, countRes, rowsRes] = await Promise.all([
    dbPool.query(
      `SELECT
         COUNT(*)::int AS total,
         COUNT(*) FILTER (WHERE status = 'delivered')::int AS delivered_count,
         COUNT(*) FILTER (WHERE status = 'failed')::int AS failed_count,
         COUNT(*) FILTER (WHERE status = 'pending')::int AS pending_count
       FROM public.webhook_deliveries
       WHERE workspace_id = $1::uuid`,
      [workspaceId]
    ),
    dbPool.query(`SELECT COUNT(*)::int AS total FROM public.webhook_deliveries d WHERE ${whereSql}`, params),
    dbPool.query(
      `SELECT d.*, w.name AS webhook_name, w.target_url
         FROM public.webhook_deliveries d
         JOIN public.workspace_webhooks w
           ON w.id = d.webhook_id AND w.workspace_id = d.workspace_id
        WHERE ${whereSql}
        ORDER BY d.created_at DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, safeLimit, safeOffset]
    ),
  ]);

  const s = summaryRes.rows[0] || {};
  return {
    deliveries: rowsRes.rows,
    total: Number(countRes.rows[0]?.total || 0),
    limit: safeLimit,
    offset: safeOffset,
    summary: {
      total: Number(s.total || 0),
      delivered_count: Number(s.delivered_count || 0),
      failed_count: Number(s.failed_count || 0),
      pending_count: Number(s.pending_count || 0),
    },
  };
}

export async function retryWebhookDelivery({ workspaceId, deliveryId, actor = {}, ssrfOptions = {} }) {
  if (!isValidUuid(deliveryId)) {
    throw httpError(400, 'Invalid delivery ID.', 'INVALID_DELIVERY_ID');
  }
  const res = await dbPool.query(
    `SELECT d.*, w.target_url, w.encrypted_signing_secret, w.name AS webhook_name
       FROM public.webhook_deliveries d
       JOIN public.workspace_webhooks w
         ON w.id = d.webhook_id AND w.workspace_id = d.workspace_id
      WHERE d.id = $1::uuid AND d.workspace_id = $2::uuid
      LIMIT 1`,
    [deliveryId, workspaceId]
  );
  if (res.rows.length === 0) {
    throw httpError(404, 'Webhook delivery not found.', 'DELIVERY_NOT_FOUND');
  }
  const row = res.rows[0];
  const delivery = await executeWebhookDeliveryRow({
    webhookRow: {
      id: row.webhook_id,
      target_url: row.target_url,
      encrypted_signing_secret: row.encrypted_signing_secret,
    },
    deliveryRow: row,
    workspaceId,
    ssrfOptions,
    maxAttemptsOverride: 1,
  });

  await recordWorkspaceAuditEvent({
    workspaceId,
    ...actor,
    action: 'webhook.delivery_retried',
    resourceType: 'webhook',
    resourceId: row.webhook_id,
    summary: `Retried webhook delivery for "${row.webhook_name}" (${delivery.status})`,
    diffMetadata: { delivery_id: delivery.id, status: delivery.status, http_status: delivery.http_status },
  });

  return { delivery };
}

function alertRuleMatchesEventThreshold(rule, eventType, data) {
  if (eventType !== 'eval.regressed') return true;
  const cfg = rule.threshold_config && typeof rule.threshold_config === 'object' ? rule.threshold_config : {};
  const minDropPct = Number(cfg.min_drop_pct ?? cfg.max_drop_pct ?? 5);
  const minDrop = Number.isFinite(minDropPct) && minDropPct > 0 ? minDropPct / 100 : 0.05;
  const targetMetric = typeof cfg.metric === 'string' && cfg.metric.trim() ? cfg.metric.trim() : null;

  const regressions = Array.isArray(data?.regressions) ? data.regressions : [];
  if (regressions.length === 0) return true;

  return regressions.some((item) => {
    if (!item || typeof item !== 'object') return false;
    if (targetMetric && item.metric && item.metric !== targetMetric) return false;
    const delta = Number(item.delta);
    return Number.isFinite(delta) ? delta <= -minDrop : true;
  });
}

export async function dispatchWorkspaceEvent({
  workspaceId,
  eventType,
  title = null,
  summary = null,
  data = {},
  ssrfOptions = {},
  maxAttemptsOverride = null,
}) {
  if (!isValidUuid(workspaceId) || !WEBHOOK_EVENTS.includes(eventType)) {
    return { matched: 0, delivered: 0, failed: 0, alerts_triggered: 0 };
  }

  const [wsRes, hooksRes] = await Promise.all([
    dbPool.query('SELECT name FROM public.workspaces WHERE id = $1::uuid LIMIT 1', [workspaceId]),
    dbPool.query(
      `SELECT * FROM public.workspace_webhooks
        WHERE workspace_id = $1::uuid
          AND is_enabled = TRUE
          AND $2 = ANY(subscribed_events)`,
      [workspaceId, eventType]
    ),
  ]);
  const workspaceName = wsRes.rows[0]?.name || 'Workspace';
  const eventId = crypto.randomUUID();
  const timestamp = new Date().toISOString();

  let delivered = 0;
  let failed = 0;
  for (const hook of hooksRes.rows) {
    try {
      const payload = formatChannelPayload('webhook', {
        eventId,
        eventType,
        timestamp,
        workspaceId,
        workspaceName,
        title: title || eventType,
        summary: summary || `Event ${eventType}`,
        data,
      });
      const ins = await dbPool.query(
        `INSERT INTO public.webhook_deliveries (workspace_id, webhook_id, event_type, event_id, payload)
         VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5::jsonb)
         RETURNING *`,
        [workspaceId, hook.id, eventType, eventId, JSON.stringify(payload)]
      );
      const result = await executeWebhookDeliveryRow({
        webhookRow: hook,
        deliveryRow: ins.rows[0],
        workspaceId,
        ssrfOptions,
        maxAttemptsOverride,
      });
      if (result.status === 'delivered') delivered += 1;
      else failed += 1;
    } catch {
      failed += 1;
    }
  }

  // Evaluate matching enabled alert rules (Webhook, Slack, Teams, Discord)
  let alertsTriggered = 0;
  const matchedRuleType = RULE_TYPE_BY_EVENT[eventType] || null;
  if (matchedRuleType) {
    const rulesRes = await dbPool.query(
      `SELECT * FROM public.workspace_alert_rules
        WHERE workspace_id = $1::uuid
          AND is_enabled = TRUE
          AND rule_type = $2`,
      [workspaceId, matchedRuleType]
    );
    for (const rule of rulesRes.rows) {
      if (!alertRuleMatchesEventThreshold(rule, eventType, data)) {
        continue;
      }
      if (['slack', 'teams', 'discord'].includes(rule.channel_type) && rule.encrypted_channel_target) {
        try {
          const targetUrl = decryptSecret(rule.encrypted_channel_target, workspaceId);
          const body = formatChannelPayload(rule.channel_type, {
            eventId,
            eventType,
            timestamp,
            workspaceId,
            workspaceName,
            title: title || rule.name,
            summary: summary || `Alert rule "${rule.name}" triggered by ${eventType}`,
            data,
          });
          const deliveryRes = await deliverHttpOnce({
            url: targetUrl,
            bodyString: JSON.stringify(body),
            headers: { 'Content-Type': 'application/json' },
            ssrfOptions,
          });
          if (deliveryRes.ok) {
            await dbPool.query(
              `UPDATE public.workspace_alert_rules
                  SET last_triggered_at = NOW(), trigger_count = trigger_count + 1, updated_at = NOW()
                WHERE id = $1::uuid AND workspace_id = $2::uuid`,
              [rule.id, workspaceId]
            );
            alertsTriggered += 1;
          }
        } catch {
          // Best-effort channel dispatch
        }
      } else if (rule.channel_type === 'webhook' && rule.webhook_id) {
        try {
          const hookRes = await dbPool.query(
            `SELECT * FROM public.workspace_webhooks
              WHERE id = $1::uuid AND workspace_id = $2::uuid AND is_enabled = TRUE
              LIMIT 1`,
            [rule.webhook_id, workspaceId]
          );
          if (hookRes.rows.length > 0) {
            const linkedHook = hookRes.rows[0];
            const payload = formatChannelPayload('webhook', {
              eventId,
              eventType: 'alert.triggered',
              timestamp,
              workspaceId,
              workspaceName,
              title: title || rule.name,
              summary: summary || `Alert rule "${rule.name}" triggered by ${eventType}`,
              data: { ...data, alert_rule_id: rule.id, alert_rule_name: rule.name, trigger_event: eventType },
            });
            const ins = await dbPool.query(
              `INSERT INTO public.webhook_deliveries (workspace_id, webhook_id, event_type, event_id, payload)
               VALUES ($1::uuid, $2::uuid, 'alert.triggered', $3::uuid, $4::jsonb)
               RETURNING *`,
              [workspaceId, linkedHook.id, eventId, JSON.stringify(payload)]
            );
            const result = await executeWebhookDeliveryRow({
              webhookRow: linkedHook,
              deliveryRow: ins.rows[0],
              workspaceId,
              ssrfOptions,
              maxAttemptsOverride,
            });
            if (result.status === 'delivered') {
              await dbPool.query(
                `UPDATE public.workspace_alert_rules
                    SET last_triggered_at = NOW(), trigger_count = trigger_count + 1, updated_at = NOW()
                  WHERE id = $1::uuid AND workspace_id = $2::uuid`,
                [rule.id, workspaceId]
              );
              alertsTriggered += 1;
            }
          }
        } catch {
          // Best-effort webhook alert dispatch
        }
      }
    }
  }

  return {
    matched: hooksRes.rows.length,
    delivered,
    failed,
    alerts_triggered: alertsTriggered,
  };
}

// Alert Rules CRUD

export async function listWorkspaceAlertRules(workspaceId) {
  const { rows } = await dbPool.query(
    `SELECT ${ALERT_PUBLIC_COLS}
       FROM public.workspace_alert_rules
      WHERE workspace_id = $1::uuid
      ORDER BY created_at DESC`,
    [workspaceId]
  );
  return rows;
}

async function resolveAlertChannelTarget({
  workspaceId,
  channelType,
  channelTarget,
  webhookId,
  ssrfOptions = {},
}) {
  if (channelType === 'webhook') {
    if (!isValidUuid(webhookId)) {
      throw httpError(400, 'webhook_id is required when channel_type is webhook.', 'INVALID_WEBHOOK_ID');
    }
    const check = await dbPool.query(
      'SELECT id, name FROM public.workspace_webhooks WHERE id = $1::uuid AND workspace_id = $2::uuid LIMIT 1',
      [webhookId, workspaceId]
    );
    if (check.rows.length === 0) {
      throw httpError(404, 'Referenced webhook not found in this workspace.', 'WEBHOOK_NOT_FOUND');
    }
    return {
      webhookId: check.rows[0].id,
      encryptedTarget: null,
      targetHint: `Webhook: ${check.rows[0].name}`,
    };
  }
  const cleanTarget = String(channelTarget || '').trim();
  if (!cleanTarget) {
    throw httpError(400, 'channel_target is required for this notification channel.', 'INVALID_CHANNEL_TARGET');
  }
  if (channelType === 'email') {
    if (!EMAIL_RE.test(cleanTarget) || cleanTarget.length > 254) {
      throw httpError(400, 'channel_target must be a valid email address.', 'INVALID_EMAIL');
    }
    return {
      webhookId: null,
      encryptedTarget: encryptSecret(cleanTarget, workspaceId),
      targetHint: maskChannelTarget('email', cleanTarget),
    };
  }
  const normalizedUrl = await validateOutboundWebhookUrl(cleanTarget, ssrfOptions);
  return {
    webhookId: null,
    encryptedTarget: encryptSecret(normalizedUrl, workspaceId),
    targetHint: maskChannelTarget(channelType, normalizedUrl),
  };
}

export async function createWorkspaceAlertRule({
  workspaceId,
  userId,
  name,
  ruleType,
  channelType,
  webhookId = null,
  channelTarget = '',
  thresholdConfig = {},
  isEnabled = true,
  actor = {},
  ssrfOptions = {},
}) {
  const cleanName = String(name || '').trim();
  if (cleanName.length < 2 || cleanName.length > 120) {
    throw httpError(400, 'Alert rule name must be between 2 and 120 characters.', 'INVALID_ALERT_NAME');
  }
  const cleanRuleType = String(ruleType || '').trim().toLowerCase();
  if (!VALID_RULE_TYPES.has(cleanRuleType)) {
    throw httpError(400, `Unsupported rule_type '${cleanRuleType}'.`, 'INVALID_RULE_TYPE');
  }
  const cleanChannel = String(channelType || '').trim().toLowerCase();
  if (!VALID_CHANNEL_TYPES.has(cleanChannel)) {
    throw httpError(400, `Unsupported channel_type '${cleanChannel}'.`, 'INVALID_CHANNEL_TYPE');
  }
  const resolved = await resolveAlertChannelTarget({
    workspaceId,
    channelType: cleanChannel,
    channelTarget,
    webhookId,
    ssrfOptions,
  });
  const safeThreshold =
    thresholdConfig && typeof thresholdConfig === 'object' && !Array.isArray(thresholdConfig)
      ? thresholdConfig
      : {};

  const { rows } = await dbPool.query(
    `INSERT INTO public.workspace_alert_rules (
       workspace_id, name, rule_type, channel_type, webhook_id,
       encrypted_channel_target, channel_target_hint, threshold_config, is_enabled, created_by
     )
     VALUES ($1::uuid, $2, $3, $4, $5::uuid, $6, $7, $8::jsonb, $9, $10::uuid)
     RETURNING ${ALERT_PUBLIC_COLS}`,
    [
      workspaceId,
      cleanName,
      cleanRuleType,
      cleanChannel,
      resolved.webhookId,
      resolved.encryptedTarget,
      resolved.targetHint,
      JSON.stringify(safeThreshold),
      Boolean(isEnabled),
      userId || null,
    ]
  );

  const rule = rows[0];
  await recordWorkspaceAuditEvent({
    workspaceId,
    ...actor,
    action: 'alert_rule.created',
    resourceType: 'alert_rule',
    resourceId: rule.id,
    summary: `Created alert rule "${rule.name}" (${cleanRuleType} -> ${cleanChannel})`,
    diffMetadata: { rule_type: cleanRuleType, channel_type: cleanChannel },
  });
  return rule;
}

export async function updateWorkspaceAlertRule({
  workspaceId,
  ruleId,
  patch = {},
  actor = {},
  ssrfOptions = {},
}) {
  if (!isValidUuid(ruleId)) {
    throw httpError(400, 'Invalid alert rule ID.', 'INVALID_ALERT_ID');
  }
  const existingRes = await dbPool.query(
    'SELECT * FROM public.workspace_alert_rules WHERE id = $1::uuid AND workspace_id = $2::uuid LIMIT 1',
    [ruleId, workspaceId]
  );
  if (existingRes.rows.length === 0) {
    throw httpError(404, 'Alert rule not found.', 'ALERT_RULE_NOT_FOUND');
  }
  const existing = existingRes.rows[0];
  const updates = [];
  const params = [];
  let idx = 1;

  if (patch.name !== undefined) {
    const cleanName = String(patch.name || '').trim();
    if (cleanName.length < 2 || cleanName.length > 120) {
      throw httpError(400, 'Alert rule name must be between 2 and 120 characters.', 'INVALID_ALERT_NAME');
    }
    updates.push(`name = $${idx++}`);
    params.push(cleanName);
  }
  if (patch.is_enabled !== undefined) {
    updates.push(`is_enabled = $${idx++}`);
    params.push(Boolean(patch.is_enabled));
  }
  if (patch.threshold_config !== undefined) {
    if (
      !patch.threshold_config ||
      typeof patch.threshold_config !== 'object' ||
      Array.isArray(patch.threshold_config)
    ) {
      throw httpError(400, 'threshold_config must be a JSON object.', 'INVALID_THRESHOLD_CONFIG');
    }
    updates.push(`threshold_config = $${idx++}::jsonb`);
    params.push(JSON.stringify(patch.threshold_config));
  }
  if (patch.channel_target !== undefined || patch.webhook_id !== undefined) {
    const resolved = await resolveAlertChannelTarget({
      workspaceId,
      channelType: existing.channel_type,
      channelTarget: patch.channel_target,
      webhookId: patch.webhook_id,
      ssrfOptions,
    });
    updates.push(
      `webhook_id = $${idx++}::uuid`,
      `encrypted_channel_target = $${idx++}`,
      `channel_target_hint = $${idx++}`
    );
    params.push(resolved.webhookId, resolved.encryptedTarget, resolved.targetHint);
  }
  if (updates.length === 0) {
    throw httpError(400, 'No valid fields provided to update alert rule.', 'EMPTY_UPDATE');
  }

  params.push(ruleId, workspaceId);
  const { rows } = await dbPool.query(
    `UPDATE public.workspace_alert_rules
        SET ${updates.join(', ')}, updated_at = NOW()
      WHERE id = $${idx++}::uuid AND workspace_id = $${idx}::uuid
      RETURNING ${ALERT_PUBLIC_COLS}`,
    params
  );

  await recordWorkspaceAuditEvent({
    workspaceId,
    ...actor,
    action: 'alert_rule.updated',
    resourceType: 'alert_rule',
    resourceId: ruleId,
    summary: `Updated alert rule "${rows[0].name}"`,
    diffMetadata: { is_enabled: rows[0].is_enabled },
  });
  return rows[0];
}

export async function deleteWorkspaceAlertRule({ workspaceId, ruleId, actor = {} }) {
  if (!isValidUuid(ruleId)) {
    throw httpError(400, 'Invalid alert rule ID.', 'INVALID_ALERT_ID');
  }
  const { rows } = await dbPool.query(
    'DELETE FROM public.workspace_alert_rules WHERE id = $1::uuid AND workspace_id = $2::uuid RETURNING id, name',
    [ruleId, workspaceId]
  );
  if (rows.length === 0) {
    throw httpError(404, 'Alert rule not found.', 'ALERT_RULE_NOT_FOUND');
  }
  await recordWorkspaceAuditEvent({
    workspaceId,
    ...actor,
    action: 'alert_rule.deleted',
    resourceType: 'alert_rule',
    resourceId: rows[0].id,
    summary: `Deleted alert rule "${rows[0].name}"`,
  });
  return { deleted: true, id: rows[0].id };
}

export async function testWorkspaceAlertRule({
  workspaceId,
  ruleId,
  actor = {},
  ssrfOptions = {},
}) {
  if (!isValidUuid(ruleId)) {
    throw httpError(400, 'Invalid alert rule ID.', 'INVALID_ALERT_ID');
  }
  const ruleRes = await dbPool.query(
    'SELECT * FROM public.workspace_alert_rules WHERE id = $1::uuid AND workspace_id = $2::uuid LIMIT 1',
    [ruleId, workspaceId]
  );
  if (ruleRes.rows.length === 0) {
    throw httpError(404, 'Alert rule not found.', 'ALERT_RULE_NOT_FOUND');
  }
  const rule = ruleRes.rows[0];
  let response;

  if (rule.channel_type === 'webhook') {
    if (!rule.webhook_id) {
      throw httpError(
        400,
        'Linked webhook was deleted. Reassign this alert rule to an active webhook.',
        'WEBHOOK_UNLINKED'
      );
    }
    const res = await testWorkspaceWebhook({
      workspaceId,
      webhookId: rule.webhook_id,
      actor,
      ssrfOptions,
    });
    response = {
      delivered: res.delivery.status === 'delivered',
      http_status: res.delivery.http_status,
      error_message: res.delivery.error_message,
    };
  } else if (rule.channel_type === 'email') {
    const payload = formatChannelPayload('email', {
      eventId: crypto.randomUUID(),
      eventType: 'alert.triggered',
      workspaceId,
      title: `Test Alert: ${rule.name}`,
      summary: `Email alert target (${rule.channel_target_hint}) validated.`,
    });
    response = {
      delivered: false,
      http_status: null,
      error_message:
        'SMTP mail delivery is not configured on this gateway. Use Slack, Teams, Discord, or Outbound Webhook for live alerts.',
      preview: payload.subject,
    };
  } else {
    if (!rule.encrypted_channel_target) {
      throw httpError(400, 'Alert rule is missing an encrypted channel target.', 'INVALID_CHANNEL_TARGET');
    }
    const targetUrl = decryptSecret(rule.encrypted_channel_target, workspaceId);
    const body = formatChannelPayload(rule.channel_type, {
      eventId: crypto.randomUUID(),
      eventType: 'alert.triggered',
      workspaceId,
      title: `Test Alert: ${rule.name}`,
      summary: 'Connectivity check from VectraForge Alerts & Webhooks.',
    });
    const result = await deliverHttpOnce({
      url: targetUrl,
      bodyString: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' },
      ssrfOptions,
    });
    response = {
      delivered: result.ok,
      http_status: result.httpStatus,
      error_message: result.errorMessage,
    };
  }

  await recordWorkspaceAuditEvent({
    workspaceId,
    ...actor,
    action: 'alert_rule.tested',
    resourceType: 'alert_rule',
    resourceId: rule.id,
    summary: `Tested alert rule "${rule.name}" (${response.delivered ? 'delivered' : 'failed'})`,
    diffMetadata: { channel_type: rule.channel_type, delivered: response.delivered },
  });

  return response;
}
