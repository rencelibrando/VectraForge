/**
 * Knowledge Base configuration version history, diff, and rollback routes (/api/kbs/:kbId/versions).
 */

import express from 'express';
import { requireAuth } from '../middleware/auth.js';
import { requireWorkspaceRole } from '../middleware/workspaceAuth.js';
import { extractAuditActor } from '../services/auditLogger.js';
import { rollbackKbToVersion } from '../services/blueprintsService.js';
import { diffKbConfigVersions, listKbConfigVersions } from '../services/kbVersionService.js';
import { createInternalRateLimiter } from '../services/rateLimitStore.js';

const router = express.Router({ mergeParams: true });

const readLimiter = createInternalRateLimiter({ routeKey: 'kb-versions-read', limitRpm: 90 });
const writeLimiter = createInternalRateLimiter({ routeKey: 'kb-versions-write', limitRpm: 20 });

router.get('/', requireAuth, requireWorkspaceRole(null), readLimiter, async (req, res, next) => {
  try {
    const data = await listKbConfigVersions({
      workspaceId: req.workspaceId,
      kbId: req.params.kbId,
      limit: req.query.limit,
    });
    return res.json(data);
  } catch (err) {
    return next(err);
  }
});

router.get('/diff', requireAuth, requireWorkspaceRole(null), readLimiter, async (req, res, next) => {
  try {
    const data = await diffKbConfigVersions({
      workspaceId: req.workspaceId,
      kbId: req.params.kbId,
      fromVersionId: req.query.from,
      toVersionId: req.query.to,
    });
    return res.json(data);
  } catch (err) {
    return next(err);
  }
});

router.post(
  '/:versionId/rollback',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin', 'editor']),
  writeLimiter,
  async (req, res, next) => {
    try {
      const result = await rollbackKbToVersion({
        workspaceId: req.workspaceId,
        kbId: req.params.kbId,
        versionId: req.params.versionId,
        userId: req.user.id,
        actor: extractAuditActor(req),
      });
      return res.json(result);
    } catch (err) {
      return next(err);
    }
  }
);

export default router;
