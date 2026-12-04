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
import { rateLimitStore } from '../services/rateLimitStore.js';
import { isValidUuid } from './workspaceAuth.js';

export const API_KEY_PREFIX = 'rag_sk_live_';
export const VALID_API_KEY_SCOPES = Object.freeze([
  'retrieve',
  'chat',
  'documents:read',
  'documents:write',
]);
const VALID_SCOPE_SET = new Set(VALID_API_KEY_SCOPES);
const MIN_RAW_KEY_LENGTH = API_KEY_PREFIX.length + 16;
const MAX_RAW_KEY_LENGTH = 160;
const RAW_KEY_PATTERN = /^rag_sk_live_[A-Za-z0-9_-]+$/;
const DEFAULT_WINDOW_MS = 60_000;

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
  const nowFn = typeof options.nowFn === 'function' ? options.nowFn : () => Date.now();
  const windowMs =
    Number.isFinite(Number(options.windowMs)) && Number(options.windowMs) > 0
      ? Number(options.windowMs)
      : DEFAULT_WINDOW_MS;

  return async function authenticateApiKey(req, res, next) {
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

      const computedHash = hashApiKey(rawToken);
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

      const keyRow = rows[0];
      if (keyRow.revoked_at) {
        return res.status(401).json({
          error: 'API key has been revoked.',
          code: 'API_KEY_REVOKED',
        });
      }

      if (keyRow.expires_at && new Date(keyRow.expires_at).getTime() <= nowFn()) {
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

      // Non-blocking audit timestamp update
      pool
        .query(`UPDATE public.api_keys SET last_used_at = NOW() WHERE id = $1::uuid`, [keyRow.id])
        .catch(() => {});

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
