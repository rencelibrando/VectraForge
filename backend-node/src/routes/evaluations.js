/**
 * Eval Studio routes mounted under /api/kbs/:kbId.
 */

import express from 'express';
import { requireAuth } from '../middleware/auth.js';
import { requireWorkspaceRole } from '../middleware/workspaceAuth.js';
import { extractAuditActor, recordWorkspaceAuditEvent } from '../services/auditLogger.js';
import {
  cancelEvalRun,
  compareEvalRuns,
  createEvalDataset,
  deleteEvalCase,
  deleteEvalDataset,
  formatEvalCasesCsv,
  formatEvalCasesJsonl,
  getEvalDatasetWithCases,
  getEvalRunDetail,
  insertEvalCases,
  launchEvalRun,
  listAllEvalCasesForExport,
  listEvalDatasets,
  listEvalRuns,
  updateEvalCase,
  updateEvalDataset,
} from '../services/evaluationService.js';
import { createInternalRateLimiter } from '../services/rateLimitStore.js';

const router = express.Router({ mergeParams: true });

const evalLaunchRateLimiter = createInternalRateLimiter({
  routeKey: 'eval-launch',
  limitRpm: Number.parseInt(process.env.API_RATE_LIMIT_EVAL_RPM || '15', 10) || 15,
});

// Datasets
router.get(
  '/eval-datasets',
  requireAuth,
  requireWorkspaceRole(null),
  async (req, res, next) => {
    try {
      const datasets = await listEvalDatasets(req.workspaceId, req.params.kbId);
      return res.json({ datasets });
    } catch (err) {
      return next(err);
    }
  }
);

router.post(
  '/eval-datasets',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin', 'editor']),
  async (req, res, next) => {
    try {
      const dataset = await createEvalDataset({
        workspaceId: req.workspaceId,
        kbId: req.params.kbId,
        userId: req.user.id,
        name: req.body?.name,
        description: req.body?.description,
      });
      await recordWorkspaceAuditEvent({
        workspaceId: req.workspaceId,
        ...extractAuditActor(req),
        action: 'eval_dataset.created',
        resourceType: 'eval_dataset',
        resourceId: dataset.id,
        summary: `Created evaluation dataset "${dataset.name}"`,
        diffMetadata: { kb_id: req.params.kbId },
      });
      return res.status(201).json({ dataset });
    } catch (err) {
      return next(err);
    }
  }
);

router.get(
  '/eval-datasets/:datasetId',
  requireAuth,
  requireWorkspaceRole(null),
  async (req, res, next) => {
    try {
      const payload = await getEvalDatasetWithCases({
        workspaceId: req.workspaceId,
        kbId: req.params.kbId,
        datasetId: req.params.datasetId,
        limit: req.query.limit,
        offset: req.query.offset,
      });
      return res.json(payload);
    } catch (err) {
      return next(err);
    }
  }
);

router.patch(
  '/eval-datasets/:datasetId',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin', 'editor']),
  async (req, res, next) => {
    try {
      const dataset = await updateEvalDataset({
        workspaceId: req.workspaceId,
        kbId: req.params.kbId,
        datasetId: req.params.datasetId,
        name: req.body?.name,
        description: req.body?.description,
      });
      await recordWorkspaceAuditEvent({
        workspaceId: req.workspaceId,
        ...extractAuditActor(req),
        action: 'eval_dataset.updated',
        resourceType: 'eval_dataset',
        resourceId: dataset.id,
        summary: `Updated evaluation dataset "${dataset.name}"`,
        diffMetadata: { kb_id: req.params.kbId },
      });
      return res.json({ dataset });
    } catch (err) {
      return next(err);
    }
  }
);

router.delete(
  '/eval-datasets/:datasetId',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin', 'editor']),
  async (req, res, next) => {
    try {
      const deleted = await deleteEvalDataset({
        workspaceId: req.workspaceId,
        kbId: req.params.kbId,
        datasetId: req.params.datasetId,
      });
      await recordWorkspaceAuditEvent({
        workspaceId: req.workspaceId,
        ...extractAuditActor(req),
        action: 'eval_dataset.deleted',
        resourceType: 'eval_dataset',
        resourceId: deleted.id,
        summary: `Deleted evaluation dataset "${deleted.name}"`,
        diffMetadata: { kb_id: req.params.kbId },
      });
      return res.json({ deleted: true, id: deleted.id });
    } catch (err) {
      return next(err);
    }
  }
);

// Dataset Cases & Bulk Import/Export
router.post(
  '/eval-datasets/:datasetId/cases',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin', 'editor']),
  async (req, res, next) => {
    try {
      const cases = await insertEvalCases({
        workspaceId: req.workspaceId,
        kbId: req.params.kbId,
        datasetId: req.params.datasetId,
        rawBody: req.body,
      });
      await recordWorkspaceAuditEvent({
        workspaceId: req.workspaceId,
        ...extractAuditActor(req),
        action: 'eval_cases.added',
        resourceType: 'eval_dataset',
        resourceId: req.params.datasetId,
        summary: `Added ${cases.length} case(s) to dataset ${req.params.datasetId}`,
        diffMetadata: { kb_id: req.params.kbId, count: cases.length },
      });
      return res.status(201).json({ inserted_count: cases.length, cases });
    } catch (err) {
      return next(err);
    }
  }
);

router.patch(
  '/eval-datasets/:datasetId/cases/:caseId',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin', 'editor']),
  async (req, res, next) => {
    try {
      const updated = await updateEvalCase({
        workspaceId: req.workspaceId,
        kbId: req.params.kbId,
        datasetId: req.params.datasetId,
        caseId: req.params.caseId,
        patch: req.body,
      });
      return res.json({ eval_case: updated });
    } catch (err) {
      return next(err);
    }
  }
);

router.delete(
  '/eval-datasets/:datasetId/cases/:caseId',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin', 'editor']),
  async (req, res, next) => {
    try {
      const deleted = await deleteEvalCase({
        workspaceId: req.workspaceId,
        kbId: req.params.kbId,
        datasetId: req.params.datasetId,
        caseId: req.params.caseId,
      });
      return res.json({ deleted: true, id: deleted.id });
    } catch (err) {
      return next(err);
    }
  }
);

router.get(
  '/eval-datasets/:datasetId/export',
  requireAuth,
  requireWorkspaceRole(null),
  async (req, res, next) => {
    try {
      const format = String(req.query.format || 'jsonl').trim().toLowerCase();
      if (format !== 'jsonl' && format !== 'csv') {
        return res.status(400).json({
          error: "Invalid export format. Expected 'jsonl' or 'csv'.",
          code: 'INVALID_EXPORT_FORMAT',
        });
      }
      const { dataset, cases } = await listAllEvalCasesForExport({
        workspaceId: req.workspaceId,
        kbId: req.params.kbId,
        datasetId: req.params.datasetId,
      });
      if (format === 'csv') {
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="eval-dataset-${dataset.id}.csv"`
        );
        return res.status(200).send(formatEvalCasesCsv(cases));
      }
      res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="eval-dataset-${dataset.id}.jsonl"`
      );
      return res.status(200).send(formatEvalCasesJsonl(cases));
    } catch (err) {
      return next(err);
    }
  }
);

// Evaluation Runs & Side-by-Side Comparison
router.get(
  '/eval-runs',
  requireAuth,
  requireWorkspaceRole(null),
  async (req, res, next) => {
    try {
      const runs = await listEvalRuns(req.workspaceId, req.params.kbId);
      return res.json({ runs });
    } catch (err) {
      return next(err);
    }
  }
);

router.post(
  '/eval-runs',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin', 'editor']),
  evalLaunchRateLimiter,
  async (req, res, next) => {
    try {
      const { run, job_id } = await launchEvalRun({
        workspaceId: req.workspaceId,
        kbId: req.params.kbId,
        userId: req.user.id,
        body: req.body,
        requestId: req.requestId,
      });
      await recordWorkspaceAuditEvent({
        workspaceId: req.workspaceId,
        ...extractAuditActor(req),
        action: 'eval_run.launched',
        resourceType: 'eval_run',
        resourceId: run.id,
        summary: `Launched ${run.mode} evaluation run "${run.name}"`,
        diffMetadata: {
          kb_id: req.params.kbId,
          dataset_id: run.dataset_id,
          total_cases: run.total_cases,
          job_id,
        },
      });
      return res.status(202).json({ run, job_id });
    } catch (err) {
      return next(err);
    }
  }
);

// Must stay registered before /eval-runs/:runId so 'compare' is not parsed as :runId.
router.get(
  '/eval-runs/compare',
  requireAuth,
  requireWorkspaceRole(null),
  async (req, res, next) => {
    try {
      const runAId = String(req.query.runA || '').trim();
      const runBId = String(req.query.runB || '').trim();
      const comparison = await compareEvalRuns({
        workspaceId: req.workspaceId,
        kbId: req.params.kbId,
        runAId,
        runBId,
      });
      return res.json(comparison);
    } catch (err) {
      return next(err);
    }
  }
);

router.get(
  '/eval-runs/:runId',
  requireAuth,
  requireWorkspaceRole(null),
  async (req, res, next) => {
    try {
      const detail = await getEvalRunDetail({
        workspaceId: req.workspaceId,
        kbId: req.params.kbId,
        runId: req.params.runId,
        limit: req.query.limit,
        offset: req.query.offset,
        filter: req.query.filter,
      });
      return res.json(detail);
    } catch (err) {
      return next(err);
    }
  }
);

router.post(
  '/eval-runs/:runId/cancel',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin', 'editor']),
  async (req, res, next) => {
    try {
      const run = await cancelEvalRun({
        workspaceId: req.workspaceId,
        kbId: req.params.kbId,
        runId: req.params.runId,
      });
      await recordWorkspaceAuditEvent({
        workspaceId: req.workspaceId,
        ...extractAuditActor(req),
        action: 'eval_run.cancelled',
        resourceType: 'eval_run',
        resourceId: run.id,
        summary: `Cancelled evaluation run "${run.name}"`,
        diffMetadata: { kb_id: req.params.kbId, status: run.status },
      });
      return res.json({ run });
    } catch (err) {
      return next(err);
    }
  }
);

export default router;
