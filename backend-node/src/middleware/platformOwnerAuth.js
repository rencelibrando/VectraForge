/**
 * Platform Owner RBAC middleware for host-wide runtime controls and multi-cloud backups.
 *
 * Security model:
 * - Reads explicit allow-lists from PLATFORM_OWNER_USER_IDS and PLATFORM_OWNER_EMAILS.
 * - Fails closed in production when neither allow-list is configured.
 * - In local development (NODE_ENV !== 'production') with no allow-list configured,
 *   grants Platform Owner access only when the deployment is a single-owner local
 *   instance (at most one user profile exists in public.profiles).
 */

import { dbPool } from '../services/db.js';

function parseCsvSet(raw, { lowercase = false } = {}) {
  if (!raw || typeof raw !== 'string') return new Set();
  const values = raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => (lowercase ? entry.toLowerCase() : entry));
  return new Set(values);
}

/**
 * Evaluate whether an authenticated Supabase user has Platform Owner privileges.
 *
 * @param {{ id?: string, email?: string } | null | undefined} user
 * @returns {Promise<{ isPlatformOwner: boolean, reason: string }>}
 */
export async function evaluatePlatformOwner(user) {
  if (!user || !user.id) {
    return { isPlatformOwner: false, reason: 'unauthenticated' };
  }

  const allowedIds = parseCsvSet(process.env.PLATFORM_OWNER_USER_IDS || '');
  const allowedEmails = parseCsvSet(process.env.PLATFORM_OWNER_EMAILS || '', {
    lowercase: true,
  });

  if (allowedIds.size > 0 || allowedEmails.size > 0) {
    const userId = String(user.id).trim();
    const userEmail = typeof user.email === 'string' ? user.email.trim().toLowerCase() : '';
    if (allowedIds.has(userId) || (userEmail && allowedEmails.has(userEmail))) {
      return { isPlatformOwner: true, reason: 'configured_allowlist' };
    }
    return { isPlatformOwner: false, reason: 'not_in_allowlist' };
  }

  if (process.env.NODE_ENV === 'production') {
    return { isPlatformOwner: false, reason: 'platform_owner_unconfigured' };
  }

  // Local single-owner fallback: permit only when there is a single user in this local DB.
  try {
    const { rows } = await dbPool.query(
      `SELECT COUNT(*)::int AS total_profiles,
              BOOL_OR(id = $1::uuid) AS caller_exists
         FROM public.profiles`,
      [user.id]
    );
    const totalProfiles = Number(rows[0]?.total_profiles || 0);
    const callerExists = Boolean(rows[0]?.caller_exists);
    if (totalProfiles === 1 && callerExists) {
      return { isPlatformOwner: true, reason: 'local_single_owner' };
    }
  } catch (err) {
    console.warn('[PlatformOwnerAuth] Failed local single-owner lookup:', err?.message || err);
  }

  return { isPlatformOwner: false, reason: 'multi_user_requires_allowlist' };
}

/**
 * Express middleware requiring Platform Owner authorization (must run after requireAuth).
 */
export async function requirePlatformOwner(req, res, next) {
  try {
    const evaluation = await evaluatePlatformOwner(req.user);
    if (!evaluation.isPlatformOwner) {
      console.warn(
        `[PlatformOwnerAuth] Denied [reqId=${req.requestId || 'unknown'}] user=${req.user?.id || 'anon'} reason=${evaluation.reason}`
      );
      return res.status(403).json({
        error: 'Platform Owner privileges are required to access this control plane resource.',
        code: 'PLATFORM_OWNER_REQUIRED',
      });
    }
    req.platformOwnerReason = evaluation.reason;
    return next();
  } catch (err) {
    return next(err);
  }
}

/**
 * Write an entry to public.platform_audit_logs for high-risk platform owner actions.
 *
 * @param {{ userId?: string | null, email?: string | null, action: string, resourceType: string, resourceId?: string | null, details?: Record<string, unknown> }} entry
 */
export async function recordPlatformAuditLog({
  userId = null,
  email = null,
  action,
  resourceType,
  resourceId = null,
  details = {},
}) {
  try {
    await dbPool.query(
      `INSERT INTO public.platform_audit_logs (
         actor_user_id, actor_email, action, resource_type, resource_id, details
       )
       VALUES ($1::uuid, $2, $3, $4, $5, $6::jsonb)`,
      [
        userId || null,
        email || null,
        String(action),
        String(resourceType),
        resourceId ? String(resourceId) : null,
        JSON.stringify(details || {}),
      ]
    );
  } catch (err) {
    console.warn('[PlatformAudit] Failed to record audit log:', err?.message || err);
  }
}
