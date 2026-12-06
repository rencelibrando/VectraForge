/**
 * Workspace-wide Pipelines & Jobs and Semantic Cache routes (/api/jobs).
 */

import express from 'express';
import { requireAuth } from '../middleware/auth.js';
import { requireWorkspaceRole } from '../middleware/workspaceAuth.js';
import { extractAuditActor } from '../services/auditLogger.js';
import {
  cancelWorkspaceJob,
  flushWorkspaceSemanticCache,
  getWorkspaceCacheSummary,
  getWorkspaceJobsSummary,
  listWorkspaceJobs,
  retryWorkspaceJob,
} from '../services/jobsService.js';
import { createInternalRateLimiter } from '../services/rateLimitStore.js';

const router = express.Router();

const jobsReadLimiter = createInternalRateLimiter({
  routeKey: 'jobs-read',
  limitRpm: 120,
});

const jobsMutateLimiter = createInternalRateLimiter({
  routeKey: 'jobs-mutate',
  limitRpm: 30,
});

router.get(
  '/summary',
  requireAuth,
  requireWorkspaceRole(null),
  jobsReadLimiter,
  async (req, res, next) => {
    try {
      const summary = await getWorkspaceJobsSummary({
        workspaceId: req.workspaceId,
        requestId: req.requestId,
      });
      return res.json(summary);
    } catch (err) {
      return next(err);
    }
  }
);

router.get(
  '/cache-summary',
  requireAuth,
  requireWorkspaceRole(null),
  jobsReadLimiter,
  async (req, res, next) => {
    try {
      const summary = await getWorkspaceCacheSummary(req.workspaceId);
      return res.json(summary);
    } catch (err) {
      return next(err);
    }
  }
);

router.post(
  '/cache/flush',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin', 'editor']),
  jobsMutateLimiter,
  async (req, res, next) => {
    try {
      const result = await flushWorkspaceSemanticCache({
        workspaceId: req.workspaceId,
        kbId: req.body?.kb_id || null,
        actor: extractAuditActor(req),
      });
      return res.json(result);
    } catch (err) {
      return next(err);
    }
  }
);

router.get(
  '/',
  requireAuth,
  requireWorkspaceRole(null),
  jobsReadLimiter,
  async (req, res, next) => {
    try {
      const result = await listWorkspaceJobs({
        workspaceId: req.workspaceId,
        status: req.query.status,
        jobType: req.query.job_type,
        kbId: req.query.kb_id,
        search: req.query.search,
        limit: req.query.limit,
        offset: req.query.offset,
      });
      return res.json(result);
    } catch (err) {
      return next(err);
    }
  }
);

router.post(
  '/:jobId/cancel',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin', 'editor']),
  jobsMutateLimiter,
  async (req, res, next) => {
    try {
      const result = await cancelWorkspaceJob({
        workspaceId: req.workspaceId,
        jobId: req.params.jobId,
        requestId: req.requestId,
        actor: extractAuditActor(req),
      });
      return res.json(result);
    } catch (err) {
      return next(err);
    }
  }
);

router.post(
  '/:jobId/retry',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin', 'editor']),
  jobsMutateLimiter,
  async (req, res, next) => {
    try {
      const result = await retryWorkspaceJob({
        workspaceId: req.workspaceId,
        jobId: req.params.jobId,
        requestId: req.requestId,
        actor: extractAuditActor(req),
      });
      return res.json(result);
    } catch (err) {
      return next(err);
    }
  }
);

export default router;
