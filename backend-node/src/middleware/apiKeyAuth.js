/**
 * API key authentication, scope enforcement, KB allowlist validation, and sliding-window
 * rate limiting middleware for the external Developer API (/v1/*).
 *
 * Security invariants:
 * - Accepts Bearer tokens formatted as `rag_sk_live_<secret>` only.
 * - Looks up keys strictly by SHA-256 hex digest and verifies with constant-time comparison.
 * - Rejects revoked or expired keys with 401.
 * - Enforces per-key sliding-window RPM via BaseRateLimitStore (429 + Retry-After).
 * - Enforces scopes and allowed_kb_ids (403 Forbidden) before reaching route handlers.
 * - Never logs raw API keys or hashes.
 */

import crypto from 'crypto';
import { dbPool } from '../services/db.js';
import { rateLimitStore, recordRateLimitEvent } from '../services/rateLimitStore.js';
import { isValidUuid } from './workspaceAuth.js';

export const API_KEY_PREFIX = 'rag_sk_live_';
export const CORE_API_KEY_SCOPES = Object.freeze([
  'retrieve',
  'chat',
  'documents:read',
  'documents:write',
]);
export const VALID_API_KEY_SCOPES = Object.freeze([
  'retrieve',
  'chat',
  'documents:read',
  'documents:write',
  'kbs:read',
  'kbs:write',
  'analytics:read',
  'ops:read',
  'ops:write',
]);
const VALID_SCOPE_SET = new Set(VALID_API_KEY_SCOPES);
const MIN_RAW_KEY_LENGTH = API_KEY_PREFIX.length + 16;
const MAX_RAW_KEY_LENGTH = 160;
const RAW_KEY_PATTERN = /^rag_sk_live_[A-Za-z0-9_-]+$/;
const DEFAULT_WINDOW_MS = 60_000;
const MAX_API_KEY_CACHE_ENTRIES = 1000;
const MAX_LAST_USED_TRACK_ENTRIES = 2000;

const apiKeyCache = new Map();
const lastUsedWriteTimestamps = new Map();

function getAuthCacheTtlMs() {
  const raw = process.env.AUTH_CACHE_TTL_MS;
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return 15000;
  }
  const parsed = Number.parseInt(String(raw), 10);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : 15000;
}

function getLastUsedThrottleMs() {
  const raw = process.env.API_KEY_LAST_USED_THROTTLE_MS;
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return 60000;
  }
  const parsed = Number.parseInt(String(raw), 10);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : 60000;
}

function getCachedApiKeyRow(keyHash, now) {
  const ttl = getAuthCacheTtlMs();
  if (ttl <= 0) return null;
  const entry = apiKeyCache.get(keyHash);
  if (!entry) return null;
  if (now > entry.expiresAt) {
    apiKeyCache.delete(keyHash);
    return null;
  }
  apiKeyCache.delete(keyHash);
  apiKeyCache.set(keyHash, entry);
  return entry.row;
}

function setCachedApiKeyRow(keyHash, row, now) {
  const ttl = getAuthCacheTtlMs();
  if (ttl <= 0) return;
  if (apiKeyCache.has(keyHash)) {
    apiKeyCache.delete(keyHash);
  } else if (apiKeyCache.size >= MAX_API_KEY_CACHE_ENTRIES) {
    for (const [k, v] of apiKeyCache.entries()) {
      if (now > v.expiresAt) apiKeyCache.delete(k);
    }
    while (apiKeyCache.size >= MAX_API_KEY_CACHE_ENTRIES) {
      const oldestKey = apiKeyCache.keys().next().value;
      if (oldestKey === undefined) break;
      apiKeyCache.delete(oldestKey);
    }
  }
  apiKeyCache.set(keyHash, { row, expiresAt: now + ttl });
}

/**
 * Synchronously evict cached API key records upon revocation or workspace deletion.
 *
 * @param {{ id?: string, keyHash?: string, workspaceId?: string }} [target]
 */
export function invalidateApiKeyCache({ id, keyHash, workspaceId } = {}) {
  if (!id && !keyHash && !workspaceId) {
    apiKeyCache.clear();
    lastUsedWriteTimestamps.clear();
    return;
  }
  if (keyHash) {
    apiKeyCache.delete(keyHash);
  }
  if (id || workspaceId) {
    for (const [hash, entry] of apiKeyCache.entries()) {
      if (
        (id && String(entry.row?.id) === String(id)) ||
        (workspaceId && String(entry.row?.workspace_id) === String(workspaceId))
      ) {
        apiKeyCache.delete(hash);
      }
    }
  }
  if (id) {
    lastUsedWriteTimestamps.delete(String(id));
  }
}

function shouldWriteLastUsed(keyId, now, throttleMs) {
  if (throttleMs <= 0) return true;
  const idStr = String(keyId);
  const lastWrite = lastUsedWriteTimestamps.get(idStr);
  if (lastWrite !== undefined && now - lastWrite < throttleMs) {
    return false;
  }
  if (lastUsedWriteTimestamps.has(idStr)) {
    lastUsedWriteTimestamps.delete(idStr);
  } else if (lastUsedWriteTimestamps.size >= MAX_LAST_USED_TRACK_ENTRIES) {
    const oldestKey = lastUsedWriteTimestamps.keys().next().value;
    if (oldestKey !== undefined) lastUsedWriteTimestamps.delete(oldestKey);
  }
  lastUsedWriteTimestamps.set(idStr, now);
  return true;
}

/**
 * Compute the lowercase SHA-256 hex digest of a raw API key.
 *
 * @param {string} rawKey
 * @returns {string}
 */
export function hashApiKey(rawKey) {
  return crypto.createHash('sha256').update(String(rawKey || ''), 'utf8').digest('hex');
}

/**
 * Compare two hex strings in constant time.
 *
 * @param {string} left
 * @param {string} right
 * @returns {boolean}
 */
function safeHashEquals(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') {
    return false;
  }
  const leftBuf = Buffer.from(left, 'utf8');
  const rightBuf = Buffer.from(right, 'utf8');
  if (leftBuf.length !== rightBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(leftBuf, rightBuf);
}

/**
 * Extract the raw Bearer token from an HTTP Authorization header.
 *
 * @param {import('express').Request} req
 * @returns {string | null}
 */
export function extractBearerApiKey(req) {
  const header = req.headers?.authorization;
  if (typeof header !== 'string') return null;
  const match = header.trim().match(/^Bearer\s+(\S+)$/i);
  return match ? match[1].trim() : null;
}

/**
 * Validate whether a string is a supported API key scope identifier.
 *
 * @param {string} scope
 * @returns {boolean}
 */
export function isValidApiKeyScope(scope) {
  return typeof scope === 'string' && VALID_SCOPE_SET.has(scope);
}

/**
 * Create a configurable API key authentication middleware (DIP-friendly for tests and v2 Redis).
 *
 * @param {{
 *   store?: import('../services/rateLimitStore.js').BaseRateLimitStore,
 *   pool?: import('pg').Pool,
 *   nowFn?: () => number,
 *   windowMs?: number
 * }} [options]
 */
export function createApiKeyAuthMiddleware(options = {}) {
  const store = options.store || rateLimitStore;
  const pool = options.pool || dbPool;
  const useGlobalCache = options.useCache !== undefined ? Boolean(options.useCache) : pool === dbPool;
  const nowFn = typeof options.nowFn === 'function' ? options.nowFn : () => Date.now();
  const windowMs =
    Number.isFinite(Number(options.windowMs)) && Number(options.windowMs) > 0
      ? Number(options.windowMs)
      : DEFAULT_WINDOW_MS;
  const throttleMsOverride =
    options.lastUsedThrottleMs !== undefined ? Number(options.lastUsedThrottleMs) : null;

  return async function authenticateApiKey(req, res, next) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');

    try {
      const rawToken = extractBearerApiKey(req);
      if (!rawToken) {
        return res.status(401).json({
          error: 'Missing Authorization Bearer API key.',
          code: 'MISSING_API_KEY',
        });
      }

      if (
        rawToken.length < MIN_RAW_KEY_LENGTH ||
        rawToken.length > MAX_RAW_KEY_LENGTH ||
        !RAW_KEY_PATTERN.test(rawToken)
      ) {
        return res.status(401).json({
          error: 'Invalid API key format. Expected a rag_sk_live_ bearer token.',
          code: 'INVALID_API_KEY',
        });
      }

      const now = nowFn();
      const computedHash = hashApiKey(rawToken);
      let keyRow = useGlobalCache ? getCachedApiKeyRow(computedHash, now) : null;

      if (!keyRow) {
        const { rows } = await pool.query(
          `SELECT
             id,
             workspace_id,
             name,
             key_prefix,
             key_hash,
             allowed_kb_ids,
             scopes,
             rate_limit_rpm,
             expires_at,
             revoked_at
           FROM public.api_keys
           WHERE key_hash = $1
           LIMIT 1`,
          [computedHash]
        );

        if (rows.length === 0 || !safeHashEquals(String(rows[0].key_hash || ''), computedHash)) {
          return res.status(401).json({
            error: 'Invalid API key.',
            code: 'INVALID_API_KEY',
          });
        }

        keyRow = rows[0];
        if (useGlobalCache && !keyRow.revoked_at) {
          setCachedApiKeyRow(computedHash, keyRow, now);
        }
      } else if (!safeHashEquals(String(keyRow.key_hash || ''), computedHash)) {
        return res.status(401).json({
          error: 'Invalid API key.',
          code: 'INVALID_API_KEY',
        });
      }

      if (keyRow.revoked_at) {
        return res.status(401).json({
          error: 'API key has been revoked.',
          code: 'API_KEY_REVOKED',
        });
      }

      if (keyRow.expires_at && new Date(keyRow.expires_at).getTime() <= now) {
        return res.status(401).json({
          error: 'API key has expired.',
          code: 'API_KEY_EXPIRED',
        });
      }

      const rateLimitRpm = Number(keyRow.rate_limit_rpm || 60);
      const rateState = await store.checkAndIncrement(keyRow.id, rateLimitRpm, windowMs);

      res.setHeader('X-RateLimit-Limit', String(rateState.limit));
      res.setHeader('X-RateLimit-Remaining', String(rateState.remaining));
      res.setHeader('X-RateLimit-Reset', String(Math.ceil(rateState.resetAtMs / 1000)));

      if (!rateState.allowed) {
        res.setHeader('Retry-After', String(rateState.retryAfterSec));
        recordRateLimitEvent({
          workspaceId: keyRow.workspace_id,
          apiKeyId: keyRow.id,
          routeKey: `v1:${req.path || '/'}`,
          limitRpm: rateState.limit,
          observedRpm: rateState.limit,
          ipAddress: req.ip || null,
        });
        console.warn(
          `[API Key Rate Limit] workspace=${keyRow.workspace_id} key_prefix=${keyRow.key_prefix} limit_rpm=${rateState.limit}`
        );
        return res.status(429).json({
          error: 'Rate limit exceeded for this API key. Retry after the indicated delay.',
          code: 'RATE_LIMIT_EXCEEDED',
          retry_after_seconds: rateState.retryAfterSec,
        });
      }

      req.workspaceId = keyRow.workspace_id;
      req.apiKey = {
        id: keyRow.id,
        workspace_id: keyRow.workspace_id,
        name: keyRow.name,
        key_prefix: keyRow.key_prefix,
        allowed_kb_ids: Array.isArray(keyRow.allowed_kb_ids)
          ? keyRow.allowed_kb_ids.map(String)
          : null,
        scopes: Array.isArray(keyRow.scopes) ? keyRow.scopes.map(String) : [],
        rate_limit_rpm: rateLimitRpm,
      };

      // Throttled non-blocking audit timestamp update (default once per 60s per key ID)
      const effectiveThrottle =
        throttleMsOverride !== null ? throttleMsOverride : getLastUsedThrottleMs();
      if (shouldWriteLastUsed(keyRow.id, now, effectiveThrottle)) {
        pool
          .query(`UPDATE public.api_keys SET last_used_at = NOW() WHERE id = $1::uuid`, [keyRow.id])
          .catch(() => {});
      }

      return next();
    } catch (err) {
      return next(err);
    }
  };
}

/**
 * Route-level middleware verifying that the authenticated API key holds the required scope.
 *
 * @param {string} requiredScope
 */
export function requireApiKeyScope(requiredScope) {
  return (req, res, next) => {
    if (!req.apiKey) {
      return res.status(401).json({
        error: 'API key authentication is required.',
        code: 'MISSING_API_KEY',
      });
    }
    if (!req.apiKey.scopes.includes(requiredScope)) {
      return res.status(403).json({
        error: `API key is missing required scope '${requiredScope}'.`,
        code: 'INSUFFICIENT_API_KEY_SCOPE',
      });
    }
    return next();
  };
}

/**
 * Route-level middleware verifying that `:kbId` is a valid UUID permitted by `allowed_kb_ids`.
 *
 * Note: When `allowed_kb_ids` is null, the key may access any KB owned by its workspace
 * (ownership is verified in Postgres queries by route handlers). When `allowed_kb_ids` is an
 * array, only listed KB UUIDs are permitted; all others return 403 Forbidden.
 *
 * @param {string} [paramName='kbId']
 */
export function requireApiKeyKbAccess(paramName = 'kbId') {
  return (req, res, next) => {
    if (!req.apiKey) {
      return res.status(401).json({
        error: 'API key authentication is required.',
        code: 'MISSING_API_KEY',
      });
    }

    const kbId = String(req.params?.[paramName] || '').trim();
    if (!isValidUuid(kbId)) {
      return res.status(400).json({
        error: `${paramName} must be a valid UUID.`,
        code: 'INVALID_KB_ID',
      });
    }

    const allowed = req.apiKey.allowed_kb_ids;
    if (Array.isArray(allowed) && !allowed.includes(kbId)) {
      return res.status(403).json({
        error: 'This API key is not authorized to access the requested Knowledge Base.',
        code: 'KB_ACCESS_DENIED',
      });
    }

    return next();
  };
}

export const authenticateApiKey = createApiKeyAuthMiddleware();
