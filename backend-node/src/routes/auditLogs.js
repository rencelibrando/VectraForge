/**
 * Workspace Audit Logs router (/api/workspaces/:workspaceId/audit-logs).
 *
 * Restricted strictly to workspace owners and admins (`requireWorkspaceRole(['owner', 'admin'])`).
 */

import express from 'express';
import { requireAuth } from '../middleware/auth.js';
import { isValidUuid, requireWorkspaceRole } from '../middleware/workspaceAuth.js';
import { formatAuditLogsCsv } from '../services/auditLogger.js';
import { dbPool } from '../services/db.js';
import { createInternalRateLimiter } from '../services/rateLimitStore.js';

const router = express.Router({ mergeParams: true });

const auditRateLimiter = createInternalRateLimiter({
  routeKey: 'audit-logs',
  limitRpm: 60,
});

function parseOptionalIsoDate(raw, fieldName) {
  if (!raw || String(raw).trim() === '') return null;
  const ms = Date.parse(String(raw).trim());
  if (Number.isNaN(ms)) {
    const err = new Error(`Invalid ${fieldName} timestamp.`);
    err.status = 400;
    err.code = 'INVALID_DATE_FILTER';
    throw err;
  }
  return new Date(ms).toISOString();
}

function buildAuditFilterQuery(workspaceId, query) {
  const conditions = ['workspace_id = $1::uuid'];
  const params = [workspaceId];

  const action = typeof query.action === 'string' ? query.action.trim() : '';
  if (action) {
    params.push(action);
    conditions.push(`action = $${params.length}`);
  }

  const resourceType = typeof query.resource_type === 'string' ? query.resource_type.trim() : '';
  if (resourceType) {
    params.push(resourceType);
    conditions.push(`resource_type = $${params.length}`);
  }

  const actor = typeof query.actor === 'string' ? query.actor.trim() : '';
  if (actor) {
    if (isValidUuid(actor)) {
      params.push(actor);
      conditions.push(`actor_user_id = $${params.length}::uuid`);
    } else {
      params.push(`%${actor}%`);
      conditions.push(`COALESCE(actor_email, '') ILIKE $${params.length}`);
    }
  }

  const fromIso = parseOptionalIsoDate(query.from, 'from');
  if (fromIso) {
    params.push(fromIso);
    conditions.push(`created_at >= $${params.length}::timestamptz`);
  }

  const toIso = parseOptionalIsoDate(query.to, 'to');
  if (toIso) {
    params.push(toIso);
    conditions.push(`created_at <= $${params.length}::timestamptz`);
  }

  return { whereSql: conditions.join(' AND '), params };
}

// GET /api/workspaces/:workspaceId/audit-logs
router.get(
  '/',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin'], { paramName: 'workspaceId', allowHeader: false }),
  auditRateLimiter,
  async (req, res, next) => {
    try {
      const parsedLimit = Number.parseInt(String(req.query.limit || '50'), 10);
      const limit = Number.isInteger(parsedLimit)
        ? Math.max(1, Math.min(200, parsedLimit))
        : 50;
      const parsedOffset = Number.parseInt(String(req.query.offset || '0'), 10);
      const offset = Number.isInteger(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0;

      const { whereSql, params } = buildAuditFilterQuery(req.workspaceId, req.query);
      const [countRes, listRes] = await Promise.all([
        dbPool.query(
          `SELECT COUNT(*)::int AS total FROM public.workspace_audit_logs WHERE ${whereSql}`,
          params
        ),
        dbPool.query(
          `SELECT
             id,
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
             request_id,
             created_at
           FROM public.workspace_audit_logs
           WHERE ${whereSql}
           ORDER BY created_at DESC
           LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
          [...params, limit, offset]
        ),
      ]);

      return res.json({
        workspace_id: req.workspaceId,
        total: Number(countRes.rows[0]?.total || 0),
        limit,
        offset,
        entries: listRes.rows,
      });
    } catch (err) {
      return next(err);
    }
  }
);

// GET /api/workspaces/:workspaceId/audit-logs/export?format=csv|json
router.get(
  '/export',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin'], { paramName: 'workspaceId', allowHeader: false }),
  auditRateLimiter,
  async (req, res, next) => {
    try {
      const format = String(req.query.format || 'csv').trim().toLowerCase();
      if (format !== 'csv' && format !== 'json') {
        return res.status(400).json({
          error: "Invalid export format. Expected 'csv' or 'json'.",
          code: 'INVALID_EXPORT_FORMAT',
        });
      }

      const { whereSql, params } = buildAuditFilterQuery(req.workspaceId, req.query);
      const { rows } = await dbPool.query(
        `SELECT
           id,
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
           request_id,
           created_at
         FROM public.workspace_audit_logs
         WHERE ${whereSql}
         ORDER BY created_at DESC
         LIMIT 50000`,
        params
      );

      if (format === 'json') {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="workspace-audit-logs-${req.workspaceId}.json"`
        );
        return res.status(200).send(JSON.stringify({ workspace_id: req.workspaceId, entries: rows }, null, 2));
      }

      const csvBody = formatAuditLogsCsv(rows);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="workspace-audit-logs-${req.workspaceId}.csv"`
      );
      return res.status(200).send(csvBody);
    } catch (err) {
      return next(err);
    }
  }
);

export default router;
