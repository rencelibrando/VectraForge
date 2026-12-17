/**
 * Platform Owner Capability Probe (/api/admin/me).
 *
 * Host-wide runtime settings, embedding compute policy, and full-DB backups live
 * in vectraforge-control-plane; /api/admin/me strictly checks configured Platform Owner
 * allowlists for host-level HF model cache actions in Models & APIs.
 */

import express from 'express';
import { requireAuth } from '../middleware/auth.js';
import {
  evaluatePlatformOwner,
  resolveOptionalWorkspaceId,
} from '../middleware/platformOwnerAuth.js';

const router = express.Router();

// GET /api/admin/me: Strict Platform Owner capability check.
router.get('/me', requireAuth, async (req, res, next) => {
  try {
    resolveOptionalWorkspaceId(req);
    const evaluation = await evaluatePlatformOwner(req.user);
    return res.json({
      is_platform_owner: evaluation.isPlatformOwner,
      reason: evaluation.reason,
    });
  } catch (err) {
    return next(err);
  }
});

export default router;
