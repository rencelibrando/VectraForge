/**
 * Workspace-wide Query Traces routes (/api/traces).
 */

import express from 'express';
import { requireAuth } from '../middleware/auth.js';
import { requireWorkspaceRole } from '../middleware/workspaceAuth.js';
import { createInternalRateLimiter } from '../services/rateLimitStore.js';
import { getWorkspaceTraceDetail, listWorkspaceTraces } from '../services/tracesService.js';

const router = express.Router();

const tracesReadLimiter = createInternalRateLimiter({
  routeKey: 'traces-read',
  limitRpm: 90,
});

router.get(
  '/',
  requireAuth,
  requireWorkspaceRole(null),
  tracesReadLimiter,
  async (req, res, next) => {
    try {
      const result = await listWorkspaceTraces({
        workspaceId: req.workspaceId,
        filters: req.query,
        limit: req.query.limit,
        offset: req.query.offset,
      });
      return res.json(result);
    } catch (err) {
      return next(err);
    }
  }
);

router.get(
  '/:traceId',
  requireAuth,
  requireWorkspaceRole(null),
  tracesReadLimiter,
  async (req, res, next) => {
    try {
      const result = await getWorkspaceTraceDetail({
        workspaceId: req.workspaceId,
        traceId: req.params.traceId,
        currentUserId: req.user.id,
      });
      return res.json(result);
    } catch (err) {
      return next(err);
    }
  }
);

export default router;
