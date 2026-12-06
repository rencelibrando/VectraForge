"use client";

import React, { useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Loader2,
  RotateCcw,
  Search,
  XCircle,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select";
import { isJobRetryable } from "@/lib/team-ops";
import type { KnowledgeBase, PipelineJob } from "@/types/rag-contracts";

interface JobsQueueTabProps {
  jobs: PipelineJob[];
  total: number;
  limit: number;
  offset: number;
  loading: boolean;
  canEdit: boolean;
  busyJobId: string | null;
  knowledgeBases: KnowledgeBase[];
  kbFilter: string;
  typeFilter: string;
  statusFilter: string;
  search: string;
  onKbFilterChange: (v: string) => void;
  onTypeFilterChange: (v: string) => void;
  onStatusFilterChange: (v: string) => void;
  onSearchChange: (v: string) => void;
  onPageChange: (nextOffset: number) => void;
  onCancelJob: (job: PipelineJob) => Promise<void>;
  onRetryJob: (job: PipelineJob) => Promise<void>;
}

const JOB_TYPE_LABELS: Record<PipelineJob["job_type"], string> = {
  ingest_document: "Document Ingest",
  reindex_kb: "KB Re-Index",
  run_eval: "Eval Run",
};

function jobStatusBadgeClass(status: PipelineJob["status"]): string {
  switch (status) {
    case "completed":
      return "bg-green-soft text-green border-green/30";
    case "running":
      return "bg-gold-soft text-primary border-primary/30";
    case "queued":
      return "bg-muted text-foreground border-border";
    case "failed":
      return "bg-destructive/10 text-destructive border-destructive/30";
    case "cancelled":
      return "bg-muted text-muted-foreground border-border";
    default:
      return "bg-muted text-muted-foreground border-border";
  }
}

function formatShortTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "--";
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function JobsQueueTab({
  jobs,
  total,
  limit,
  offset,
  loading,
  canEdit,
  busyJobId,
  knowledgeBases,
  kbFilter,
  typeFilter,
  statusFilter,
  search,
  onKbFilterChange,
  onTypeFilterChange,
  onStatusFilterChange,
  onSearchChange,
  onPageChange,
  onCancelJob,
  onRetryJob,
}: JobsQueueTabProps) {
  const [inspectJob, setInspectJob] = useState<PipelineJob | null>(null);
  const page = Math.floor(offset / limit) + 1;
  const totalPages = Math.max(1, Math.ceil(total / limit));

  return (
    <div className="space-y-4">
      <Card className="border-border bg-card">
        <CardContent className="p-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="relative">
              <Search
                className="w-4 h-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <Input
                value={search}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder="Search file, KB, eval, or error..."
                aria-label="Search pipeline jobs"
                className="pl-9 rounded-xl"
              />
            </div>

            <SelectField
              ariaLabel="Filter by Knowledge Base"
              value={kbFilter}
              onValueChange={onKbFilterChange}
              options={[
                { value: "all", label: "All Knowledge Bases" },
                ...knowledgeBases.map((kb) => ({ value: kb.id, label: kb.name })),
              ]}
            />

            <SelectField
              ariaLabel="Filter by job type"
              value={typeFilter}
              onValueChange={onTypeFilterChange}
              options={[
                { value: "all", label: "All Job Types" },
                { value: "ingest_document", label: "Document Ingest" },
                { value: "reindex_kb", label: "KB Re-Index" },
                { value: "run_eval", label: "Eval Run" },
              ]}
            />

            <SelectField
              ariaLabel="Filter by job status"
              value={statusFilter}
              onValueChange={onStatusFilterChange}
              options={[
                { value: "all", label: "All Statuses" },
                { value: "queued", label: "Queued" },
                { value: "running", label: "Running" },
                { value: "completed", label: "Completed" },
                { value: "failed", label: "Failed" },
                { value: "cancelled", label: "Cancelled" },
              ]}
            />
          </div>
        </CardContent>
      </Card>

      <Card className="border-border bg-card overflow-hidden">
        <CardContent className="p-0">
          {loading && jobs.length === 0 ? (
            <div className="py-16 flex items-center justify-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="w-4 h-4 animate-spin text-primary" aria-hidden="true" />
              Loading workspace jobs...
            </div>
          ) : jobs.length === 0 ? (
            <div className="py-16 text-center px-4">
              <p className="text-sm font-medium text-foreground">No matching pipeline jobs</p>
              <p className="text-xs text-muted-foreground mt-1">
                Document uploads, KB re-index runs, and Eval Studio jobs appear here automatically.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border bg-muted/40 text-left text-xs font-medium text-muted-foreground">
                    <th className="py-3 px-4">Type</th>
                    <th className="py-3 px-4">Target</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4">Attempts</th>
                    <th className="py-3 px-4">Actor</th>
                    <th className="py-3 px-4">Updated</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {jobs.map((job) => {
                    const isBusy = busyJobId === job.id;
                    const canCancel = canEdit && (job.status === "queued" || job.status === "running");
                    const canRetry = canEdit && isJobRetryable(job);
                    const isResolvedFailure =
                      (job.status === "failed" || job.status === "cancelled") &&
                      !canRetry &&
                      job.job_type === "ingest_document" &&
                      job.document_status === "ready";
                    const targetHref =
                      job.job_type === "run_eval"
                        ? `/knowledge-bases/${job.kb_id}?tab=eval`
                        : `/knowledge-bases/${job.kb_id}`;
                    const hasDiagnostics = Boolean(job.last_error) || job.warnings.length > 0;

                    return (
                      <tr key={job.id} className="hover:bg-accent/20 transition-colors">
                        <td className="py-3 px-4 whitespace-nowrap">
                          <Badge variant="outline" className="text-[11px] font-medium">
                            {JOB_TYPE_LABELS[job.job_type] || job.job_type}
                          </Badge>
                        </td>
                        <td className="py-3 px-4 max-w-[280px]">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <Link
                              href={targetHref}
                              className="font-medium text-foreground hover:text-primary truncate inline-flex items-center gap-1"
                            >
                              <span className="truncate">{job.target_name}</span>
                              <ExternalLink className="w-3 h-3 shrink-0 opacity-60" aria-hidden="true" />
                            </Link>
                          </div>
                          {job.kb_name && job.job_type !== "reindex_kb" && (
                            <p className="text-xs text-muted-foreground truncate mt-0.5">
                              {job.kb_name}
                            </p>
                          )}
                          {hasDiagnostics && (
                            <button
                              type="button"
                              onClick={() => setInspectJob(job)}
                              className="mt-1 inline-flex items-center gap-1 text-[11px] text-destructive hover:underline cursor-pointer"
                            >
                              <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" />
                              {job.last_error
                                ? "Inspect error"
                                : `${job.warnings.length} warning${job.warnings.length === 1 ? "" : "s"}`}
                            </button>
                          )}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <div className="flex items-center gap-2">
                            <Badge variant="outline" className={`text-[11px] capitalize ${jobStatusBadgeClass(job.status)}`}>
                              {job.status}
                            </Badge>
                            {job.progress !== null && (job.status === "running" || job.status === "queued") && (
                              <span className="text-xs text-muted-foreground tabular-nums">
                                {job.progress}%
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap text-xs text-muted-foreground tabular-nums">
                          {job.attempts} / {job.max_attempts}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap text-xs text-muted-foreground">
                          {job.actor_name || "--"}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap text-xs text-muted-foreground tabular-nums">
                          {formatShortTime(job.updated_at)}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap text-right">
                          <div className="inline-flex items-center gap-1.5">
                            {canCancel && (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={isBusy}
                                onClick={() => onCancelJob(job)}
                                className="h-7 px-2.5 text-xs rounded-lg cursor-pointer"
                              >
                                {isBusy ? (
                                  <Loader2 className="w-3 h-3 animate-spin mr-1" aria-hidden="true" />
                                ) : (
                                  <XCircle className="w-3 h-3 mr-1" aria-hidden="true" />
                                )}
                                Cancel
                              </Button>
                            )}
                            {canRetry && (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={isBusy}
                                onClick={() => onRetryJob(job)}
                                className="h-7 px-2.5 text-xs rounded-lg cursor-pointer"
                              >
                                {isBusy ? (
                                  <Loader2 className="w-3 h-3 animate-spin mr-1" aria-hidden="true" />
                                ) : (
                                  <RotateCcw className="w-3 h-3 mr-1" aria-hidden="true" />
                                )}
                                Retry
                              </Button>
                            )}
                            {!canCancel && !canRetry && (
                              <span
                                className="text-xs text-muted-foreground"
                                title={
                                  isResolvedFailure
                                    ? "Document is already ready and does not need retry."
                                    : undefined
                                }
                              >
                                {isResolvedFailure ? "Resolved" : "--"}
                              </span>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {total > limit && (
            <div className="flex items-center justify-between border-t border-border px-4 py-3 text-xs text-muted-foreground">
              <span>
                Showing {offset + 1}-{Math.min(offset + jobs.length, total)} of {total} jobs
              </span>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={offset === 0}
                  onClick={() => onPageChange(Math.max(0, offset - limit))}
                  className="h-7 px-2 rounded-lg cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
                  Prev
                </Button>
                <span className="tabular-nums">
                  Page {page} / {totalPages}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={offset + limit >= total}
                  onClick={() => onPageChange(offset + limit)}
                  className="h-7 px-2 rounded-lg cursor-pointer"
                >
                  Next
                  <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={inspectJob !== null} onOpenChange={(open) => !open && setInspectJob(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Job Diagnostics</DialogTitle>
            <DialogDescription>
              {inspectJob?.target_name} ({inspectJob ? JOB_TYPE_LABELS[inspectJob.job_type] : ""})
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-4">
            {inspectJob?.last_error && (
              <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-3">
                <p className="text-xs font-semibold text-destructive mb-1">Last Error</p>
                <p className="text-xs text-foreground font-mono break-words whitespace-pre-wrap">
                  {inspectJob.last_error}
                </p>
              </div>
            )}
            {inspectJob && inspectJob.warnings.length > 0 && (
              <div className="rounded-xl border border-border bg-muted/40 p-3">
                <p className="text-xs font-semibold text-foreground mb-1.5">Document Warnings</p>
                <ul className="list-disc pl-4 space-y-1 text-xs text-muted-foreground">
                  {inspectJob.warnings.map((w, idx) => (
                    <li key={idx}>{w}</li>
                  ))}
                </ul>
              </div>
            )}
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setInspectJob(null)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
