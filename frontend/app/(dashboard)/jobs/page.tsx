"use client";

import React, { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Activity, AlertTriangle, Cpu, DatabaseZap, RefreshCw } from "lucide-react";
import { JobsQueueTab } from "@/components/jobs/jobs-queue-tab";
import { SemanticCacheTab } from "@/components/jobs/semantic-cache-tab";
import {
  MetricStrip,
  MetricStripItem,
  PageHeader,
  PageShell,
  ReadOnlyNotice,
  StatusBanner,
} from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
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
    <Suspense fallback={null}>
      <PipelinesJobsContent
        key={activeWorkspaceId || "none"}
        activeWorkspaceId={activeWorkspaceId}
        activeRole={activeRole}
        canEdit={canEdit}
        knowledgeBases={knowledgeBases}
      />
    </Suspense>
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
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const initialTab = searchParams.get("tab") === "cache" ? "cache" : "queue";

  const [activeTab, setActiveTab] = useState(initialTab);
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

  const handleTabChange = (next: string) => {
    setActiveTab(next);
    const params = new URLSearchParams(searchParams.toString());
    if (next === "queue") params.delete("tab");
    else params.set("tab", next);
    const qs = params.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };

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
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 items-center gap-2 rounded-md border border-border bg-card px-2.5">
              <Switch
                id="jobs-auto-refresh"
                size="sm"
                checked={autoRefresh}
                onCheckedChange={setAutoRefresh}
              />
              <Label htmlFor="jobs-auto-refresh" className="cursor-pointer text-xs font-medium">
                Auto-refresh
              </Label>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void loadAll(false)}
              className="cursor-pointer"
            >
              <RefreshCw className={loading ? "animate-spin" : undefined} aria-hidden="true" />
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

      <MetricStrip columns={4}>
        <MetricStripItem
          label="Active Jobs"
          value={(summary?.active_count ?? 0).toLocaleString()}
          subtext={`${summary?.running_count ?? 0} running · ${summary?.queued_count ?? 0} queued`}
          icon={<Activity className="size-3.5" aria-hidden="true" />}
        />
        <MetricStripItem
          label="Failed (24h)"
          value={(summary?.failed_24h_count ?? 0).toLocaleString()}
          valueClassName={(summary?.failed_24h_count ?? 0) > 0 ? "text-destructive" : undefined}
          subtext={`${summary?.retryable_failed_count ?? summary?.failed_24h_count ?? 0} retryable from queue`}
          icon={<AlertTriangle className="size-3.5" aria-hidden="true" />}
        />
        <MetricStripItem
          label="Local GPU Queue"
          value={gpu?.offline ? "Offline" : `${gpu?.active_queries ?? 0} / ${gpu?.max_concurrent ?? 1}`}
          subtext={
            gpu?.offline ? "RAG service unreachable" : `${gpu?.queued_queries ?? 0} waiting in queue`
          }
          icon={<Cpu className="size-3.5" aria-hidden="true" />}
        />
        <MetricStripItem
          label="Cached Responses"
          value={(cacheSummary?.total_active_entries ?? 0).toLocaleString()}
          subtext={`${(cacheSummary?.total_hits ?? 0).toLocaleString()} total cache hits`}
          icon={<DatabaseZap className="size-3.5" aria-hidden="true" />}
        />
      </MetricStrip>

      <Tabs value={activeTab} onValueChange={handleTabChange}>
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
