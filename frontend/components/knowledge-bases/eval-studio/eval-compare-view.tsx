"use client";

import React, { useEffect, useState } from "react";
import { ArrowDownRight, ArrowUpRight, GitCompare, Loader2, Minus } from "lucide-react";
import {
  DataTableShell,
  MetricStrip,
  MetricStripItem,
  StatusBanner,
} from "@/components/layout/page-shell";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { SegmentedControlField } from "@/components/ui/segmented-control";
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
      <Badge variant="outline" className="font-mono text-[10px]">
        --
      </Badge>
    );
  }
  const num = Number(delta);
  if (Math.abs(num) < 0.0001) {
    return (
      <Badge variant="outline" className="font-mono text-[10px] text-muted-foreground">
        <Minus aria-hidden="true" />0
      </Badge>
    );
  }
  const isGood = invertGood ? num < 0 : num > 0;
  return (
    <Badge
      variant={isGood ? "success" : "destructive"}
      className="font-mono text-[10px] tabular-nums"
    >
      {num > 0 ? (
        <ArrowUpRight aria-hidden="true" />
      ) : (
        <ArrowDownRight aria-hidden="true" />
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
      <DataTableShell
        empty
        emptyState={
          <div className="mx-auto flex max-w-md flex-col items-center gap-2">
            <GitCompare className="size-6 text-muted-foreground" aria-hidden="true" />
            <p className="text-sm font-medium text-foreground">
              At least two completed runs are needed for A/B comparison
            </p>
            <p className="text-xs text-muted-foreground">
              Launch a baseline run and a candidate run with different retrieval, chunking, prompt,
              or LLM settings to inspect metric deltas and per-case regressions.
            </p>
          </div>
        }
      />
    );
  }

  const configDiffs = comparison
    ? diffEvalConfigSnapshots(comparison.run_a, comparison.run_b)
    : [];
  const visibleCases = (comparison?.cases || []).filter((item) =>
    filter === "all" ? true : item.classification === filter
  );

  const retrievalMetrics = comparison
    ? [
        {
          label: "Recall@K",
          a: formatMetricPercent(comparison.run_a.aggregate_metrics?.recall_at_k),
          b: formatMetricPercent(comparison.run_b.aggregate_metrics?.recall_at_k),
          delta: comparison.deltas.recall_at_k,
        },
        {
          label: "MRR",
          a: formatMetricPercent(comparison.run_a.aggregate_metrics?.mrr),
          b: formatMetricPercent(comparison.run_b.aggregate_metrics?.mrr),
          delta: comparison.deltas.mrr,
        },
        {
          label: "NDCG",
          a: formatMetricPercent(comparison.run_a.aggregate_metrics?.ndcg),
          b: formatMetricPercent(comparison.run_b.aggregate_metrics?.ndcg),
          delta: comparison.deltas.ndcg,
        },
        {
          label: "Citation Hit",
          a: formatMetricPercent(comparison.run_a.aggregate_metrics?.citation_hit_rate),
          b: formatMetricPercent(comparison.run_b.aggregate_metrics?.citation_hit_rate),
          delta: comparison.deltas.citation_hit_rate,
        },
      ]
    : [];

  const generationMetrics = comparison
    ? [
        {
          label: "Abstention",
          a: formatMetricPercent(comparison.run_a.aggregate_metrics?.abstention_accuracy),
          b: formatMetricPercent(comparison.run_b.aggregate_metrics?.abstention_accuracy),
          delta: comparison.deltas.abstention_accuracy,
        },
        {
          label: "Faithfulness",
          a: formatMetricPercent(comparison.run_a.aggregate_metrics?.faithfulness),
          b: formatMetricPercent(comparison.run_b.aggregate_metrics?.faithfulness),
          delta: comparison.deltas.faithfulness,
        },
        {
          label: "Relevancy",
          a: formatMetricPercent(comparison.run_a.aggregate_metrics?.answer_relevancy),
          b: formatMetricPercent(comparison.run_b.aggregate_metrics?.answer_relevancy),
          delta: comparison.deltas.answer_relevancy,
        },
        {
          label: "Correctness",
          a: formatMetricPercent(comparison.run_a.aggregate_metrics?.answer_correctness),
          b: formatMetricPercent(comparison.run_b.aggregate_metrics?.answer_correctness),
          delta: comparison.deltas.answer_correctness,
        },
      ]
    : [];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3 rounded-lg border border-border bg-card p-3.5 sm:grid-cols-2">
        <div className="min-w-0 space-y-1">
          <Label className="text-[11px] font-medium text-muted-foreground">Run A (Baseline)</Label>
          <SelectField
            ariaLabel="Run A Baseline"
            size="sm"
            value={runAId}
            onValueChange={onRunAIdChange}
            options={runOptions}
          />
        </div>
        <div className="min-w-0 space-y-1">
          <Label className="text-[11px] font-medium text-muted-foreground">
            Run B (Candidate)
          </Label>
          <SelectField
            ariaLabel="Run B Candidate"
            size="sm"
            value={runBId}
            onValueChange={onRunBIdChange}
            options={runOptions}
          />
        </div>
      </div>

      {errorMsg && <StatusBanner variant="error">{errorMsg}</StatusBanner>}

      {loading && (
        <div className="flex items-center justify-center gap-2 py-10 text-xs text-muted-foreground">
          <Loader2 className="size-4 animate-spin text-primary" aria-hidden="true" />
          Computing side-by-side comparison…
        </div>
      )}

      {!loading && comparison && (
        <>
          <MetricStrip columns={4}>
            {retrievalMetrics.map((m) => (
              <MetricStripItem
                key={m.label}
                label={m.label}
                value={m.b}
                valueClassName="text-lg font-mono"
                subtext={`Baseline: ${m.a}`}
                icon={<DeltaBadge delta={m.delta} kind="percent" />}
              />
            ))}
          </MetricStrip>

          <MetricStrip columns={4}>
            {generationMetrics.map((m) => (
              <MetricStripItem
                key={m.label}
                label={m.label}
                value={m.b}
                valueClassName="text-lg font-mono"
                subtext={`Baseline: ${m.a}`}
                icon={<DeltaBadge delta={m.delta} kind="percent" />}
              />
            ))}
          </MetricStrip>

          <MetricStrip columns={3}>
            <MetricStripItem
              label="p50 Latency"
              value={`${comparison.run_b.aggregate_metrics?.p50_latency_ms ?? 0}ms`}
              valueClassName="text-base font-mono"
              subtext={`Baseline: ${comparison.run_a.aggregate_metrics?.p50_latency_ms ?? 0}ms`}
              icon={<DeltaBadge delta={comparison.deltas.p50_latency_ms} kind="ms" invertGood />}
            />
            <MetricStripItem
              label="p95 Latency"
              value={`${comparison.run_b.aggregate_metrics?.p95_latency_ms ?? 0}ms`}
              valueClassName="text-base font-mono"
              subtext={`Baseline: ${comparison.run_a.aggregate_metrics?.p95_latency_ms ?? 0}ms`}
              icon={<DeltaBadge delta={comparison.deltas.p95_latency_ms} kind="ms" invertGood />}
            />
            <MetricStripItem
              label="Total Tokens"
              value={`${(
                (comparison.run_b.aggregate_metrics?.total_input_tokens ?? 0) +
                (comparison.run_b.aggregate_metrics?.total_output_tokens ?? 0)
              ).toLocaleString()} tok`}
              valueClassName="text-base font-mono"
              icon={
                <DeltaBadge delta={comparison.deltas.total_tokens} kind="tokens" invertGood />
              }
            />
          </MetricStrip>

          {configDiffs.length > 0 && (
            <DataTableShell
              header={
                <span className="text-xs font-semibold text-foreground">
                  Configuration Differences ({configDiffs.length})
                </span>
              }
            >
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-border bg-muted/25 text-[11px] text-muted-foreground">
                    <th scope="col" className="px-4 py-2 font-medium">
                      Setting
                    </th>
                    <th scope="col" className="px-4 py-2 font-medium">
                      Run A
                    </th>
                    <th scope="col" className="px-4 py-2 font-medium">
                      Run B
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {configDiffs.map((row) => (
                    <tr key={row.field}>
                      <td className="px-4 py-2 font-medium text-foreground">{row.field}</td>
                      <td className="px-4 py-2 font-mono text-muted-foreground">{row.valueA}</td>
                      <td className="px-4 py-2 font-mono text-foreground">{row.valueB}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DataTableShell>
          )}

          <DataTableShell
            header={
              <>
                <span className="text-xs font-semibold text-foreground tabular-nums">
                  Per-Case Comparison ({comparison.summary.total_compared} cases)
                </span>
                <SegmentedControlField
                  ariaLabel="Filter comparison cases"
                  size="sm"
                  value={filter}
                  onValueChange={setFilter}
                  options={[
                    { value: "all", label: `All (${comparison.summary.total_compared})` },
                    {
                      value: "regressed",
                      label: `Regressed (${comparison.summary.regressed_count})`,
                    },
                    {
                      value: "improved",
                      label: `Improved (${comparison.summary.improved_count})`,
                    },
                    {
                      value: "unchanged",
                      label: `Unchanged (${comparison.summary.unchanged_count})`,
                    },
                  ]}
                />
              </>
            }
            empty={visibleCases.length === 0}
            emptyState={
              <p className="text-xs text-muted-foreground">
                No cases match the selected diff filter.
              </p>
            }
          >
            <div className="divide-y divide-border">
              {visibleCases.map((item) => (
                <div key={item.case_id} className="space-y-2.5 px-4 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="min-w-0 flex-1 text-xs font-medium text-foreground">
                      {item.question}
                    </p>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {item.reasons.map((r, idx) => (
                        <Badge key={idx} variant="outline" className="font-mono text-[10px]">
                          {r}
                        </Badge>
                      ))}
                      <Badge
                        variant={
                          item.classification === "improved"
                            ? "success"
                            : item.classification === "regressed"
                              ? "destructive"
                              : "outline"
                        }
                      >
                        {item.classification}
                      </Badge>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 divide-y divide-border overflow-hidden rounded-md border border-border bg-muted/15 text-[11px] md:grid-cols-2 md:divide-x md:divide-y-0">
                    <div className="space-y-1 px-3 py-2">
                      <div className="flex items-center justify-between font-mono text-muted-foreground tabular-nums">
                        <span className="font-semibold text-foreground">Run A</span>
                        <span>
                          Recall {formatMetricPercent(item.run_a?.recall_at_k)} &middot; MRR{" "}
                          {formatMetricPercent(item.run_a?.mrr)} &middot; Faith{" "}
                          {formatMetricPercent(item.run_a?.faithfulness_score)}
                        </span>
                      </div>
                      {item.run_a?.generated_answer && (
                        <p className="line-clamp-3 text-foreground">
                          {item.run_a.generated_answer}
                        </p>
                      )}
                    </div>
                    <div className="space-y-1 px-3 py-2">
                      <div className="flex items-center justify-between font-mono text-muted-foreground tabular-nums">
                        <span className="font-semibold text-foreground">Run B</span>
                        <span>
                          Recall {formatMetricPercent(item.run_b?.recall_at_k)} &middot; MRR{" "}
                          {formatMetricPercent(item.run_b?.mrr)} &middot; Faith{" "}
                          {formatMetricPercent(item.run_b?.faithfulness_score)}
                        </span>
                      </div>
                      {item.run_b?.generated_answer && (
                        <p className="line-clamp-3 text-foreground">
                          {item.run_b.generated_answer}
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </DataTableShell>
        </>
      )}
    </div>
  );
}
