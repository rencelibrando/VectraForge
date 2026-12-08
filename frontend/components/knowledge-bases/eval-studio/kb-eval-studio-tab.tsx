"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Download,
  FilePlus,
  FlaskConical,
  GitCompare,
  Loader2,
  Pencil,
  Play,
  Plus,
  Square,
  Trash2,
} from "lucide-react";
import {
  DataTableShell,
  FilterToolbar,
  MetricStrip,
  MetricStripItem,
  StatusBanner,
} from "@/components/layout/page-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SegmentedControlField } from "@/components/ui/segmented-control";
import { apiFetch, apiFetchRaw, ApiError } from "@/lib/api-client";
import { formatMetricPercent } from "@/lib/eval-studio";
import type {
  EvalCase,
  EvalCaseResult,
  EvalDataset,
  EvalRun,
  EvalRunStatus,
  KBDocument,
  KnowledgeBase,
  LLMConnection,
} from "@/types/rag-contracts";
import { EvalCompareView } from "./eval-compare-view";
import { EvalDatasetModal } from "./eval-dataset-modal";
import { EvalRunLauncherModal } from "./eval-run-launcher-modal";

interface KbEvalStudioTabProps {
  kb: KnowledgeBase;
  documents: KBDocument[];
  chatConnections: LLMConnection[];
  canEdit: boolean;
}

const ACTIVE_RUN_STATUSES = new Set<EvalRunStatus>(["queued", "running"]);

const SUBVIEW_OPTIONS = [
  {
    value: "studio" as const,
    label: (
      <span className="inline-flex items-center gap-1.5">
        <FlaskConical className="size-3.5" aria-hidden="true" />
        Datasets &amp; Runs
      </span>
    ),
  },
  {
    value: "compare" as const,
    label: (
      <span className="inline-flex items-center gap-1.5">
        <GitCompare className="size-3.5" aria-hidden="true" />
        A/B Compare
      </span>
    ),
  },
];

const RESULTS_FILTER_OPTIONS = [
  { value: "all" as const, label: "All" },
  { value: "failures" as const, label: "Failures" },
  { value: "abstained" as const, label: "Abstained" },
];

function runStatusVariant(status: EvalRunStatus): "success" | "destructive" | "warning" | "outline" {
  if (status === "completed") return "success";
  if (status === "failed") return "destructive";
  if (status === "cancelled" || status === "queued" || status === "running") return "warning";
  return "outline";
}

export function KbEvalStudioTab({
  kb,
  documents,
  chatConnections,
  canEdit,
}: KbEvalStudioTabProps) {
  const [subView, setSubView] = useState<"studio" | "compare">("studio");
  const [datasets, setDatasets] = useState<EvalDataset[]>([]);
  const [selectedDatasetId, setSelectedDatasetId] = useState<string>("");
  const [cases, setCases] = useState<EvalCase[]>([]);
  const [runs, setRuns] = useState<EvalRun[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string>("");
  const [runDetail, setRunDetail] = useState<EvalRun | null>(null);
  const [runResults, setRunResults] = useState<EvalCaseResult[]>([]);
  const [resultsFilter, setResultsFilter] = useState<"all" | "failures" | "abstained">("all");

  const [compareRunAId, setCompareRunAId] = useState<string>("");
  const [compareRunBId, setCompareRunBId] = useState<string>("");

  const [loadingStudio, setLoadingStudio] = useState(true);
  const [loadedCasesDatasetId, setLoadedCasesDatasetId] = useState<string>("");
  const [loadedRunDetailKey, setLoadedRunDetailKey] = useState<string>("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [datasetModalOpen, setDatasetModalOpen] = useState(false);
  const [datasetModalMode, setDatasetModalMode] = useState<"dataset" | "case" | "import">(
    "dataset"
  );
  const [editingDataset, setEditingDataset] = useState<EvalDataset | null>(null);
  const [editingCase, setEditingCase] = useState<EvalCase | null>(null);
  const [launcherOpen, setLauncherOpen] = useState(false);

  const fetchStudioLists = useCallback(async (): Promise<{
    datasets: EvalDataset[];
    runs: EvalRun[];
  }> => {
    const [dsRes, runsRes] = await Promise.all([
      apiFetch<{ datasets: EvalDataset[] }>(`/api/kbs/${kb.id}/eval-datasets`),
      apiFetch<{ runs: EvalRun[] }>(`/api/kbs/${kb.id}/eval-runs`),
    ]);
    return {
      datasets: dsRes.datasets || [],
      runs: runsRes.runs || [],
    };
  }, [kb.id]);

  const applyStudioLists = useCallback(
    (nextDatasets: EvalDataset[], nextRuns: EvalRun[]) => {
      setDatasets(nextDatasets);
      setRuns(nextRuns);
      setSelectedDatasetId((prev) =>
        prev && nextDatasets.some((d) => d.id === prev) ? prev : nextDatasets[0]?.id || ""
      );
      setSelectedRunId((prev) =>
        prev && nextRuns.some((r) => r.id === prev) ? prev : nextRuns[0]?.id || ""
      );

      const finished = nextRuns.filter(
        (r) => r.status === "completed" || r.status === "cancelled"
      );
      if (finished.length >= 2) {
        setCompareRunBId((prev) =>
          prev && finished.some((r) => r.id === prev) ? prev : finished[0].id
        );
        setCompareRunAId((prev) =>
          prev && finished.some((r) => r.id === prev) ? prev : finished[1].id
        );
      }
    },
    []
  );

  const loadStudioLists = useCallback(async () => {
    try {
      const { datasets: nextDatasets, runs: nextRuns } = await fetchStudioLists();
      applyStudioLists(nextDatasets, nextRuns);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError || err instanceof Error
          ? err.message
          : "Failed to load Eval Studio data."
      );
    } finally {
      setLoadingStudio(false);
    }
  }, [applyStudioLists, fetchStudioLists]);

  const loadDatasetCases = useCallback(
    async (datasetId: string) => {
      if (!datasetId) {
        setCases([]);
        return;
      }
      try {
        const res = await apiFetch<{ cases: EvalCase[] }>(
          `/api/kbs/${kb.id}/eval-datasets/${datasetId}`
        );
        setCases(res.cases || []);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : "Failed to load dataset cases.");
      } finally {
        setLoadedCasesDatasetId(datasetId);
      }
    },
    [kb.id]
  );

  const loadRunDetail = useCallback(
    async (runId: string, filterMode: "all" | "failures" | "abstained") => {
      if (!runId) {
        setRunDetail(null);
        setRunResults([]);
        return;
      }
      const detailKey = `${runId}:${filterMode}`;
      try {
        const res = await apiFetch<{ run: EvalRun; results: EvalCaseResult[] }>(
          `/api/kbs/${kb.id}/eval-runs/${runId}?limit=100&filter=${filterMode}`
        );
        setRunDetail(res.run);
        setRunResults(res.results || []);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : "Failed to load run results.");
      } finally {
        setLoadedRunDetailKey(detailKey);
      }
    },
    [kb.id]
  );

  useEffect(() => {
    let active = true;
    const init = async () => {
      try {
        const { datasets: nextDatasets, runs: nextRuns } = await fetchStudioLists();
        if (active) {
          applyStudioLists(nextDatasets, nextRuns);
        }
      } catch (err) {
        if (active) {
          setErrorMsg(
            err instanceof ApiError || err instanceof Error
              ? err.message
              : "Failed to load Eval Studio data."
          );
        }
      } finally {
        if (active) setLoadingStudio(false);
      }
    };
    void init();
    return () => {
      active = false;
    };
  }, [applyStudioLists, fetchStudioLists]);

  useEffect(() => {
    if (!selectedDatasetId) return;
    let active = true;
    const run = async () => {
      try {
        const res = await apiFetch<{ cases: EvalCase[] }>(
          `/api/kbs/${kb.id}/eval-datasets/${selectedDatasetId}`
        );
        if (active) setCases(res.cases || []);
      } catch (err) {
        if (active) {
          setErrorMsg(err instanceof Error ? err.message : "Failed to load dataset cases.");
        }
      } finally {
        if (active) setLoadedCasesDatasetId(selectedDatasetId);
      }
    };
    void run();
    return () => {
      active = false;
    };
  }, [kb.id, selectedDatasetId]);

  const activeRunDetailKey = selectedRunId ? `${selectedRunId}:${resultsFilter}` : "";

  useEffect(() => {
    if (!activeRunDetailKey) return;
    let active = true;
    const run = async () => {
      try {
        const res = await apiFetch<{ run: EvalRun; results: EvalCaseResult[] }>(
          `/api/kbs/${kb.id}/eval-runs/${selectedRunId}?limit=100&filter=${resultsFilter}`
        );
        if (active) {
          setRunDetail(res.run);
          setRunResults(res.results || []);
        }
      } catch (err) {
        if (active) {
          setErrorMsg(err instanceof Error ? err.message : "Failed to load run results.");
        }
      } finally {
        if (active) setLoadedRunDetailKey(activeRunDetailKey);
      }
    };
    void run();
    return () => {
      active = false;
    };
  }, [activeRunDetailKey, kb.id, resultsFilter, selectedRunId]);

  const loadingCases = Boolean(selectedDatasetId) && loadedCasesDatasetId !== selectedDatasetId;
  const loadingRunDetail = Boolean(activeRunDetailKey) && loadedRunDetailKey !== activeRunDetailKey;

  const hasActiveRuns = useMemo(
    () => runs.some((r) => ACTIVE_RUN_STATUSES.has(r.status)),
    [runs]
  );

  useEffect(() => {
    if (!hasActiveRuns) return;
    const timer = setInterval(() => {
      void loadStudioLists();
      if (selectedRunId) {
        void loadRunDetail(selectedRunId, resultsFilter);
      }
    }, 3000);
    return () => clearInterval(timer);
  }, [hasActiveRuns, loadRunDetail, loadStudioLists, resultsFilter, selectedRunId]);

  const handleExportDataset = async (format: "jsonl" | "csv") => {
    if (!selectedDatasetId) return;
    try {
      const resp = await apiFetchRaw(
        `/api/kbs/${kb.id}/eval-datasets/${selectedDatasetId}/export?format=${format}`
      );
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `eval-dataset-${selectedDatasetId}.${format}`;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to export dataset.");
    }
  };

  const handleDeleteDataset = async (datasetId: string) => {
    try {
      await apiFetch(`/api/kbs/${kb.id}/eval-datasets/${datasetId}`, { method: "DELETE" });
      await loadStudioLists();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to delete dataset.");
    }
  };

  const handleDeleteCase = async (caseId: string) => {
    if (!selectedDatasetId) return;
    try {
      await apiFetch(`/api/kbs/${kb.id}/eval-datasets/${selectedDatasetId}/cases/${caseId}`, {
        method: "DELETE",
      });
      await Promise.all([loadDatasetCases(selectedDatasetId), loadStudioLists()]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to delete case.");
    }
  };

  const handleCancelRun = async (runId: string) => {
    try {
      await apiFetch(`/api/kbs/${kb.id}/eval-runs/${runId}/cancel`, { method: "POST" });
      await loadStudioLists();
      if (selectedRunId === runId) {
        await loadRunDetail(runId, resultsFilter);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to cancel run.");
    }
  };

  const selectedDataset = datasets.find((d) => d.id === selectedDatasetId) || null;
  const activeRun = runDetail || runs.find((r) => r.id === selectedRunId) || null;

  if (loadingStudio) {
    return (
      <div className="flex items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
        <Loader2 className="size-4 animate-spin text-primary" aria-hidden="true" />
        Loading Eval Studio…
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {errorMsg && <StatusBanner variant="error">{errorMsg}</StatusBanner>}

      <FilterToolbar>
        <SegmentedControlField
          ariaLabel="Evaluation Studio view"
          value={subView}
          onValueChange={setSubView}
          options={SUBVIEW_OPTIONS}
        />

        {canEdit && (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setEditingDataset(null);
                setEditingCase(null);
                setDatasetModalMode("dataset");
                setDatasetModalOpen(true);
              }}
              className="cursor-pointer"
            >
              <Plus aria-hidden="true" />
              New Dataset
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={datasets.length === 0}
              onClick={() => setLauncherOpen(true)}
              className="cursor-pointer"
            >
              <Play aria-hidden="true" />
              Run Evaluation
            </Button>
          </div>
        )}
      </FilterToolbar>

      {subView === "compare" ? (
        <EvalCompareView
          kbId={kb.id}
          runs={runs}
          runAId={compareRunAId}
          runBId={compareRunBId}
          onRunAIdChange={setCompareRunAId}
          onRunBIdChange={setCompareRunBId}
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="min-w-0 space-y-4 lg:col-span-5">
            <DataTableShell
              header={
                <span className="text-xs font-semibold text-foreground tabular-nums">
                  Evaluation Datasets ({datasets.length})
                </span>
              }
              empty={datasets.length === 0}
              emptyState={
                <p className="text-xs text-muted-foreground">
                  No datasets yet. Create a golden Q&amp;A dataset or save turns from Playground.
                </p>
              }
            >
              <div className="divide-y divide-border">
                {datasets.map((ds) => {
                  const isSelected = ds.id === selectedDatasetId;
                  return (
                    <div
                      key={ds.id}
                      className={`relative flex items-start justify-between gap-2 px-4 py-2.5 transition-colors ${
                        isSelected
                          ? "bg-muted/50 before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-primary"
                          : "hover:bg-muted/30"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedDatasetId(ds.id)}
                        className="min-w-0 flex-1 cursor-pointer text-left"
                      >
                        <p className="truncate text-xs font-semibold text-foreground">{ds.name}</p>
                        {ds.description && (
                          <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                            {ds.description}
                          </p>
                        )}
                      </button>
                      <div className="flex shrink-0 items-center gap-1">
                        <Badge variant="outline" className="font-mono text-[10px] tabular-nums">
                          {ds.case_count} cases
                        </Badge>
                        {canEdit && (
                          <>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              aria-label={`Edit dataset ${ds.name}`}
                              onClick={() => {
                                setEditingDataset(ds);
                                setEditingCase(null);
                                setDatasetModalMode("dataset");
                                setDatasetModalOpen(true);
                              }}
                              className="cursor-pointer"
                            >
                              <Pencil aria-hidden="true" />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              aria-label={`Delete dataset ${ds.name}`}
                              onClick={() => void handleDeleteDataset(ds.id)}
                              className="cursor-pointer text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                            >
                              <Trash2 aria-hidden="true" />
                            </Button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </DataTableShell>

            {selectedDataset && (
              <DataTableShell
                header={
                  <>
                    <span className="truncate text-xs font-semibold text-foreground">
                      Cases: {selectedDataset.name}
                    </span>
                    <div className="flex flex-wrap items-center gap-1">
                      {canEdit && (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          onClick={() => {
                            setEditingDataset(null);
                            setEditingCase(null);
                            setDatasetModalMode("case");
                            setDatasetModalOpen(true);
                          }}
                          className="cursor-pointer"
                        >
                          <FilePlus aria-hidden="true" />
                          Add / Import
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={cases.length === 0}
                        onClick={() => void handleExportDataset("jsonl")}
                        className="cursor-pointer"
                      >
                        <Download aria-hidden="true" />
                        JSONL
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={cases.length === 0}
                        onClick={() => void handleExportDataset("csv")}
                        className="cursor-pointer"
                      >
                        CSV
                      </Button>
                    </div>
                  </>
                }
                loading={loadingCases}
                loadingState={
                  <div className="flex items-center justify-center gap-2 py-4 text-xs text-muted-foreground">
                    <Loader2 className="size-3.5 animate-spin text-primary" aria-hidden="true" />
                    Loading cases…
                  </div>
                }
                empty={!loadingCases && cases.length === 0}
                emptyState={
                  <p className="text-xs text-muted-foreground">No cases in this dataset yet.</p>
                }
                bodyClassName="max-h-96 overflow-y-auto"
              >
                <div className="divide-y divide-border">
                  {cases.map((item) => (
                    <div key={item.id} className="space-y-1.5 px-4 py-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <p className="min-w-0 flex-1 text-xs font-medium text-foreground">
                          {item.question}
                        </p>
                        {canEdit && (
                          <div className="flex shrink-0 items-center gap-0.5">
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              aria-label="Edit case"
                              onClick={() => {
                                setEditingDataset(null);
                                setEditingCase(item);
                                setDatasetModalMode("case");
                                setDatasetModalOpen(true);
                              }}
                              className="cursor-pointer"
                            >
                              <Pencil aria-hidden="true" />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              aria-label="Delete case"
                              onClick={() => void handleDeleteCase(item.id)}
                              className="cursor-pointer text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                            >
                              <Trash2 aria-hidden="true" />
                            </Button>
                          </div>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1 text-[10px]">
                        {item.expect_abstention && (
                          <Badge variant="warning">Expect Abstention</Badge>
                        )}
                        {item.expected_document_ids.length > 0 && (
                          <Badge variant="outline" className="font-mono tabular-nums">
                            {item.expected_document_ids.length} doc(s)
                          </Badge>
                        )}
                        {item.expected_pages.length > 0 && (
                          <Badge variant="outline" className="font-mono tabular-nums">
                            p.{item.expected_pages.join(",")}
                          </Badge>
                        )}
                        {item.tags.map((t) => (
                          <Badge key={t} variant="secondary">
                            {t}
                          </Badge>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </DataTableShell>
            )}
          </div>

          <div className="min-w-0 space-y-4 lg:col-span-7">
            <DataTableShell
              header={
                <span className="text-xs font-semibold text-foreground tabular-nums">
                  Evaluation Runs ({runs.length})
                </span>
              }
              empty={runs.length === 0}
              emptyState={
                <p className="text-xs text-muted-foreground">
                  Launch an evaluation run to measure retrieval accuracy, abstention, and LLM
                  faithfulness.
                </p>
              }
              bodyClassName="max-h-72 overflow-y-auto"
            >
              <div className="divide-y divide-border">
                {runs.map((run) => {
                  const isSelected = run.id === selectedRunId;
                  const isActive = ACTIVE_RUN_STATUSES.has(run.status);
                  const pct =
                    run.total_cases > 0
                      ? Math.round((run.completed_cases / run.total_cases) * 100)
                      : 0;

                  return (
                    <div
                      key={run.id}
                      className={`relative space-y-2 px-4 py-3 transition-colors ${
                        isSelected
                          ? "bg-muted/50 before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-primary"
                          : "hover:bg-muted/30"
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => setSelectedRunId(run.id)}
                          className="min-w-0 flex-1 cursor-pointer text-left"
                        >
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-xs font-semibold text-foreground">
                              {run.name}
                            </span>
                            <Badge variant={runStatusVariant(run.status)}>
                              {isActive && (
                                <Loader2 className="animate-spin" aria-hidden="true" />
                              )}
                              {run.status}
                            </Badge>
                            <Badge variant="outline" className="font-mono text-[10px]">
                              {run.mode}
                            </Badge>
                          </div>
                          <p className="mt-0.5 truncate text-[11px] text-muted-foreground tabular-nums">
                            {run.dataset_name || "Dataset"} &middot; {run.completed_cases}/
                            {run.total_cases} cases &middot; Recall{" "}
                            {formatMetricPercent(run.aggregate_metrics?.recall_at_k)} &middot; MRR{" "}
                            {formatMetricPercent(run.aggregate_metrics?.mrr)}
                            {run.mode === "full_rag" &&
                              ` · Faith ${formatMetricPercent(run.aggregate_metrics?.faithfulness)}`}
                          </p>
                        </button>

                        {isActive && canEdit && (
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            onClick={() => void handleCancelRun(run.id)}
                            className="cursor-pointer text-destructive"
                          >
                            <Square aria-hidden="true" />
                            Cancel
                          </Button>
                        )}
                      </div>

                      {isActive && (
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                          <div
                            className="h-full bg-primary transition-[width] duration-300"
                            style={{ width: `${Math.max(4, pct)}%` }}
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </DataTableShell>

            {activeRun && (
              <div className="space-y-3">
                {activeRun.error_message && (
                  <StatusBanner variant="error">{activeRun.error_message}</StatusBanner>
                )}

                <MetricStrip columns={4}>
                  <MetricStripItem
                    label="Recall@K"
                    value={formatMetricPercent(activeRun.aggregate_metrics?.recall_at_k)}
                    valueClassName="text-base font-mono"
                  />
                  <MetricStripItem
                    label="MRR / NDCG"
                    value={`${formatMetricPercent(activeRun.aggregate_metrics?.mrr)} / ${formatMetricPercent(activeRun.aggregate_metrics?.ndcg)}`}
                    valueClassName="text-base font-mono"
                  />
                  <MetricStripItem
                    label="Abstention Acc"
                    value={formatMetricPercent(activeRun.aggregate_metrics?.abstention_accuracy)}
                    valueClassName="text-base font-mono"
                  />
                  <MetricStripItem
                    label="Faith / Correctness"
                    value={`${formatMetricPercent(activeRun.aggregate_metrics?.faithfulness)} / ${formatMetricPercent(activeRun.aggregate_metrics?.answer_correctness)}`}
                    valueClassName="text-base font-mono"
                  />
                </MetricStrip>

                <DataTableShell
                  header={
                    <>
                      <div className="min-w-0">
                        <h3 className="truncate text-xs font-semibold text-foreground">
                          {activeRun.name}
                        </h3>
                        <p className="text-[11px] text-muted-foreground tabular-nums">
                          Index v{activeRun.index_version} &middot; p50{" "}
                          {activeRun.aggregate_metrics?.p50_latency_ms ?? 0}ms &middot; p95{" "}
                          {activeRun.aggregate_metrics?.p95_latency_ms ?? 0}ms
                        </p>
                      </div>
                      <SegmentedControlField
                        ariaLabel="Filter run case results"
                        size="sm"
                        value={resultsFilter}
                        onValueChange={setResultsFilter}
                        options={RESULTS_FILTER_OPTIONS}
                      />
                    </>
                  }
                  loading={loadingRunDetail}
                  loadingState={
                    <div className="flex items-center justify-center gap-2 py-4 text-xs text-muted-foreground">
                      <Loader2 className="size-4 animate-spin text-primary" aria-hidden="true" />
                      Loading case results…
                    </div>
                  }
                  empty={!loadingRunDetail && runResults.length === 0}
                  emptyState={
                    <p className="text-xs text-muted-foreground">
                      No per-case results recorded for this filter yet.
                    </p>
                  }
                  bodyClassName="max-h-96 overflow-y-auto"
                >
                  <div className="divide-y divide-border">
                    {runResults.map((res) => (
                      <div key={res.id} className="space-y-1.5 px-4 py-3 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="min-w-0 flex-1 font-medium text-foreground">
                            {res.question}
                          </p>
                          <span className="shrink-0 font-mono text-[10px] text-muted-foreground tabular-nums">
                            {res.latency_ms}ms &middot; {res.retrieved_chunks.length} chunks
                          </span>
                        </div>
                        {res.generated_answer && (
                          <p className="line-clamp-3 text-[11px] text-muted-foreground">
                            {res.generated_answer}
                          </p>
                        )}
                        {res.error_message && (
                          <p className="text-[11px] text-destructive">{res.error_message}</p>
                        )}
                        <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] tabular-nums">
                          <Badge variant="outline">
                            Recall {formatMetricPercent(res.recall_at_k)}
                          </Badge>
                          <Badge variant="outline">MRR {formatMetricPercent(res.mrr)}</Badge>
                          {res.citation_hit !== null && (
                            <Badge variant={res.citation_hit ? "success" : "destructive"}>
                              Cite {res.citation_hit ? "Hit" : "Miss"}
                            </Badge>
                          )}
                          {res.abstention_correct !== null && (
                            <Badge variant={res.abstention_correct ? "success" : "destructive"}>
                              Abstain {res.abstention_correct ? "OK" : "Miss"}
                            </Badge>
                          )}
                          {res.faithfulness_score !== null && (
                            <Badge variant="outline">
                              Faith {formatMetricPercent(res.faithfulness_score)}
                            </Badge>
                          )}
                          {res.answer_relevancy_score !== null && (
                            <Badge variant="outline">
                              Rel {formatMetricPercent(res.answer_relevancy_score)}
                            </Badge>
                          )}
                          {res.answer_correctness_score !== null && (
                            <Badge variant="outline">
                              Corr {formatMetricPercent(res.answer_correctness_score)}
                            </Badge>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </DataTableShell>
              </div>
            )}
          </div>
        </div>
      )}

      <EvalDatasetModal
        open={datasetModalOpen}
        onOpenChange={setDatasetModalOpen}
        kbId={kb.id}
        documents={documents}
        editingDataset={editingDataset}
        targetDatasetId={selectedDatasetId || null}
        editingCase={editingCase}
        initialMode={datasetModalMode}
        onCompleted={async (dsId) => {
          await loadStudioLists();
          const targetId = dsId || selectedDatasetId;
          if (targetId) {
            setSelectedDatasetId(targetId);
            await loadDatasetCases(targetId);
          }
        }}
      />

      <EvalRunLauncherModal
        open={launcherOpen}
        onOpenChange={setLauncherOpen}
        kb={kb}
        datasets={datasets}
        runs={runs}
        chatConnections={chatConnections}
        defaultDatasetId={selectedDatasetId || null}
        onLaunched={async (run) => {
          setSelectedRunId(run.id);
          await loadStudioLists();
          await loadRunDetail(run.id, resultsFilter);
        }}
      />
    </div>
  );
}
