import { dbPool } from '../services/db.js';

export const WORKSPACE_ROLES = Object.freeze(['owner', 'admin', 'editor', 'viewer']);

export const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

      const { rows } = await dbPool.query(
        `SELECT role
           FROM public.workspace_members
          WHERE workspace_id = $1::uuid
            AND user_id = $2::uuid
          LIMIT 1`,
        [workspaceId, userId]
      );

      if (rows.length === 0) {
        return res.status(403).json({
          error: 'You do not have access to this workspace.',
          code: 'WORKSPACE_ACCESS_DENIED',
        });
      }

      const memberRole = rows[0].role;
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
