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
  DataTableShell,
  MetricStrip,
  MetricStripItem,
  PageHeader,
  PageShell,
  ReadOnlyNotice,
  StatusBanner,
} from "@/components/layout/page-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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

function runStatusVariant(
  status: EvalHubRunItem["status"]
): "success" | "info" | "warning" | "destructive" | "secondary" {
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
      return "secondary";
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
        message:
          err instanceof ApiError ? err.message : "Failed to load Knowledge Base eval config.",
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
              className="cursor-pointer"
            >
              <GitCompare aria-hidden="true" />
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
                className="cursor-pointer"
              >
                {loadingLauncher ? (
                  <Loader2 className="animate-spin" aria-hidden="true" />
                ) : (
                  <Play aria-hidden="true" />
                )}
                Launch Eval Run
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={() => void loadOverview(false)}
              className="cursor-pointer"
            >
              <RefreshCw className={loading ? "animate-spin" : undefined} aria-hidden="true" />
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

      <MetricStrip columns={4}>
        <MetricStripItem
          label="KBs Evaluated"
          value={`${overview?.kpis.evaluated_kbs ?? 0} / ${overview?.kpis.total_kbs ?? 0}`}
          subtext={`${overview?.datasets.length ?? 0} datasets workspace-wide`}
          icon={<FlaskConical className="size-3.5" aria-hidden="true" />}
        />
        <MetricStripItem
          label="Active Runs"
          value={(overview?.kpis.active_runs ?? 0).toLocaleString()}
          subtext="Queued or running now"
          icon={<Activity className="size-3.5" aria-hidden="true" />}
        />
        <MetricStripItem
          label="Avg Faithfulness"
          value={formatMetricPercent(overview?.kpis.avg_faithfulness)}
          subtext="Full-RAG evaluated KBs"
          icon={<ShieldCheck className="size-3.5" aria-hidden="true" />}
        />
        <MetricStripItem
          label="Avg Recall@K"
          value={formatMetricPercent(overview?.kpis.avg_recall_at_k)}
          subtext="Latest run per KB"
          icon={<Target className="size-3.5" aria-hidden="true" />}
        />
      </MetricStrip>

      <KbScorecardTable
        scorecards={overview?.kb_scorecards || []}
        canEdit={canEdit}
        onLaunchForKb={(id) => void openLauncherForKb(id)}
      />

      <DataTableShell
        header={
          <>
            <div>
              <h2 className="text-xs font-semibold text-foreground">Workspace Eval Runs</h2>
              <p className="text-[11px] text-muted-foreground">
                Filter and manage evaluation runs across all Knowledge Bases.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="w-40">
                <SelectField
                  ariaLabel="Filter runs by Knowledge Base"
                  size="sm"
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
              </div>
              <div className="w-36">
                <SelectField
                  ariaLabel="Filter runs by status"
                  size="sm"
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
              </div>
              <div className="w-36">
                <SelectField
                  ariaLabel="Filter runs by mode"
                  size="sm"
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
            </div>
          </>
        }
        loading={loading && !overview}
        loadingState={
          <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
            <Loader2 className="size-4 animate-spin text-primary" aria-hidden="true" />
            Loading workspace evaluations…
          </div>
        }
        empty={!loading && (overview?.runs || []).length === 0}
        emptyState={
          <p className="text-xs text-muted-foreground">
            No evaluation runs match the active filters.
          </p>
        }
        footer={
          totalRuns > PAGE_SIZE ? (
            <>
              <span className="tabular-nums">
                Showing {offset + 1}-{Math.min(offset + (overview?.runs.length ?? 0), totalRuns)} of{" "}
                {totalRuns} runs
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  size="xs"
                  variant="outline"
                  disabled={offset === 0}
                  onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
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
                  disabled={offset + PAGE_SIZE >= totalRuns}
                  onClick={() => setOffset(offset + PAGE_SIZE)}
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
        <table className="w-full min-w-[740px] border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-border bg-muted/30 text-[11px] font-medium text-muted-foreground">
              <th scope="col" className="px-4 py-2.5 font-medium">
                Run
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                Knowledge Base
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                Mode
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                Status
              </th>
              <th scope="col" className="px-4 py-2.5 text-right font-medium">
                Recall@K
              </th>
              <th scope="col" className="px-4 py-2.5 text-right font-medium">
                Faithfulness
              </th>
              <th scope="col" className="px-4 py-2.5 text-right font-medium">
                Actions
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {(overview?.runs || []).map((run) => {
              const isActive = run.status === "queued" || run.status === "running";
              const pct =
                run.total_cases > 0 ? Math.round((run.completed_cases / run.total_cases) * 100) : 0;
              return (
                <tr key={run.id} className="transition-colors hover:bg-muted/40">
                  <td className="px-4 py-3 align-middle">
                    <p className="font-medium text-foreground">{run.name}</p>
                    <p className="text-[11px] text-muted-foreground tabular-nums">
                      {run.dataset_name || "Dataset"} &middot; {run.completed_cases}/
                      {run.total_cases} cases
                    </p>
                  </td>
                  <td className="px-4 py-3 align-middle text-foreground">{run.kb_name}</td>
                  <td className="px-4 py-3 align-middle whitespace-nowrap">
                    <Badge variant="outline">
                      {run.mode === "retrieval_only" ? "Retrieval Only" : "Full RAG"}
                    </Badge>
                  </td>
                  <td className="px-4 py-3 align-middle whitespace-nowrap">
                    <div className="flex items-center gap-2">
                      <Badge variant={runStatusVariant(run.status)} className="capitalize">
                        {run.status}
                      </Badge>
                      {isActive && (
                        <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                          {pct}%
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-right align-middle font-mono tabular-nums">
                    {formatMetricPercent(run.aggregate_metrics?.recall_at_k)}
                  </td>
                  <td className="px-4 py-3 text-right align-middle font-mono tabular-nums">
                    {run.mode === "retrieval_only"
                      ? "--"
                      : formatMetricPercent(run.aggregate_metrics?.faithfulness)}
                  </td>
                  <td className="px-4 py-3 text-right align-middle whitespace-nowrap">
                    <div className="inline-flex items-center gap-1.5">
                      {canEdit && isActive && (
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={busyCancelId === run.id}
                          onClick={() => void handleCancelRun(run)}
                          className="cursor-pointer"
                        >
                          {busyCancelId === run.id ? (
                            <Loader2 className="animate-spin" aria-hidden="true" />
                          ) : (
                            <XCircle aria-hidden="true" />
                          )}
                          Cancel
                        </Button>
                      )}
                      <Button
                        size="xs"
                        variant="ghost"
                        render={<Link href={`/knowledge-bases/${run.kb_id}?tab=eval`} />}
                      >
                        <span>Details</span>
                        <ExternalLink aria-hidden="true" />
                      </Button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </DataTableShell>

      <Dialog open={pickKbOpen} onOpenChange={setPickKbOpen}>
        <DialogContent className="flex flex-col gap-0 overflow-hidden p-0 sm:max-w-md">
          <DialogHeader className="border-b border-border px-5 py-4">
            <DialogTitle>Select Knowledge Base</DialogTitle>
            <DialogDescription>
              Choose which Knowledge Base to evaluate with Eval Studio.
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-2 px-5 py-4">
            <Label htmlFor="eval-hub-pick-kb" className="text-xs font-medium">
              Knowledge Base
            </Label>
            <SelectField
              id="eval-hub-pick-kb"
              size="sm"
              value={pickedKbId}
              onValueChange={setPickedKbId}
              options={kbsWithDatasets.map((kb) => ({
                value: kb.kb_id,
                label: `${kb.kb_name} (${kb.dataset_count} datasets, ${kb.case_count} cases)`,
              }))}
            />
          </DialogBody>
          <DialogFooter className="mx-0 mb-0 px-5 py-3.5">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setPickKbOpen(false)}
              className="cursor-pointer"
            >
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={!pickedKbId || loadingLauncher}
              onClick={() => void openLauncherForKb(pickedKbId)}
              className="cursor-pointer"
            >
              {loadingLauncher && <Loader2 className="animate-spin" aria-hidden="true" />}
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
