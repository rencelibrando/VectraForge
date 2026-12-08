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
import {
  DataTableShell,
  FilterToolbar,
  InspectorDrawer,
} from "@/components/layout/page-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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

function jobStatusVariant(
  status: PipelineJob["status"]
): "success" | "warning" | "destructive" | "secondary" | "info" {
  switch (status) {
    case "completed":
      return "success";
    case "running":
      return "info";
    case "queued":
      return "warning";
    case "failed":
      return "destructive";
    case "cancelled":
    default:
      return "secondary";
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
      <FilterToolbar className="items-stretch">
        <div className="relative min-w-[220px] flex-1">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search file, KB, eval, or error…"
            aria-label="Search pipeline jobs"
            className="bg-card pl-8"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="w-44">
            <SelectField
              ariaLabel="Filter by Knowledge Base"
              size="sm"
              value={kbFilter}
              onValueChange={onKbFilterChange}
              options={[
                { value: "all", label: "All Knowledge Bases" },
                ...knowledgeBases.map((kb) => ({ value: kb.id, label: kb.name })),
              ]}
            />
          </div>

          <div className="w-40">
            <SelectField
              ariaLabel="Filter by job type"
              size="sm"
              value={typeFilter}
              onValueChange={onTypeFilterChange}
              options={[
                { value: "all", label: "All Job Types" },
                { value: "ingest_document", label: "Document Ingest" },
                { value: "reindex_kb", label: "KB Re-Index" },
                { value: "run_eval", label: "Eval Run" },
              ]}
            />
          </div>

          <div className="w-36">
            <SelectField
              ariaLabel="Filter by job status"
              size="sm"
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
        </div>
      </FilterToolbar>

      <DataTableShell
        loading={loading && jobs.length === 0}
        loadingState={
          <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
            <Loader2 className="size-4 animate-spin text-primary" aria-hidden="true" />
            Loading workspace jobs…
          </div>
        }
        empty={!loading && jobs.length === 0}
        emptyState={
          <div className="space-y-1">
            <p className="text-sm font-medium text-foreground">No matching pipeline jobs</p>
            <p className="text-xs text-muted-foreground">
              Document uploads, KB re-index runs, and Eval Studio jobs appear here automatically.
            </p>
          </div>
        }
        footer={
          total > limit ? (
            <>
              <span className="tabular-nums">
                Showing {offset + 1}-{Math.min(offset + jobs.length, total)} of {total} jobs
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  size="xs"
                  variant="outline"
                  disabled={offset === 0}
                  onClick={() => onPageChange(Math.max(0, offset - limit))}
                  className="cursor-pointer"
                >
                  <ChevronLeft aria-hidden="true" />
                  Prev
                </Button>
                <span className="px-1 font-mono tabular-nums">
                  {page} / {totalPages}
                </span>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={offset + limit >= total}
                  onClick={() => onPageChange(offset + limit)}
                  className="cursor-pointer"
                >
                  Next
                  <ChevronRight aria-hidden="true" />
                </Button>
              </div>
            </>
          ) : undefined
        }
      >
        <table className="w-full min-w-[760px] border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-border bg-muted/30 text-[11px] font-medium text-muted-foreground">
              <th scope="col" className="px-4 py-2.5 font-medium">
                Type
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                Target
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                Status
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                Attempts
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                Actor
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                Updated
              </th>
              <th scope="col" className="px-4 py-2.5 text-right font-medium">
                Actions
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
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
                <tr key={job.id} className="transition-colors hover:bg-muted/40">
                  <td className="px-4 py-3 align-middle whitespace-nowrap">
                    <Badge variant="outline">
                      {JOB_TYPE_LABELS[job.job_type] || job.job_type}
                    </Badge>
                  </td>
                  <td className="max-w-[280px] px-4 py-3 align-middle">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <Link
                        href={targetHref}
                        className="inline-flex min-w-0 items-center gap-1 font-medium text-foreground hover:text-primary"
                      >
                        <span className="truncate">{job.target_name}</span>
                        <ExternalLink className="size-3 shrink-0 opacity-60" aria-hidden="true" />
                      </Link>
                    </div>
                    {job.kb_name && job.job_type !== "reindex_kb" && (
                      <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                        {job.kb_name}
                      </p>
                    )}
                    {hasDiagnostics && (
                      <button
                        type="button"
                        onClick={() => setInspectJob(job)}
                        className="mt-1 inline-flex cursor-pointer items-center gap-1 text-[11px] text-destructive hover:underline"
                      >
                        <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
                        {job.last_error
                          ? "Inspect error"
                          : `${job.warnings.length} warning${job.warnings.length === 1 ? "" : "s"}`}
                      </button>
                    )}
                  </td>
                  <td className="px-4 py-3 align-middle whitespace-nowrap">
                    <div className="flex items-center gap-2">
                      <Badge variant={jobStatusVariant(job.status)} className="capitalize">
                        {job.status}
                      </Badge>
                      {job.progress !== null &&
                        (job.status === "running" || job.status === "queued") && (
                          <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                            {job.progress}%
                          </span>
                        )}
                    </div>
                  </td>
                  <td className="px-4 py-3 align-middle font-mono whitespace-nowrap text-muted-foreground tabular-nums">
                    {job.attempts} / {job.max_attempts}
                  </td>
                  <td className="px-4 py-3 align-middle whitespace-nowrap text-muted-foreground">
                    {job.actor_name || "--"}
                  </td>
                  <td className="px-4 py-3 align-middle whitespace-nowrap text-muted-foreground tabular-nums">
                    {formatShortTime(job.updated_at)}
                  </td>
                  <td className="px-4 py-3 text-right align-middle whitespace-nowrap">
                    <div className="inline-flex items-center gap-1.5">
                      {canCancel && (
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={isBusy}
                          onClick={() => onCancelJob(job)}
                          className="cursor-pointer"
                        >
                          {isBusy ? (
                            <Loader2 className="animate-spin" aria-hidden="true" />
                          ) : (
                            <XCircle aria-hidden="true" />
                          )}
                          Cancel
                        </Button>
                      )}
                      {canRetry && (
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={isBusy}
                          onClick={() => onRetryJob(job)}
                          className="cursor-pointer"
                        >
                          {isBusy ? (
                            <Loader2 className="animate-spin" aria-hidden="true" />
                          ) : (
                            <RotateCcw aria-hidden="true" />
                          )}
                          Retry
                        </Button>
                      )}
                      {!canCancel && !canRetry && (
                        <span
                          className="text-muted-foreground"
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
      </DataTableShell>

      <InspectorDrawer
        open={inspectJob !== null}
        onOpenChange={(open) => !open && setInspectJob(null)}
        title="Job Diagnostics"
        description={
          inspectJob
            ? `${inspectJob.target_name} (${JOB_TYPE_LABELS[inspectJob.job_type] || inspectJob.job_type})`
            : undefined
        }
        headerBadge={
          inspectJob ? (
            <Badge variant={jobStatusVariant(inspectJob.status)} className="capitalize">
              {inspectJob.status}
            </Badge>
          ) : undefined
        }
        footer={
          <Button
            variant="outline"
            size="sm"
            onClick={() => setInspectJob(null)}
            className="cursor-pointer"
          >
            Close
          </Button>
        }
      >
        <div className="space-y-4">
          {inspectJob?.last_error && (
            <div className="space-y-1.5">
              <p className="text-xs font-semibold text-destructive">Last Error</p>
              <pre className="rounded-md border border-destructive/30 bg-destructive-soft p-3 font-mono text-xs break-words whitespace-pre-wrap text-foreground">
                {inspectJob.last_error}
              </pre>
            </div>
          )}
          {inspectJob && inspectJob.warnings.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-xs font-semibold text-foreground">Document Warnings</p>
              <ul className="list-disc space-y-1 rounded-md border border-border bg-muted/25 py-2.5 pr-3 pl-7 text-xs text-muted-foreground">
                {inspectJob.warnings.map((w, idx) => (
                  <li key={idx}>{w}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </InspectorDrawer>
    </div>
  );
}
