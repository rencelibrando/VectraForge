"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import {
  Activity,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FlaskConical,
  GitCompare,
  Loader2,
  Play,
  RefreshCw,
  ShieldCheck,
  Target,
  XCircle,
} from "lucide-react";
import { EvalCompareModal } from "@/components/evaluations/eval-compare-modal";
import { KbScorecardTable } from "@/components/evaluations/kb-scorecard-table";
import {
  PageHeader,
  PageShell,
  ReadOnlyNotice,
  StatusBanner,
} from "@/components/layout/page-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select";
import { useWorkspace } from "@/context/workspace-context";
import { ApiError, apiFetch } from "@/lib/api-client";
import { formatMetricPercent } from "@/lib/eval-studio";
import type {
  EvalDataset,
  EvalHubOverviewResponse,
  EvalHubRunItem,
  EvalRun,
  KnowledgeBase,
  LLMConnection,
} from "@/types/rag-contracts";

const EvalRunLauncherModal = dynamic(
  () =>
    import("@/components/knowledge-bases/eval-studio/eval-run-launcher-modal").then(
      (mod) => mod.EvalRunLauncherModal
    ),
  { ssr: false }
);

const PAGE_SIZE = 25;

function runStatusBadgeClass(status: EvalHubRunItem["status"]): string {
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
  }
}

export default function EvaluationsHubPage() {
  const { activeWorkspaceId, activeRole, canEdit, knowledgeBases } = useWorkspace();
  return (
    <EvaluationsHubContent
      key={activeWorkspaceId || "none"}
      activeWorkspaceId={activeWorkspaceId}
      activeRole={activeRole}
      canEdit={canEdit}
      knowledgeBases={knowledgeBases}
    />
  );
}

function EvaluationsHubContent({
  activeWorkspaceId,
  activeRole,
  canEdit,
  knowledgeBases,
}: Pick<
  ReturnType<typeof useWorkspace>,
  "activeWorkspaceId" | "activeRole" | "canEdit" | "knowledgeBases"
>) {
  const [overview, setOverview] = useState<EvalHubOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; message: string } | null>(
    null
  );
  const [busyCancelId, setBusyCancelId] = useState<string | null>(null);

  const [kbFilter, setKbFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [modeFilter, setModeFilter] = useState("all");
  const [offset, setOffset] = useState(0);

  const [compareOpen, setCompareOpen] = useState(false);
  const [pickKbOpen, setPickKbOpen] = useState(false);
  const [pickedKbId, setPickedKbId] = useState("");

  const [launcherState, setLauncherState] = useState<{
    kb: KnowledgeBase;
    datasets: EvalDataset[];
    runs: EvalRun[];
    chatConnections: LLMConnection[];
  } | null>(null);
  const [loadingLauncher, setLoadingLauncher] = useState(false);
  const reqSeqRef = useRef(0);

  const loadOverview = useCallback(
    async (silent = false) => {
      if (!activeWorkspaceId) return;
      const reqId = ++reqSeqRef.current;
      if (!silent) setLoading(true);
      try {
        const qs = new URLSearchParams();
        qs.set("limit", String(PAGE_SIZE));
        qs.set("offset", String(offset));
        if (kbFilter !== "all") qs.set("kb_id", kbFilter);
        if (statusFilter !== "all") qs.set("status", statusFilter);
        if (modeFilter !== "all") qs.set("mode", modeFilter);

        const data = await apiFetch<EvalHubOverviewResponse>(
          `/api/evaluations/overview?${qs.toString()}`,
          { workspaceId: activeWorkspaceId }
        );
        if (reqId !== reqSeqRef.current) return;
        setOverview(data);
      } catch (err) {
        if (reqId !== reqSeqRef.current) return;
        setFeedback({
          type: "error",
          message: err instanceof ApiError ? err.message : "Failed to load evaluations overview.",
        });
      } finally {
        if (reqId === reqSeqRef.current && !silent) setLoading(false);
      }
    },
    [activeWorkspaceId, kbFilter, modeFilter, offset, statusFilter]
  );

  useEffect(() => {
    let active = true;
    const run = async () => {
      if (!active) return;
      await loadOverview(false);
    };
    void run();
    return () => {
      active = false;
    };
  }, [loadOverview]);

  const activeRuns = overview?.kpis.active_runs ?? 0;
  useEffect(() => {
    if (!activeWorkspaceId || activeRuns <= 0) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") {
        void loadOverview(true);
      }
    }, 5_000);
    return () => clearInterval(timer);
  }, [activeRuns, activeWorkspaceId, loadOverview]);

  const openLauncherForKb = async (targetKbId: string) => {
    if (!activeWorkspaceId || !targetKbId) return;
    setLoadingLauncher(true);
    setFeedback(null);
    try {
      const [kbRes, dsRes, runsRes, connRes] = await Promise.all([
        apiFetch<{ kb: KnowledgeBase }>(`/api/kbs/${targetKbId}`, {
          workspaceId: activeWorkspaceId,
        }),
        apiFetch<{ datasets: EvalDataset[] }>(`/api/kbs/${targetKbId}/eval-datasets`, {
          workspaceId: activeWorkspaceId,
        }),
        apiFetch<{ runs: EvalRun[] }>(`/api/kbs/${targetKbId}/eval-runs?limit=30`, {
          workspaceId: activeWorkspaceId,
        }),
        apiFetch<{ connections: LLMConnection[] }>("/api/llm-connections", {
          workspaceId: activeWorkspaceId,
        }),
      ]);
      const chatConns = (connRes.connections || []).filter((c) => c.purpose === "chat");
      setLauncherState({
        kb: kbRes.kb,
        datasets: dsRes.datasets || [],
        runs: runsRes.runs || [],
        chatConnections: chatConns,
      });
      setPickKbOpen(false);
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof ApiError ? err.message : "Failed to load Knowledge Base eval config.",
      });
    } finally {
      setLoadingLauncher(false);
    }
  };

  const handleCancelRun = async (run: EvalHubRunItem) => {
    if (!activeWorkspaceId) return;
    setBusyCancelId(run.id);
    setFeedback(null);
    try {
      await apiFetch(`/api/kbs/${run.kb_id}/eval-runs/${run.id}/cancel`, {
        method: "POST",
        workspaceId: activeWorkspaceId,
      });
      setFeedback({ type: "success", message: `Cancelled evaluation run "${run.name}".` });
      await loadOverview(true);
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof ApiError ? err.message : "Failed to cancel evaluation run.",
      });
    } finally {
      setBusyCancelId(null);
    }
  };

  const kbsWithDatasets = (overview?.kb_scorecards || []).filter((k) => k.dataset_count > 0);
  const canCompare = (overview?.kb_scorecards || []).some((k) => k.completed_run_count >= 2);
  const totalRuns = overview?.total_runs ?? 0;
  const page = Math.floor(offset / PAGE_SIZE) + 1;
  const totalPages = Math.max(1, Math.ceil(totalRuns / PAGE_SIZE));

  return (
    <PageShell width="wide">
      <PageHeader
        title="Evaluations"
        description="Track RAG retrieval and generation quality across every Knowledge Base, monitor active runs, and compare A/B regressions."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={!canCompare}
              onClick={() => setCompareOpen(true)}
              className="rounded-xl cursor-pointer"
            >
              <GitCompare className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
              Compare Runs
            </Button>
            {canEdit && (
              <Button
                size="sm"
                disabled={kbsWithDatasets.length === 0 || loadingLauncher}
                onClick={() => {
                  if (kbsWithDatasets.length === 1) {
                    void openLauncherForKb(kbsWithDatasets[0].kb_id);
                  } else {
                    setPickedKbId(kbsWithDatasets[0]?.kb_id || "");
                    setPickKbOpen(true);
                  }
                }}
                className="rounded-xl cursor-pointer"
              >
                {loadingLauncher ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" aria-hidden="true" />
                ) : (
                  <Play className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
                )}
                Launch Eval Run
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={() => void loadOverview(false)}
              className="rounded-xl cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
              Refresh
            </Button>
          </div>
        }
      />

      {!canEdit && <ReadOnlyNotice roleLabel={activeRole} scope="evaluation runs" />}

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
              <p className="text-xs font-medium text-muted-foreground">KBs Evaluated</p>
              <p className="text-2xl font-bold text-foreground tabular-nums mt-1">
                {overview?.kpis.evaluated_kbs ?? 0} / {overview?.kpis.total_kbs ?? 0}
              </p>
              <p className="text-xs text-muted-foreground mt-0.5">
                {overview?.datasets.length ?? 0} datasets workspace-wide
              </p>
            </div>
            <div className="w-10 h-10 rounded-xl bg-muted flex items-center justify-center text-foreground">
              <FlaskConical className="w-5 h-5" aria-hidden="true" />
            </div>
          </CardContent>
        </Card>

        <Card className="border-border bg-card">
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <p className="text-xs font-medium text-muted-foreground">Active Runs</p>
              <p className="text-2xl font-bold text-foreground tabular-nums mt-1">
                {overview?.kpis.active_runs ?? 0}
              </p>
              <p className="text-xs text-muted-foreground mt-0.5">Queued or running now</p>
            </div>
            <div className="w-10 h-10 rounded-xl bg-gold-soft flex items-center justify-center text-primary">
              <Activity className="w-5 h-5" aria-hidden="true" />
            </div>
          </CardContent>
        </Card>

        <Card className="border-border bg-card">
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <p className="text-xs font-medium text-muted-foreground">Avg Faithfulness</p>
              <p className="text-2xl font-bold text-foreground tabular-nums mt-1">
                {formatMetricPercent(overview?.kpis.avg_faithfulness)}
              </p>
              <p className="text-xs text-muted-foreground mt-0.5">Full-RAG evaluated KBs</p>
            </div>
            <div className="w-10 h-10 rounded-xl bg-green-soft flex items-center justify-center text-green">
              <ShieldCheck className="w-5 h-5" aria-hidden="true" />
            </div>
          </CardContent>
        </Card>

        <Card className="border-border bg-card">
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <p className="text-xs font-medium text-muted-foreground">Avg Recall@K</p>
              <p className="text-2xl font-bold text-foreground tabular-nums mt-1">
                {formatMetricPercent(overview?.kpis.avg_recall_at_k)}
              </p>
              <p className="text-xs text-muted-foreground mt-0.5">Latest run per KB</p>
            </div>
            <div className="w-10 h-10 rounded-xl bg-muted flex items-center justify-center text-foreground">
              <Target className="w-5 h-5" aria-hidden="true" />
            </div>
          </CardContent>
        </Card>
      </div>

      <KbScorecardTable
        scorecards={overview?.kb_scorecards || []}
        canEdit={canEdit}
        onLaunchForKb={(id) => void openLauncherForKb(id)}
      />

      <Card className="border-border bg-card overflow-hidden">
        <CardHeader className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 pb-4">
          <div>
            <CardTitle className="text-base">Workspace Eval Runs</CardTitle>
            <CardDescription>
              Filter and manage evaluation runs across all Knowledge Bases.
            </CardDescription>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 w-full md:w-auto">
            <SelectField
              ariaLabel="Filter runs by Knowledge Base"
              value={kbFilter}
              onValueChange={(v) => {
                setKbFilter(v);
                setOffset(0);
              }}
              options={[
                { value: "all", label: "All KBs" },
                ...knowledgeBases.map((kb) => ({ value: kb.id, label: kb.name })),
              ]}
            />
            <SelectField
              ariaLabel="Filter runs by status"
              value={statusFilter}
              onValueChange={(v) => {
                setStatusFilter(v);
                setOffset(0);
              }}
              options={[
                { value: "all", label: "All Statuses" },
                { value: "queued", label: "Queued" },
                { value: "running", label: "Running" },
                { value: "completed", label: "Completed" },
                { value: "failed", label: "Failed" },
                { value: "cancelled", label: "Cancelled" },
              ]}
            />
            <SelectField
              ariaLabel="Filter runs by mode"
              value={modeFilter}
              onValueChange={(v) => {
                setModeFilter(v);
                setOffset(0);
              }}
              options={[
                { value: "all", label: "All Modes" },
                { value: "full_rag", label: "Full RAG" },
                { value: "retrieval_only", label: "Retrieval Only" },
              ]}
            />
          </div>
        </CardHeader>

        <CardContent className="p-0">
          {loading && !overview ? (
            <div className="py-12 flex items-center justify-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="w-4 h-4 animate-spin text-primary" aria-hidden="true" />
              Loading workspace evaluations...
            </div>
          ) : (overview?.runs || []).length === 0 ? (
            <div className="py-12 text-center px-4 text-sm text-muted-foreground">
              No evaluation runs match the active filters.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-y border-border bg-muted/40 text-left text-xs font-medium text-muted-foreground">
                    <th className="py-3 px-4">Run</th>
                    <th className="py-3 px-4">Knowledge Base</th>
                    <th className="py-3 px-4">Mode</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Recall@K</th>
                    <th className="py-3 px-4 text-right">Faithfulness</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {(overview?.runs || []).map((run) => {
                    const isActive = run.status === "queued" || run.status === "running";
                    const pct =
                      run.total_cases > 0
                        ? Math.round((run.completed_cases / run.total_cases) * 100)
                        : 0;
                    return (
                      <tr key={run.id} className="hover:bg-accent/20 transition-colors">
                        <td className="py-3 px-4">
                          <p className="font-medium text-foreground">{run.name}</p>
                          <p className="text-[11px] text-muted-foreground">
                            {run.dataset_name || "Dataset"} · {run.completed_cases}/{run.total_cases}{" "}
                            cases
                          </p>
                        </td>
                        <td className="py-3 px-4 text-xs text-foreground">{run.kb_name}</td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <Badge variant="outline" className="text-[11px]">
                            {run.mode === "retrieval_only" ? "Retrieval Only" : "Full RAG"}
                          </Badge>
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <div className="flex items-center gap-2">
                            <Badge
                              variant="outline"
                              className={`text-[11px] capitalize ${runStatusBadgeClass(run.status)}`}
                            >
                              {run.status}
                            </Badge>
                            {isActive && (
                              <span className="text-xs text-muted-foreground tabular-nums">
                                {pct}%
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-xs tabular-nums">
                          {formatMetricPercent(run.aggregate_metrics?.recall_at_k)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-xs tabular-nums">
                          {run.mode === "retrieval_only"
                            ? "--"
                            : formatMetricPercent(run.aggregate_metrics?.faithfulness)}
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            {canEdit && isActive && (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={busyCancelId === run.id}
                                onClick={() => void handleCancelRun(run)}
                                className="h-7 px-2.5 text-xs rounded-lg cursor-pointer"
                              >
                                {busyCancelId === run.id ? (
                                  <Loader2 className="w-3 h-3 animate-spin mr-1" aria-hidden="true" />
                                ) : (
                                  <XCircle className="w-3 h-3 mr-1" aria-hidden="true" />
                                )}
                                Cancel
                              </Button>
                            )}
                            <Link href={`/knowledge-bases/${run.kb_id}?tab=eval`}>
                              <Button
                                size="sm"
                                variant="ghost"
                                className="h-7 px-2 text-xs rounded-lg cursor-pointer"
                              >
                                Details
                                <ExternalLink className="w-3 h-3 ml-1" aria-hidden="true" />
                              </Button>
                            </Link>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {totalRuns > PAGE_SIZE && (
            <div className="flex items-center justify-between border-t border-border px-4 py-3 text-xs text-muted-foreground">
              <span>
                Showing {offset + 1}-{Math.min(offset + (overview?.runs.length ?? 0), totalRuns)} of{" "}
                {totalRuns} runs
              </span>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={offset === 0}
                  onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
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
                  disabled={offset + PAGE_SIZE >= totalRuns}
                  onClick={() => setOffset(offset + PAGE_SIZE)}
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

      <Dialog open={pickKbOpen} onOpenChange={setPickKbOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Select Knowledge Base</DialogTitle>
            <DialogDescription>
              Choose which Knowledge Base to evaluate with Eval Studio.
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-2">
            <Label htmlFor="eval-hub-pick-kb" className="text-xs font-medium">
              Knowledge Base
            </Label>
            <SelectField
              id="eval-hub-pick-kb"
              value={pickedKbId}
              onValueChange={setPickedKbId}
              options={kbsWithDatasets.map((kb) => ({
                value: kb.kb_id,
                label: `${kb.kb_name} (${kb.dataset_count} datasets, ${kb.case_count} cases)`,
              }))}
            />
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setPickKbOpen(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={!pickedKbId || loadingLauncher}
              onClick={() => void openLauncherForKb(pickedKbId)}
            >
              {loadingLauncher && <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" aria-hidden="true" />}
              Continue
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {launcherState && (
        <EvalRunLauncherModal
          open={launcherState !== null}
          onOpenChange={(open) => !open && setLauncherState(null)}
          kb={launcherState.kb}
          datasets={launcherState.datasets}
          runs={launcherState.runs}
          chatConnections={launcherState.chatConnections}
          onLaunched={async (run) => {
            setFeedback({ type: "success", message: `Queued evaluation run "${run.name}".` });
            setLauncherState(null);
            await loadOverview(true);
          }}
        />
      )}

      <EvalCompareModal
        open={compareOpen}
        onOpenChange={setCompareOpen}
        workspaceId={activeWorkspaceId}
        scorecards={overview?.kb_scorecards || []}
      />
    </PageShell>
  );
}
