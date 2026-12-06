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
import { StatusBanner } from "@/components/layout/page-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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

function statusBadgeClass(status: EvalRunStatus): string {
  if (status === "completed") return "bg-green-soft text-green border-green/30";
  if (status === "failed") return "bg-destructive/10 text-destructive border-destructive/30";
  if (status === "cancelled" || status === "queued" || status === "running") {
    return "bg-gold-soft text-gold border-gold/30";
  }
  return "";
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
      <div className="py-12 flex items-center justify-center gap-2 text-xs text-muted-foreground">
        <Loader2 className="w-4 h-4 animate-spin text-primary" aria-hidden="true" />
        Loading Eval Studio...
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {errorMsg && <StatusBanner variant="error">{errorMsg}</StatusBanner>}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant={subView === "studio" ? "default" : "outline"}
            onClick={() => setSubView("studio")}
            className="h-8 text-xs rounded-xl cursor-pointer"
          >
            <FlaskConical className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
            Datasets &amp; Runs
          </Button>
          <Button
            type="button"
            size="sm"
            variant={subView === "compare" ? "default" : "outline"}
            onClick={() => setSubView("compare")}
            className="h-8 text-xs rounded-xl cursor-pointer"
          >
            <GitCompare className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
            A/B Compare
          </Button>
        </div>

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
              className="h-8 text-xs rounded-xl cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5 mr-1" aria-hidden="true" />
              New Dataset
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={datasets.length === 0}
              onClick={() => setLauncherOpen(true)}
              className="h-8 text-xs rounded-xl cursor-pointer"
            >
              <Play className="w-3.5 h-3.5 mr-1" aria-hidden="true" />
              Run Evaluation
            </Button>
          </div>
        )}
      </div>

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
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-5 space-y-4 min-w-0">
            <Card className="rounded-2xl border-border bg-card">
              <CardHeader className="pb-2.5 flex flex-row items-center justify-between gap-2">
                <CardTitle className="text-sm">Evaluation Datasets ({datasets.length})</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                {datasets.length === 0 ? (
                  <p className="text-xs text-muted-foreground py-4 text-center">
                    No datasets yet. Create a golden Q&amp;A dataset or save turns from Playground.
                  </p>
                ) : (
                  datasets.map((ds) => {
                    const isSelected = ds.id === selectedDatasetId;
                    return (
                      <div
                        key={ds.id}
                        className={`rounded-xl border p-2.5 transition-colors ${
                          isSelected
                            ? "border-primary/50 bg-primary/5"
                            : "border-border/80 bg-muted/10 hover:bg-muted/25"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => setSelectedDatasetId(ds.id)}
                            className="text-left min-w-0 flex-1 cursor-pointer"
                          >
                            <p className="text-xs font-semibold text-foreground truncate">
                              {ds.name}
                            </p>
                            {ds.description && (
                              <p className="text-[11px] text-muted-foreground truncate mt-0.5">
                                {ds.description}
                              </p>
                            )}
                          </button>
                          <div className="flex items-center gap-1 shrink-0">
                            <Badge variant="outline" className="text-[10px] font-mono">
                              {ds.case_count} cases
                            </Badge>
                            {canEdit && (
                              <>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  aria-label={`Edit dataset ${ds.name}`}
                                  onClick={() => {
                                    setEditingDataset(ds);
                                    setEditingCase(null);
                                    setDatasetModalMode("dataset");
                                    setDatasetModalOpen(true);
                                  }}
                                  className="h-7 w-7 p-0 cursor-pointer"
                                >
                                  <Pencil className="w-3 h-3" aria-hidden="true" />
                                </Button>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  aria-label={`Delete dataset ${ds.name}`}
                                  onClick={() => void handleDeleteDataset(ds.id)}
                                  className="h-7 w-7 p-0 text-destructive hover:bg-destructive/10 cursor-pointer"
                                >
                                  <Trash2 className="w-3 h-3" aria-hidden="true" />
                                </Button>
                              </>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </CardContent>
            </Card>

            {selectedDataset && (
              <Card className="rounded-2xl border-border bg-card">
                <CardHeader className="pb-2.5 flex flex-wrap items-center justify-between gap-2">
                  <CardTitle className="text-sm truncate">
                    Cases: {selectedDataset.name}
                  </CardTitle>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {canEdit && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setEditingDataset(null);
                          setEditingCase(null);
                          setDatasetModalMode("case");
                          setDatasetModalOpen(true);
                        }}
                        className="h-7 px-2 text-[11px] rounded-lg cursor-pointer"
                      >
                        <FilePlus className="w-3 h-3 mr-1" aria-hidden="true" />
                        Add / Import
                      </Button>
                    )}
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={cases.length === 0}
                      onClick={() => void handleExportDataset("jsonl")}
                      className="h-7 px-2 text-[11px] rounded-lg cursor-pointer"
                    >
                      <Download className="w-3 h-3 mr-1" aria-hidden="true" />
                      JSONL
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={cases.length === 0}
                      onClick={() => void handleExportDataset("csv")}
                      className="h-7 px-2 text-[11px] rounded-lg cursor-pointer"
                    >
                      CSV
                    </Button>
                  </div>
                </CardHeader>
                <CardContent className="space-y-2 max-h-96 overflow-y-auto custom-scrollbar">
                  {loadingCases ? (
                    <div className="py-6 flex items-center justify-center gap-2 text-xs text-muted-foreground">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-primary" />
                      Loading cases...
                    </div>
                  ) : cases.length === 0 ? (
                    <p className="text-xs text-muted-foreground py-4 text-center">
                      No cases in this dataset yet.
                    </p>
                  ) : (
                    cases.map((item) => (
                      <div
                        key={item.id}
                        className="rounded-xl border border-border/70 bg-muted/10 p-2.5 space-y-1.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <p className="text-xs font-medium text-foreground min-w-0 flex-1">
                            {item.question}
                          </p>
                          {canEdit && (
                            <div className="flex items-center gap-1 shrink-0">
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                aria-label="Edit case"
                                onClick={() => {
                                  setEditingDataset(null);
                                  setEditingCase(item);
                                  setDatasetModalMode("case");
                                  setDatasetModalOpen(true);
                                }}
                                className="h-6 w-6 p-0 cursor-pointer"
                              >
                                <Pencil className="w-3 h-3" aria-hidden="true" />
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                aria-label="Delete case"
                                onClick={() => void handleDeleteCase(item.id)}
                                className="h-6 w-6 p-0 text-destructive hover:bg-destructive/10 cursor-pointer"
                              >
                                <Trash2 className="w-3 h-3" aria-hidden="true" />
                              </Button>
                            </div>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-1 text-[10px]">
                          {item.expect_abstention && (
                            <Badge variant="outline" className="bg-gold-soft text-gold border-gold/30">
                              Expect Abstention
                            </Badge>
                          )}
                          {item.expected_document_ids.length > 0 && (
                            <Badge variant="outline" className="font-mono">
                              {item.expected_document_ids.length} doc(s)
                            </Badge>
                          )}
                          {item.expected_pages.length > 0 && (
                            <Badge variant="outline" className="font-mono">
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
                    ))
                  )}
                </CardContent>
              </Card>
            )}
          </div>

          <div className="lg:col-span-7 space-y-4 min-w-0">
            <Card className="rounded-2xl border-border bg-card">
              <CardHeader className="pb-2.5">
                <CardTitle className="text-sm">Evaluation Runs ({runs.length})</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 max-h-80 overflow-y-auto custom-scrollbar">
                {runs.length === 0 ? (
                  <p className="text-xs text-muted-foreground py-6 text-center">
                    Launch an evaluation run to measure retrieval accuracy, abstention, and LLM
                    faithfulness.
                  </p>
                ) : (
                  runs.map((run) => {
                    const isSelected = run.id === selectedRunId;
                    const isActive = ACTIVE_RUN_STATUSES.has(run.status);
                    const pct =
                      run.total_cases > 0
                        ? Math.round((run.completed_cases / run.total_cases) * 100)
                        : 0;

                    return (
                      <div
                        key={run.id}
                        className={`rounded-xl border p-3 transition-colors space-y-2 ${
                          isSelected
                            ? "border-primary/50 bg-primary/5"
                            : "border-border/80 bg-muted/10 hover:bg-muted/25"
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => setSelectedRunId(run.id)}
                            className="text-left min-w-0 flex-1 cursor-pointer"
                          >
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-xs font-semibold text-foreground truncate">
                                {run.name}
                              </span>
                              <Badge
                                variant="outline"
                                className={`text-[10px] ${statusBadgeClass(run.status)}`}
                              >
                                {isActive && (
                                  <Loader2 className="w-3 h-3 mr-1 animate-spin" aria-hidden="true" />
                                )}
                                {run.status}
                              </Badge>
                              <Badge variant="outline" className="text-[10px] font-mono">
                                {run.mode}
                              </Badge>
                            </div>
                            <p className="text-[11px] text-muted-foreground mt-0.5 truncate">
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
                              size="sm"
                              variant="outline"
                              onClick={() => void handleCancelRun(run.id)}
                              className="h-7 px-2 text-[11px] rounded-lg text-destructive cursor-pointer"
                            >
                              <Square className="w-3 h-3 mr-1" aria-hidden="true" />
                              Cancel
                            </Button>
                          )}
                        </div>

                        {isActive && (
                          <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
                            <div
                              className="h-full bg-primary transition-[width] duration-300"
                              style={{ width: `${Math.max(4, pct)}%` }}
                            />
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </CardContent>
            </Card>

            {activeRun && (
              <Card className="rounded-2xl border-border bg-card">
                <CardHeader className="pb-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                  <div>
                    <CardTitle className="text-sm">{activeRun.name}</CardTitle>
                    <p className="text-[11px] text-muted-foreground">
                      Index v{activeRun.index_version} &middot; p50{" "}
                      {activeRun.aggregate_metrics?.p50_latency_ms ?? 0}ms &middot; p95{" "}
                      {activeRun.aggregate_metrics?.p95_latency_ms ?? 0}ms
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {(["all", "failures", "abstained"] as const).map((f) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => setResultsFilter(f)}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border cursor-pointer ${
                          resultsFilter === f
                            ? "bg-primary text-primary-foreground border-primary"
                            : "bg-muted/40 text-muted-foreground border-border hover:text-foreground"
                        }`}
                      >
                        {f === "all" ? "All" : f === "failures" ? "Failures" : "Abstained"}
                      </button>
                    ))}
                  </div>
                </CardHeader>
                <CardContent className="space-y-3">
                  {activeRun.error_message && (
                    <StatusBanner variant="error">{activeRun.error_message}</StatusBanner>
                  )}

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                    <div className="rounded-xl border border-border/80 bg-muted/15 p-2.5">
                      <p className="text-[10px] text-muted-foreground">Recall@K</p>
                      <p className="text-sm font-mono font-semibold text-foreground">
                        {formatMetricPercent(activeRun.aggregate_metrics?.recall_at_k)}
                      </p>
                    </div>
                    <div className="rounded-xl border border-border/80 bg-muted/15 p-2.5">
                      <p className="text-[10px] text-muted-foreground">MRR / NDCG</p>
                      <p className="text-sm font-mono font-semibold text-foreground">
                        {formatMetricPercent(activeRun.aggregate_metrics?.mrr)} /{" "}
                        {formatMetricPercent(activeRun.aggregate_metrics?.ndcg)}
                      </p>
                    </div>
                    <div className="rounded-xl border border-border/80 bg-muted/15 p-2.5">
                      <p className="text-[10px] text-muted-foreground">Abstention Acc</p>
                      <p className="text-sm font-mono font-semibold text-foreground">
                        {formatMetricPercent(activeRun.aggregate_metrics?.abstention_accuracy)}
                      </p>
                    </div>
                    <div className="rounded-xl border border-border/80 bg-muted/15 p-2.5">
                      <p className="text-[10px] text-muted-foreground">Faith / Correctness</p>
                      <p className="text-sm font-mono font-semibold text-foreground">
                        {formatMetricPercent(activeRun.aggregate_metrics?.faithfulness)} /{" "}
                        {formatMetricPercent(activeRun.aggregate_metrics?.answer_correctness)}
                      </p>
                    </div>
                  </div>

                  {loadingRunDetail ? (
                    <div className="py-6 flex items-center justify-center gap-2 text-xs text-muted-foreground">
                      <Loader2 className="w-4 h-4 animate-spin text-primary" />
                      Loading case results...
                    </div>
                  ) : runResults.length === 0 ? (
                    <p className="text-xs text-muted-foreground py-4 text-center">
                      No per-case results recorded for this filter yet.
                    </p>
                  ) : (
                    <div className="space-y-2 max-h-96 overflow-y-auto custom-scrollbar">
                      {runResults.map((res) => (
                        <div
                          key={res.id}
                          className="rounded-xl border border-border/70 bg-muted/10 p-3 space-y-1.5 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="font-medium text-foreground min-w-0 flex-1">
                              {res.question}
                            </p>
                            <span className="font-mono text-[10px] text-muted-foreground shrink-0">
                              {res.latency_ms}ms &middot; {res.retrieved_chunks.length} chunks
                            </span>
                          </div>
                          {res.generated_answer && (
                            <p className="text-[11px] text-muted-foreground line-clamp-3">
                              {res.generated_answer}
                            </p>
                          )}
                          {res.error_message && (
                            <p className="text-[11px] text-destructive">{res.error_message}</p>
                          )}
                          <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
                            <Badge variant="outline">
                              Recall {formatMetricPercent(res.recall_at_k)}
                            </Badge>
                            <Badge variant="outline">MRR {formatMetricPercent(res.mrr)}</Badge>
                            {res.citation_hit !== null && (
                              <Badge
                                variant="outline"
                                className={
                                  res.citation_hit
                                    ? "bg-green-soft text-green border-green/30"
                                    : "bg-destructive/10 text-destructive border-destructive/30"
                                }
                              >
                                Cite {res.citation_hit ? "Hit" : "Miss"}
                              </Badge>
                            )}
                            {res.abstention_correct !== null && (
                              <Badge
                                variant="outline"
                                className={
                                  res.abstention_correct
                                    ? "bg-green-soft text-green border-green/30"
                                    : "bg-destructive/10 text-destructive border-destructive/30"
                                }
                              >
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
                  )}
                </CardContent>
              </Card>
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
