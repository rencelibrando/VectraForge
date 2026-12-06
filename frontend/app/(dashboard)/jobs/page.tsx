"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Activity, AlertTriangle, Cpu, DatabaseZap, RefreshCw } from "lucide-react";
import { JobsQueueTab } from "@/components/jobs/jobs-queue-tab";
import { SemanticCacheTab } from "@/components/jobs/semantic-cache-tab";
import {
  PageHeader,
  PageShell,
  ReadOnlyNotice,
  StatusBanner,
} from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useWorkspace } from "@/context/workspace-context";
import { ApiError, apiFetch } from "@/lib/api-client";
import type {
  PipelineJob,
  PipelineJobsListResponse,
  PipelineJobsSummary,
  SemanticCacheSummaryResponse,
} from "@/types/rag-contracts";

const PAGE_SIZE = 25;

export default function PipelinesJobsPage() {
  const { activeWorkspaceId, activeRole, canEdit, knowledgeBases } = useWorkspace();
  return (
    <PipelinesJobsContent
      key={activeWorkspaceId || "none"}
      activeWorkspaceId={activeWorkspaceId}
      activeRole={activeRole}
      canEdit={canEdit}
      knowledgeBases={knowledgeBases}
    />
  );
}

function PipelinesJobsContent({
  activeWorkspaceId,
  activeRole,
  canEdit,
  knowledgeBases,
}: Pick<
  ReturnType<typeof useWorkspace>,
  "activeWorkspaceId" | "activeRole" | "canEdit" | "knowledgeBases"
>) {
  const [activeTab, setActiveTab] = useState("queue");
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [summary, setSummary] = useState<PipelineJobsSummary | null>(null);
  const [jobs, setJobs] = useState<PipelineJob[]>([]);
  const [totalJobs, setTotalJobs] = useState(0);
  const [cacheSummary, setCacheSummary] = useState<SemanticCacheSummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyJobId, setBusyJobId] = useState<string | null>(null);
  const [flushingKbId, setFlushingKbId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; message: string } | null>(
    null
  );

  const [kbFilter, setKbFilter] = useState("all");
  const [typeFilter, setTypeFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const reqSeqRef = useRef(0);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search), 250);
    return () => clearTimeout(timer);
  }, [search]);

  const loadAll = useCallback(
    async (silent = false) => {
      if (!activeWorkspaceId) return;
      const reqId = ++reqSeqRef.current;
      if (!silent) setLoading(true);
      try {
        const qs = new URLSearchParams();
        qs.set("limit", String(PAGE_SIZE));
        qs.set("offset", String(offset));
        if (kbFilter !== "all") qs.set("kb_id", kbFilter);
        if (typeFilter !== "all") qs.set("job_type", typeFilter);
        if (statusFilter !== "all") qs.set("status", statusFilter);
        if (debouncedSearch.trim()) qs.set("search", debouncedSearch.trim());

        const [sumRes, jobsRes, cacheRes] = await Promise.all([
          apiFetch<PipelineJobsSummary>("/api/jobs/summary", { workspaceId: activeWorkspaceId }),
          apiFetch<PipelineJobsListResponse>(`/api/jobs?${qs.toString()}`, {
            workspaceId: activeWorkspaceId,
          }),
          apiFetch<SemanticCacheSummaryResponse>("/api/jobs/cache-summary", {
            workspaceId: activeWorkspaceId,
          }),
        ]);

        if (reqId !== reqSeqRef.current) return;
        setSummary(sumRes);
        setJobs(jobsRes.jobs);
        setTotalJobs(jobsRes.total);
        setCacheSummary(cacheRes);
      } catch (err) {
        if (reqId !== reqSeqRef.current) return;
        const msg = err instanceof ApiError ? err.message : "Failed to load pipeline jobs.";
        setFeedback({ type: "error", message: msg });
      } finally {
        if (reqId === reqSeqRef.current && !silent) setLoading(false);
      }
    },
    [activeWorkspaceId, debouncedSearch, kbFilter, offset, statusFilter, typeFilter]
  );

  useEffect(() => {
    let active = true;
    const run = async () => {
      if (!active) return;
      await loadAll(false);
    };
    void run();
    return () => {
      active = false;
    };
  }, [loadAll]);

  const hasActiveJobs = (summary?.active_count ?? 0) > 0;
  useEffect(() => {
    if (!autoRefresh || !activeWorkspaceId) return;
    const intervalMs = hasActiveJobs ? 5_000 : 20_000;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") {
        void loadAll(true);
      }
    }, intervalMs);
    return () => clearInterval(timer);
  }, [activeWorkspaceId, autoRefresh, hasActiveJobs, loadAll]);

  const handleCancelJob = async (job: PipelineJob) => {
    if (!activeWorkspaceId) return;
    setBusyJobId(job.id);
    setFeedback(null);
    try {
      await apiFetch(`/api/jobs/${job.id}/cancel`, {
        method: "POST",
        workspaceId: activeWorkspaceId,
      });
      setFeedback({ type: "success", message: `Cancelled job for "${job.target_name}".` });
      await loadAll(true);
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : "Failed to cancel job.";
      setFeedback({ type: "error", message: msg });
    } finally {
      setBusyJobId(null);
    }
  };

  const handleRetryJob = async (job: PipelineJob) => {
    if (!activeWorkspaceId) return;
    setBusyJobId(job.id);
    setFeedback(null);
    try {
      await apiFetch(`/api/jobs/${job.id}/retry`, {
        method: "POST",
        workspaceId: activeWorkspaceId,
      });
      setFeedback({ type: "success", message: `Re-queued job for "${job.target_name}".` });
      await loadAll(true);
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : "Failed to retry job.";
      setFeedback({ type: "error", message: msg });
    } finally {
      setBusyJobId(null);
    }
  };

  const handleFlushCache = async (kbId?: string | null) => {
    if (!activeWorkspaceId) return;
    setFlushingKbId(kbId || "ALL");
    setFeedback(null);
    try {
      const res = await apiFetch<{ deleted_count: number }>("/api/jobs/cache/flush", {
        method: "POST",
        workspaceId: activeWorkspaceId,
        json: kbId ? { kb_id: kbId } : {},
      });
      setFeedback({
        type: "success",
        message: `Flushed ${res.deleted_count} semantic cache ${res.deleted_count === 1 ? "entry" : "entries"}.`,
      });
      await loadAll(true);
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : "Failed to flush semantic cache.";
      setFeedback({ type: "error", message: msg });
    } finally {
      setFlushingKbId(null);
    }
  };

  const gpu = summary?.gpu_queue;

  return (
    <PageShell width="wide">
      <PageHeader
        title="Pipelines & Jobs"
        description="Monitor workspace-wide ingestion, KB re-indexing, evaluation jobs, and semantic cache across every Knowledge Base."
        actions={
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2 rounded-xl border border-border bg-card px-3 py-1.5">
              <Switch
                id="jobs-auto-refresh"
                checked={autoRefresh}
                onCheckedChange={setAutoRefresh}
              />
              <Label htmlFor="jobs-auto-refresh" className="text-xs font-medium cursor-pointer">
                Auto-refresh
              </Label>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void loadAll(false)}
              className="rounded-xl cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
              Refresh
            </Button>
          </div>
        }
      />

      {!canEdit && <ReadOnlyNotice roleLabel={activeRole} scope="pipeline jobs or cache" />}

      {feedback && (
        <StatusBanner
          variant={feedback.type === "error" ? "error" : "success"}
          onDismiss={() => setFeedback(null)}
        >
          {feedback.message}
        </StatusBanner>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="border-border bg-card">
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <p className="text-xs font-medium text-muted-foreground">Active Jobs</p>
              <p className="text-2xl font-bold text-foreground tabular-nums mt-1">
                {summary?.active_count ?? 0}
              </p>
              <p className="text-xs text-muted-foreground mt-0.5 tabular-nums">
                {summary?.running_count ?? 0} running · {summary?.queued_count ?? 0} queued
              </p>
            </div>
            <div className="w-10 h-10 rounded-xl bg-gold-soft flex items-center justify-center text-primary">
              <Activity className="w-5 h-5" aria-hidden="true" />
            </div>
          </CardContent>
        </Card>

        <Card className="border-border bg-card">
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <p className="text-xs font-medium text-muted-foreground">Failed (24h)</p>
              <p className="text-2xl font-bold text-foreground tabular-nums mt-1">
                {summary?.failed_24h_count ?? 0}
              </p>
              <p className="text-xs text-muted-foreground mt-0.5 tabular-nums">
                {summary?.retryable_failed_count ?? summary?.failed_24h_count ?? 0} retryable from Job Queue
              </p>
            </div>
            <div className="w-10 h-10 rounded-xl bg-destructive/10 flex items-center justify-center text-destructive">
              <AlertTriangle className="w-5 h-5" aria-hidden="true" />
            </div>
          </CardContent>
        </Card>

        <Card className="border-border bg-card">
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <p className="text-xs font-medium text-muted-foreground">Local GPU Queue</p>
              <p className="text-2xl font-bold text-foreground tabular-nums mt-1">
                {gpu?.offline ? "Offline" : `${gpu?.active_queries ?? 0} / ${gpu?.max_concurrent ?? 1}`}
              </p>
              <p className="text-xs text-muted-foreground mt-0.5 tabular-nums">
                {gpu?.offline ? "RAG service unreachable" : `${gpu?.queued_queries ?? 0} waiting in queue`}
              </p>
            </div>
            <div className="w-10 h-10 rounded-xl bg-muted flex items-center justify-center text-foreground">
              <Cpu className="w-5 h-5" aria-hidden="true" />
            </div>
          </CardContent>
        </Card>

        <Card className="border-border bg-card">
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <p className="text-xs font-medium text-muted-foreground">Cached Responses</p>
              <p className="text-2xl font-bold text-foreground tabular-nums mt-1">
                {cacheSummary?.total_active_entries ?? 0}
              </p>
              <p className="text-xs text-muted-foreground mt-0.5 tabular-nums">
                {cacheSummary?.total_hits ?? 0} total cache hits
              </p>
            </div>
            <div className="w-10 h-10 rounded-xl bg-green-soft flex items-center justify-center text-green">
              <DatabaseZap className="w-5 h-5" aria-hidden="true" />
            </div>
          </CardContent>
        </Card>
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-4">
        <TabsList>
          <TabsTrigger value="queue">Job Queue ({totalJobs})</TabsTrigger>
          <TabsTrigger value="cache">
            Semantic Cache ({cacheSummary?.total_active_entries ?? 0})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="queue">
          <JobsQueueTab
            jobs={jobs}
            total={totalJobs}
            limit={PAGE_SIZE}
            offset={offset}
            loading={loading}
            canEdit={canEdit}
            busyJobId={busyJobId}
            knowledgeBases={knowledgeBases}
            kbFilter={kbFilter}
            typeFilter={typeFilter}
            statusFilter={statusFilter}
            search={search}
            onKbFilterChange={(v) => {
              setKbFilter(v);
              setOffset(0);
            }}
            onTypeFilterChange={(v) => {
              setTypeFilter(v);
              setOffset(0);
            }}
            onStatusFilterChange={(v) => {
              setStatusFilter(v);
              setOffset(0);
            }}
            onSearchChange={(v) => {
              setSearch(v);
              setOffset(0);
            }}
            onPageChange={setOffset}
            onCancelJob={handleCancelJob}
            onRetryJob={handleRetryJob}
          />
        </TabsContent>

        <TabsContent value="cache">
          <SemanticCacheTab
            cacheSummary={cacheSummary}
            loading={loading}
            canEdit={canEdit}
            flushingKbId={flushingKbId}
            onFlushCache={handleFlushCache}
          />
        </TabsContent>
      </Tabs>
    </PageShell>
  );
}
