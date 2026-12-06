"use client";

import React, { useEffect, useState } from "react";
import { ArrowDownRight, ArrowUpRight, GitCompare, Loader2, Minus } from "lucide-react";
import { StatusBanner } from "@/components/layout/page-shell";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { SelectField } from "@/components/ui/select";
import { apiFetch, ApiError } from "@/lib/api-client";
import {
  diffEvalConfigSnapshots,
  formatMetricDelta,
  formatMetricPercent,
} from "@/lib/eval-studio";
import type {
  EvalComparisonResponse,
  EvalDiffClassification,
  EvalRun,
} from "@/types/rag-contracts";

interface EvalCompareViewProps {
  kbId: string;
  runs: EvalRun[];
  runAId: string;
  runBId: string;
  onRunAIdChange: (id: string) => void;
  onRunBIdChange: (id: string) => void;
}

type DiffFilter = "all" | EvalDiffClassification;

function DeltaBadge({
  delta,
  kind,
  invertGood = false,
}: {
  delta: number | null | undefined;
  kind: "percent" | "ms" | "tokens";
  invertGood?: boolean;
}) {
  if (delta === null || delta === undefined || !Number.isFinite(Number(delta))) {
    return (
      <Badge variant="outline" className="text-[10px] font-mono">
        --
      </Badge>
    );
  }
  const num = Number(delta);
  if (Math.abs(num) < 0.0001) {
    return (
      <Badge variant="outline" className="text-[10px] font-mono text-muted-foreground">
        <Minus className="w-3 h-3 mr-0.5" aria-hidden="true" />
        0
      </Badge>
    );
  }
  const isGood = invertGood ? num < 0 : num > 0;
  return (
    <Badge
      variant="outline"
      className={
        isGood
          ? "text-[10px] font-mono bg-green-soft text-green border-green/30"
          : "text-[10px] font-mono bg-destructive/10 text-destructive border-destructive/30"
      }
    >
      {num > 0 ? (
        <ArrowUpRight className="w-3 h-3 mr-0.5" aria-hidden="true" />
      ) : (
        <ArrowDownRight className="w-3 h-3 mr-0.5" aria-hidden="true" />
      )}
      {formatMetricDelta(num, kind)}
    </Badge>
  );
}

export function EvalCompareView({
  kbId,
  runs,
  runAId,
  runBId,
  onRunAIdChange,
  onRunBIdChange,
}: EvalCompareViewProps) {
  const [loadedComparison, setLoadedComparison] = useState<{
    key: string;
    data: EvalComparisonResponse;
  } | null>(null);
  const [loadedKey, setLoadedKey] = useState<string>("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [filter, setFilter] = useState<DiffFilter>("all");

  const activeCompareKey = runAId && runBId ? `${kbId}:${runAId}:${runBId}` : "";

  useEffect(() => {
    if (!activeCompareKey) return;
    let active = true;
    const load = async () => {
      try {
        const res = await apiFetch<EvalComparisonResponse>(
          `/api/kbs/${kbId}/eval-runs/compare?runA=${encodeURIComponent(
            runAId
          )}&runB=${encodeURIComponent(runBId)}`
        );
        if (active) {
          setLoadedComparison({ key: activeCompareKey, data: res });
          setErrorMsg(null);
          setLoadedKey(activeCompareKey);
        }
      } catch (err) {
        if (active) {
          setErrorMsg(
            err instanceof ApiError || err instanceof Error
              ? err.message
              : "Failed to load evaluation comparison."
          );
          setLoadedKey(activeCompareKey);
        }
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [activeCompareKey, kbId, runAId, runBId]);

  const loading = Boolean(activeCompareKey) && loadedKey !== activeCompareKey;
  const comparison =
    activeCompareKey && loadedComparison?.key === activeCompareKey ? loadedComparison.data : null;

  const selectableRuns = runs.filter(
    (r) => r.status === "completed" || r.status === "cancelled"
  );
  const runOptions = selectableRuns.map((r) => ({
    value: r.id,
    label: `${r.name} (${r.mode})`,
  }));

  if (selectableRuns.length < 2) {
    return (
      <Card className="rounded-2xl border-border bg-card">
        <CardContent className="py-10 text-center space-y-2">
          <GitCompare className="w-7 h-7 mx-auto text-muted-foreground" aria-hidden="true" />
          <p className="text-sm font-medium text-foreground">
            At least two completed runs are needed for A/B comparison
          </p>
          <p className="text-xs text-muted-foreground max-w-md mx-auto">
            Launch a baseline run and a candidate run with different retrieval, chunking, prompt,
            or LLM settings to inspect metric deltas and per-case regressions.
          </p>
        </CardContent>
      </Card>
    );
  }

  const configDiffs = comparison
    ? diffEvalConfigSnapshots(comparison.run_a, comparison.run_b)
    : [];
  const visibleCases = (comparison?.cases || []).filter((item) =>
    filter === "all" ? true : item.classification === filter
  );

  const metricCards = comparison
    ? [
        {
          label: "Recall@K",
          a: formatMetricPercent(comparison.run_a.aggregate_metrics?.recall_at_k),
          b: formatMetricPercent(comparison.run_b.aggregate_metrics?.recall_at_k),
          delta: comparison.deltas.recall_at_k,
          kind: "percent" as const,
        },
        {
          label: "MRR",
          a: formatMetricPercent(comparison.run_a.aggregate_metrics?.mrr),
          b: formatMetricPercent(comparison.run_b.aggregate_metrics?.mrr),
          delta: comparison.deltas.mrr,
          kind: "percent" as const,
        },
        {
          label: "NDCG",
          a: formatMetricPercent(comparison.run_a.aggregate_metrics?.ndcg),
          b: formatMetricPercent(comparison.run_b.aggregate_metrics?.ndcg),
          delta: comparison.deltas.ndcg,
          kind: "percent" as const,
        },
        {
          label: "Citation Hit",
          a: formatMetricPercent(comparison.run_a.aggregate_metrics?.citation_hit_rate),
          b: formatMetricPercent(comparison.run_b.aggregate_metrics?.citation_hit_rate),
          delta: comparison.deltas.citation_hit_rate,
          kind: "percent" as const,
        },
        {
          label: "Abstention",
          a: formatMetricPercent(comparison.run_a.aggregate_metrics?.abstention_accuracy),
          b: formatMetricPercent(comparison.run_b.aggregate_metrics?.abstention_accuracy),
          delta: comparison.deltas.abstention_accuracy,
          kind: "percent" as const,
        },
        {
          label: "Faithfulness",
          a: formatMetricPercent(comparison.run_a.aggregate_metrics?.faithfulness),
          b: formatMetricPercent(comparison.run_b.aggregate_metrics?.faithfulness),
          delta: comparison.deltas.faithfulness,
          kind: "percent" as const,
        },
        {
          label: "Relevancy",
          a: formatMetricPercent(comparison.run_a.aggregate_metrics?.answer_relevancy),
          b: formatMetricPercent(comparison.run_b.aggregate_metrics?.answer_relevancy),
          delta: comparison.deltas.answer_relevancy,
          kind: "percent" as const,
        },
        {
          label: "Correctness",
          a: formatMetricPercent(comparison.run_a.aggregate_metrics?.answer_correctness),
          b: formatMetricPercent(comparison.run_b.aggregate_metrics?.answer_correctness),
          delta: comparison.deltas.answer_correctness,
          kind: "percent" as const,
        },
      ]
    : [];

  return (
    <div className="space-y-4">
      <Card className="rounded-2xl border-border bg-card">
        <CardContent className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1.5 min-w-0">
            <p className="text-[11px] font-medium text-muted-foreground">Run A (Baseline)</p>
            <SelectField
              ariaLabel="Run A Baseline"
              value={runAId}
              onValueChange={onRunAIdChange}
              options={runOptions}
            />
          </div>
          <div className="space-y-1.5 min-w-0">
            <p className="text-[11px] font-medium text-muted-foreground">Run B (Candidate)</p>
            <SelectField
              ariaLabel="Run B Candidate"
              value={runBId}
              onValueChange={onRunBIdChange}
              options={runOptions}
            />
          </div>
        </CardContent>
      </Card>

      {errorMsg && <StatusBanner variant="error">{errorMsg}</StatusBanner>}

      {loading && (
        <div className="py-10 flex items-center justify-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="w-4 h-4 animate-spin text-primary" aria-hidden="true" />
          Computing side-by-side comparison...
        </div>
      )}

      {!loading && comparison && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {metricCards.map((card) => (
              <Card key={card.label} className="rounded-2xl border-border bg-card">
                <CardContent className="p-3.5 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-muted-foreground">
                      {card.label}
                    </span>
                    <DeltaBadge delta={card.delta} kind={card.kind} />
                  </div>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-base font-semibold font-mono text-foreground">
                      {card.b}
                    </span>
                    <span className="text-[11px] font-mono text-muted-foreground">
                      vs {card.a}
                    </span>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Card className="rounded-2xl border-border bg-card">
              <CardContent className="p-3.5 flex items-center justify-between">
                <div>
                  <p className="text-[11px] text-muted-foreground">p50 Latency</p>
                  <p className="text-sm font-mono font-semibold text-foreground">
                    {comparison.run_b.aggregate_metrics?.p50_latency_ms ?? 0}ms{" "}
                    <span className="text-[11px] font-normal text-muted-foreground">
                      (vs {comparison.run_a.aggregate_metrics?.p50_latency_ms ?? 0}ms)
                    </span>
                  </p>
                </div>
                <DeltaBadge delta={comparison.deltas.p50_latency_ms} kind="ms" invertGood />
              </CardContent>
            </Card>
            <Card className="rounded-2xl border-border bg-card">
              <CardContent className="p-3.5 flex items-center justify-between">
                <div>
                  <p className="text-[11px] text-muted-foreground">p95 Latency</p>
                  <p className="text-sm font-mono font-semibold text-foreground">
                    {comparison.run_b.aggregate_metrics?.p95_latency_ms ?? 0}ms{" "}
                    <span className="text-[11px] font-normal text-muted-foreground">
                      (vs {comparison.run_a.aggregate_metrics?.p95_latency_ms ?? 0}ms)
                    </span>
                  </p>
                </div>
                <DeltaBadge delta={comparison.deltas.p95_latency_ms} kind="ms" invertGood />
              </CardContent>
            </Card>
            <Card className="rounded-2xl border-border bg-card">
              <CardContent className="p-3.5 flex items-center justify-between">
                <div>
                  <p className="text-[11px] text-muted-foreground">Total Tokens Delta</p>
                  <p className="text-sm font-mono font-semibold text-foreground">
                    {(
                      (comparison.run_b.aggregate_metrics?.total_input_tokens ?? 0) +
                      (comparison.run_b.aggregate_metrics?.total_output_tokens ?? 0)
                    ).toLocaleString()}{" "}
                    tok
                  </p>
                </div>
                <DeltaBadge delta={comparison.deltas.total_tokens} kind="tokens" invertGood />
              </CardContent>
            </Card>
          </div>

          {configDiffs.length > 0 && (
            <Card className="rounded-2xl border-border bg-card">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">Configuration Differences</CardTitle>
              </CardHeader>
              <CardContent className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-border text-left text-muted-foreground">
                      <th className="py-2 pr-3 font-medium">Setting</th>
                      <th className="py-2 pr-3 font-medium">Run A</th>
                      <th className="py-2 font-medium">Run B</th>
                    </tr>
                  </thead>
                  <tbody>
                    {configDiffs.map((row) => (
                      <tr key={row.field} className="border-b border-border/50 last:border-0">
                        <td className="py-2 pr-3 font-medium text-foreground">{row.field}</td>
                        <td className="py-2 pr-3 font-mono text-muted-foreground">{row.valueA}</td>
                        <td className="py-2 font-mono text-foreground">{row.valueB}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </CardContent>
            </Card>
          )}

          <Card className="rounded-2xl border-border bg-card">
            <CardHeader className="pb-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <CardTitle className="text-sm">
                Per-Case Comparison ({comparison.summary.total_compared} cases)
              </CardTitle>
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    ["all", `All (${comparison.summary.total_compared})`],
                    ["regressed", `Regressed (${comparison.summary.regressed_count})`],
                    ["improved", `Improved (${comparison.summary.improved_count})`],
                    ["unchanged", `Unchanged (${comparison.summary.unchanged_count})`],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setFilter(key)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer ${
                      filter === key
                        ? "bg-primary text-primary-foreground border-primary"
                        : "bg-muted/40 text-muted-foreground border-border hover:text-foreground"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </CardHeader>
            <CardContent className="space-y-2.5">
              {visibleCases.length === 0 ? (
                <p className="text-xs text-muted-foreground py-4 text-center">
                  No cases match the selected diff filter.
                </p>
              ) : (
                visibleCases.map((item) => (
                  <div
                    key={item.case_id}
                    className="rounded-xl border border-border p-3 space-y-2 bg-muted/10"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs font-medium text-foreground min-w-0 flex-1">
                        {item.question}
                      </p>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {item.reasons.map((r, idx) => (
                          <Badge key={idx} variant="outline" className="text-[10px] font-mono">
                            {r}
                          </Badge>
                        ))}
                        <Badge
                          variant="outline"
                          className={
                            item.classification === "improved"
                              ? "text-[10px] bg-green-soft text-green border-green/30"
                              : item.classification === "regressed"
                                ? "text-[10px] bg-destructive/10 text-destructive border-destructive/30"
                                : "text-[10px]"
                          }
                        >
                          {item.classification}
                        </Badge>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-[11px]">
                      <div className="rounded-lg border border-border/70 bg-card p-2.5 space-y-1">
                        <div className="flex items-center justify-between text-muted-foreground font-mono">
                          <span>Run A</span>
                          <span>
                            Recall {formatMetricPercent(item.run_a?.recall_at_k)} &middot; MRR{" "}
                            {formatMetricPercent(item.run_a?.mrr)} &middot; Faith{" "}
                            {formatMetricPercent(item.run_a?.faithfulness_score)}
                          </span>
                        </div>
                        {item.run_a?.generated_answer && (
                          <p className="text-foreground line-clamp-3">
                            {item.run_a.generated_answer}
                          </p>
                        )}
                      </div>
                      <div className="rounded-lg border border-border/70 bg-card p-2.5 space-y-1">
                        <div className="flex items-center justify-between text-muted-foreground font-mono">
                          <span>Run B</span>
                          <span>
                            Recall {formatMetricPercent(item.run_b?.recall_at_k)} &middot; MRR{" "}
                            {formatMetricPercent(item.run_b?.mrr)} &middot; Faith{" "}
                            {formatMetricPercent(item.run_b?.faithfulness_score)}
                          </span>
                        </div>
                        {item.run_b?.generated_answer && (
                          <p className="text-foreground line-clamp-3">
                            {item.run_b.generated_answer}
                          </p>
                        )}
                      </div>
                    </div>
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
