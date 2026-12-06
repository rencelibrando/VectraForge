/**
 * Workspace-wide Evaluations Hub routes (/api/evaluations).
 */

import express from 'express';
import { requireAuth } from '../middleware/auth.js';
import { requireWorkspaceRole } from '../middleware/workspaceAuth.js';
import { getWorkspaceEvaluationsOverview } from '../services/evaluationsHubService.js';
import { createInternalRateLimiter } from '../services/rateLimitStore.js';

const router = express.Router();

const evalHubReadLimiter = createInternalRateLimiter({
  routeKey: 'evaluations-hub-read',
  limitRpm: 60,
});

router.get(
  '/overview',
  requireAuth,
  requireWorkspaceRole(null),
  evalHubReadLimiter,
  async (req, res, next) => {
    try {
      const overview = await getWorkspaceEvaluationsOverview({
        workspaceId: req.workspaceId,
        kbId: req.query.kb_id,
        status: req.query.status,
        mode: req.query.mode,
        limit: req.query.limit,
        offset: req.query.offset,
      });
      return res.json(overview);
    } catch (err) {
      return next(err);
    }
  }
);

export default router;
