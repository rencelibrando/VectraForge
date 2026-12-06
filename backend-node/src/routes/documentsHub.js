/**
 * Cross-KB Content & Freshness Hub and Taxonomy routes mounted under /api/documents.
 */

import express from 'express';
import { requireAuth } from '../middleware/auth.js';
import { requireWorkspaceRole } from '../middleware/workspaceAuth.js';
import { extractAuditActor } from '../services/auditLogger.js';
import {
  deleteWorkspaceTaxonomyEntry,
  getWorkspaceDocumentsOverview,
  listWorkspaceTaxonomy,
  runWorkspaceBulkDocumentAction,
  upsertWorkspaceTaxonomyEntry,
} from '../services/freshnessService.js';
import { createInternalRateLimiter } from '../services/rateLimitStore.js';

const router = express.Router();

const freshnessReadLimiter = createInternalRateLimiter({
  routeKey: 'documents-freshness-read',
  limitRpm: 90,
});

const freshnessMutateLimiter = createInternalRateLimiter({
  routeKey: 'documents-freshness-mutate',
  limitRpm: 30,
});

router.get(
  '/workspace-overview',
  requireAuth,
  requireWorkspaceRole(null),
  freshnessReadLimiter,
  async (req, res, next) => {
    try {
      const data = await getWorkspaceDocumentsOverview({
        workspaceId: req.workspaceId,
        triage: req.query.triage,
        kbId: req.query.kb_id,
        tagKey: req.query.tag_key,
        aclGroup: req.query.acl_group,
        search: req.query.search,
        expiringDays: req.query.expiring_days,
        limit: req.query.limit,
        offset: req.query.offset,
      });
      return res.json(data);
    } catch (err) {
      return next(err);
    }
  }
);

router.post(
  '/workspace-bulk',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin', 'editor']),
  freshnessMutateLimiter,
  async (req, res, next) => {
    try {
      const result = await runWorkspaceBulkDocumentAction({
        workspaceId: req.workspaceId,
        action: req.body?.action,
        items: req.body?.items,
        tags: req.body?.tags,
        actor: extractAuditActor(req),
      });
      return res.json(result);
    } catch (err) {
      return next(err);
    }
  }
);

router.get(
  '/taxonomy',
  requireAuth,
  requireWorkspaceRole(null),
  freshnessReadLimiter,
  async (req, res, next) => {
    try {
      const entries = await listWorkspaceTaxonomy(req.workspaceId);
      return res.json({ entries });
    } catch (err) {
      return next(err);
    }
  }
);

router.post(
  '/taxonomy',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin', 'editor']),
  freshnessMutateLimiter,
  async (req, res, next) => {
    try {
      const entry = await upsertWorkspaceTaxonomyEntry({
        workspaceId: req.workspaceId,
        userId: req.user.id,
        entryType: req.body?.entry_type,
        key: req.body?.key,
        label: req.body?.label,
        description: req.body?.description,
        allowedValues: req.body?.allowed_values,
        actor: extractAuditActor(req),
      });
      return res.status(201).json({ entry });
    } catch (err) {
      return next(err);
    }
  }
);

router.delete(
  '/taxonomy/:entryId',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin', 'editor']),
  freshnessMutateLimiter,
  async (req, res, next) => {
    try {
      const result = await deleteWorkspaceTaxonomyEntry({
        workspaceId: req.workspaceId,
        entryId: req.params.entryId,
        actor: extractAuditActor(req),
      });
      return res.json(result);
    } catch (err) {
      return next(err);
    }
  }
);

export default router;
