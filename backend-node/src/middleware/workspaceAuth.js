import { dbPool } from '../services/db.js';

export const WORKSPACE_ROLES = Object.freeze(['owner', 'admin', 'editor', 'viewer']);

export const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MAX_ROLE_CACHE_ENTRIES = 2000;
const roleCache = new Map();

function getAuthCacheTtlMs() {
  const raw = process.env.AUTH_CACHE_TTL_MS;
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return 15000;
  }
  const parsed = Number.parseInt(String(raw), 10);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : 15000;
}

function getCachedWorkspaceRole(workspaceId, userId) {
  const ttl = getAuthCacheTtlMs();
  if (ttl <= 0) return undefined;
  const key = `${workspaceId}:${userId}`;
  const entry = roleCache.get(key);
  if (!entry) return undefined;
  if (Date.now() > entry.expiresAt) {
    roleCache.delete(key);
    return undefined;
  }
  roleCache.delete(key);
  roleCache.set(key, entry);
  return entry.role;
}

function setCachedWorkspaceRole(workspaceId, userId, role) {
  const ttl = getAuthCacheTtlMs();
  if (ttl <= 0) return;
  const now = Date.now();
  const key = `${workspaceId}:${userId}`;
  if (roleCache.has(key)) {
    roleCache.delete(key);
  } else if (roleCache.size >= MAX_ROLE_CACHE_ENTRIES) {
    for (const [k, v] of roleCache.entries()) {
      if (now > v.expiresAt) roleCache.delete(k);
    }
    while (roleCache.size >= MAX_ROLE_CACHE_ENTRIES) {
      const oldestKey = roleCache.keys().next().value;
      if (oldestKey === undefined) break;
      roleCache.delete(oldestKey);
    }
  }
  roleCache.set(key, { role, expiresAt: now + ttl });
}

/**
 * Synchronously invalidate cached workspace membership roles after role changes,
 * member removals, or workspace deletion.
 *
 * @param {string | null} [workspaceId]
 * @param {string | null} [userId]
 */
export function invalidateWorkspaceRoleCache(workspaceId = null, userId = null) {
  if (!workspaceId && !userId) {
    roleCache.clear();
    return;
  }
  if (workspaceId && userId) {
    roleCache.delete(`${workspaceId}:${userId}`);
    return;
  }
  if (workspaceId) {
    const prefix = `${workspaceId}:`;
    for (const key of roleCache.keys()) {
      if (key.startsWith(prefix)) {
        roleCache.delete(key);
      }
    }
    return;
  }
  const suffix = `:${userId}`;
  for (const key of roleCache.keys()) {
    if (key.endsWith(suffix)) {
      roleCache.delete(key);
    }
  }
}

export function isValidUuid(value) {
  return typeof value === 'string' && UUID_REGEX.test(value.trim());
}

/**
 * Resolves the target workspace ID from route params or the `x-workspace-id` header.
 *
 * @param {import('express').Request} req
 * @param {{ paramName?: string, allowHeader?: boolean }} [options]
 * @returns {string | null}
 */
export function extractWorkspaceId(req, options = {}) {
  const { paramName, allowHeader = true } = options;

  if (paramName && req.params?.[paramName]) {
    return String(req.params[paramName]).trim();
  }
  if (req.params?.workspaceId) {
    return String(req.params.workspaceId).trim();
  }
  if (allowHeader && req.headers?.['x-workspace-id']) {
    const raw = req.headers['x-workspace-id'];
    return String(Array.isArray(raw) ? raw[0] : raw).trim();
  }
  return null;
}

/**
 * Resolve a user's verified role within a workspace using the bounded role cache.
 * Returns null when the user is not a member or identifiers are invalid.
 *
 * @param {string} workspaceId
 * @param {string} userId
 * @returns {Promise<string | null>}
 */
export async function resolveWorkspaceMembershipRole(workspaceId, userId) {
  if (!isValidUuid(workspaceId) || !isValidUuid(userId)) {
    return null;
  }
  const cleanWorkspaceId = workspaceId.trim();
  const cleanUserId = userId.trim();
  const cached = getCachedWorkspaceRole(cleanWorkspaceId, cleanUserId);
  if (cached !== undefined) {
    return cached;
  }

  const { rows } = await dbPool.query(
    `SELECT role
       FROM public.workspace_members
      WHERE workspace_id = $1::uuid
        AND user_id = $2::uuid
      LIMIT 1`,
    [cleanWorkspaceId, cleanUserId]
  );

  if (rows.length === 0) {
    return null;
  }

  const role = rows[0].role;
  setCachedWorkspaceRole(cleanWorkspaceId, cleanUserId, role);
  return role;
}

/**
 * Express middleware verifying that `req.user` is a member of the resolved workspace
 * and (optionally) holds one of the specified RBAC roles.
 *
 * Must be placed after `requireAuth`. Attaches `req.workspaceId` and `req.workspaceRole`.
 *
 * @param {string[] | null} [allowedRoles=null]
 * @param {{ paramName?: string, allowHeader?: boolean }} [options={}]
 */
export function requireWorkspaceRole(allowedRoles = null, options = {}) {
  const normalizedRoles =
    Array.isArray(allowedRoles) && allowedRoles.length > 0
      ? allowedRoles.map((r) => String(r).toLowerCase())
      : null;

  return async (req, res, next) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({
          error: 'Authentication is required before workspace authorization.',
          code: 'UNAUTHORIZED',
        });
      }

      const workspaceId = extractWorkspaceId(req, options);
      if (!workspaceId) {
        return res.status(400).json({
          error: 'A workspace identifier is required (x-workspace-id header or route parameter).',
          code: 'MISSING_WORKSPACE_ID',
        });
      }

      if (!isValidUuid(workspaceId)) {
        return res.status(400).json({
          error: 'Workspace identifier must be a valid UUID.',
          code: 'INVALID_WORKSPACE_ID',
        });
      }

      const memberRole = await resolveWorkspaceMembershipRole(workspaceId, userId);
      if (!memberRole) {
        return res.status(403).json({
          error: 'You do not have access to this workspace.',
          code: 'WORKSPACE_ACCESS_DENIED',
        });
      }
      if (normalizedRoles && !normalizedRoles.includes(memberRole)) {
        return res.status(403).json({
          error: `This action requires one of the following workspace roles: ${normalizedRoles.join(', ')}.`,
          code: 'INSUFFICIENT_WORKSPACE_ROLE',
        });
      }

      req.workspaceId = workspaceId;
      req.workspaceRole = memberRole;
      return next();
    } catch (err) {
      return next(err);
    }
  };
}
