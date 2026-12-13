import pg from 'pg';
import { dbPool } from '../services/db.js';
import { isValidUuid } from './workspaceAuth.js';

const CACHE_TTL_MS = 10_000;
let cachedRestrictions = null;
let cacheExpiresAt = 0;
let notifyClient = null;
let reconnectTimer = null;
let listenerStopped = false;

/**
 * Listen for PostgreSQL NOTIFY usage_restriction_changed events so restrictions
 * created or lifted in the separate Control Plane backend take effect immediately.
 */
export async function startUsageRestrictionListener() {
  if (notifyClient || listenerStopped) return;
  const connStr = process.env.POSTGRES_DB_URL || process.env.DATABASE_URL;
  if (!connStr) return;

  const client = new pg.Client({ connectionString: connStr });
  notifyClient = client;
  client.on('notification', (msg) => {
    if (msg.channel === 'usage_restriction_changed') {
      invalidateUsageRestrictionCache();
    }
  });
  client.on('error', () => {
    // Reconnect on error below
  });
  client.on('end', () => {
    if (notifyClient === client) {
      notifyClient = null;
    }
    if (!listenerStopped && !reconnectTimer) {
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        void startUsageRestrictionListener();
      }, 5000);
      if (typeof reconnectTimer.unref === 'function') reconnectTimer.unref();
    }
  });

  try {
    await client.connect();
    await client.query('LISTEN usage_restriction_changed');
  } catch {
    try {
      await client.end();
    } catch {
      // Ignore cleanup errors
    }
    if (notifyClient === client) notifyClient = null;
  }
}

export async function stopUsageRestrictionListener() {
  listenerStopped = true;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (notifyClient) {
    const client = notifyClient;
    notifyClient = null;
    try {
      await client.end();
    } catch {
      // Ignore shutdown errors
    }
  }
}

/**
 * Invalidate the short-lived active usage restriction cache immediately after
 * a restriction is created or lifted from the Control Plane.
 */
export function invalidateUsageRestrictionCache() {
  cachedRestrictions = null;
  cacheExpiresAt = 0;
}

/**
 * Load all currently active time-boxed usage restrictions from PostgreSQL.
 *
 * @param {import('pg').Pool} [pool]
 */
export async function loadActiveRestrictions(pool = dbPool) {
  const now = Date.now();
  if (pool === dbPool && cachedRestrictions !== null && now < cacheExpiresAt) {
    return cachedRestrictions;
  }
  try {
    const { rows } = await pool.query(
      `SELECT id, target_type, target_id, custom_message, restricted_until
         FROM public.platform_usage_restrictions
        WHERE lifted_at IS NULL
          AND restricted_until > NOW()
        ORDER BY restricted_until DESC`
    );
    if (pool === dbPool) {
      cachedRestrictions = rows;
      cacheExpiresAt = now + CACHE_TTL_MS;
    }
    return rows;
  } catch (err) {
    console.warn('[UsageRestriction] Failed to load active restrictions:', err?.message || err);
    return [];
  }
}

/**
 * Find the highest-priority active restriction matching the given workspace, user, or API key.
 *
 * @param {{ workspaceId?: string | null, userId?: string | null, apiKeyId?: string | null, pool?: import('pg').Pool }} target
 */
export async function findMatchingActiveRestriction({
  workspaceId = null,
  userId = null,
  apiKeyId = null,
  pool = dbPool,
}) {
  const ws = workspaceId && isValidUuid(String(workspaceId)) ? String(workspaceId) : null;
  const uid = userId && isValidUuid(String(userId)) ? String(userId) : null;
  const keyId = apiKeyId && isValidUuid(String(apiKeyId)) ? String(apiKeyId) : null;
  if (!ws && !uid && !keyId) return null;

  const active = await loadActiveRestrictions(pool);
  for (const row of active) {
    const tId = String(row.target_id);
    if (
      (row.target_type === 'api_key' && keyId && tId === keyId) ||
      (row.target_type === 'user' && uid && tId === uid) ||
      (row.target_type === 'workspace' && ws && tId === ws)
    ) {
      return row;
    }
  }
  return null;
}

/**
 * List all active restrictions affecting the current user or active workspace (for UI countdown banner).
 */
export async function listActiveRestrictionsForCaller({ workspaceId = null, userId = null }) {
  const ws = workspaceId && isValidUuid(String(workspaceId)) ? String(workspaceId) : null;
  const uid = userId && isValidUuid(String(userId)) ? String(userId) : null;
  if (!ws && !uid) return [];
  const active = await loadActiveRestrictions(dbPool);
  return active.filter((row) => {
    const tId = String(row.target_id);
    return (
      (row.target_type === 'user' && uid && tId === uid) ||
      (row.target_type === 'workspace' && ws && tId === ws)
    );
  });
}

/**
 * Express middleware enforcing active time-boxed platform usage restrictions on
 * /v1, /api/retrieve, /api/chat, and /api/kbs routes.
 */
export async function enforceUsageRestriction(req, res, next) {
  try {
    const rawHeaderWs = req.headers['x-workspace-id'];
    const headerWs = Array.isArray(rawHeaderWs) ? rawHeaderWs[0] : rawHeaderWs;
    const workspaceId = req.workspaceId || req.apiKey?.workspace_id || headerWs || null;
    const userId = req.user?.id || null;
    const apiKeyId = req.apiKey?.id || null;

    const match = await findMatchingActiveRestriction({ workspaceId, userId, apiKeyId });
    if (!match) {
      return next();
    }

    const untilMs = new Date(match.restricted_until).getTime();
    const retryAfterSec = Math.max(1, Math.ceil((untilMs - Date.now()) / 1000));
    res.setHeader('Retry-After', String(retryAfterSec));

    return res.status(429).json({
      error: match.custom_message,
      code: 'USAGE_RESTRICTED',
      target_type: match.target_type,
      restricted_until: new Date(match.restricted_until).toISOString(),
      retry_after_seconds: retryAfterSec,
    });
  } catch (err) {
    return next(err);
  }
}
