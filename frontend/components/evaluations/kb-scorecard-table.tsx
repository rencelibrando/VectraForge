"use client";

import React from "react";
import Link from "next/link";
import { ArrowDownRight, ArrowUpRight, ExternalLink, Play } from "lucide-react";
import { DataTableShell } from "@/components/layout/page-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatMetricDelta, formatMetricPercent } from "@/lib/eval-studio";
import { formatDurationMs } from "@/lib/team-ops";
import type { EvalHubKbScorecard } from "@/types/rag-contracts";

interface KbScorecardTableProps {
  scorecards: EvalHubKbScorecard[];
  canEdit: boolean;
  onLaunchForKb: (kbId: string) => void;
}

function TrendPill({
  delta,
  invertGood = false,
}: {
  delta: number | null;
  invertGood?: boolean;
}) {
  if (delta === null || Math.abs(delta) < 0.0001) return null;
  const good = invertGood ? delta < 0 : delta > 0;
  return (
    <span
      className={
        good
          ? "ml-1 inline-flex items-center font-mono text-[10px] text-green tabular-nums"
          : "ml-1 inline-flex items-center font-mono text-[10px] text-destructive tabular-nums"
      }
    >
      {delta > 0 ? (
        <ArrowUpRight className="size-3" aria-hidden="true" />
      ) : (
        <ArrowDownRight className="size-3" aria-hidden="true" />
      )}
      {formatMetricDelta(delta, invertGood ? "ms" : "percent")}
    </span>
  );
}

export function KbScorecardTable({
  scorecards,
  canEdit,
  onLaunchForKb,
}: KbScorecardTableProps) {
  return (
    <DataTableShell
      header={
        <div>
          <h2 className="text-xs font-semibold text-foreground">
            Knowledge Base Quality Scorecard
          </h2>
          <p className="text-[11px] text-muted-foreground">
            Latest completed evaluation metrics per Knowledge Base with trend deltas against the
            prior run on the same dataset.
          </p>
        </div>
      }
      empty={scorecards.length === 0}
      emptyState={
        <p className="text-xs text-muted-foreground">
          Create a Knowledge Base to begin tracking evaluation quality.
        </p>
      }
    >
      <table className="w-full min-w-[760px] border-collapse text-left text-xs">
        <thead>
          <tr className="border-b border-border bg-muted/30 text-[11px] font-medium text-muted-foreground">
            <th scope="col" className="px-4 py-2.5 font-medium">
              Knowledge Base
            </th>
            <th scope="col" className="px-4 py-2.5 text-right font-medium">
              Datasets / Cases
            </th>
            <th scope="col" className="px-4 py-2.5 text-right font-medium">
              Recall@K
            </th>
            <th scope="col" className="px-4 py-2.5 text-right font-medium">
              MRR
            </th>
            <th scope="col" className="px-4 py-2.5 text-right font-medium">
              Faithfulness
            </th>
            <th scope="col" className="px-4 py-2.5 text-right font-medium">
              Correctness
            </th>
            <th scope="col" className="px-4 py-2.5 text-right font-medium">
              p95 Latency
            </th>
            <th scope="col" className="px-4 py-2.5 text-right font-medium">
              Actions
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {scorecards.map((card) => {
            const latest = card.latest_run;
            return (
              <tr key={card.kb_id} className="transition-colors hover:bg-muted/40">
                <td className="px-4 py-3 align-middle">
                  <p className="font-medium text-foreground">{card.kb_name}</p>
                  {latest ? (
                    <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                      <span className="max-w-[180px] truncate">{latest.name}</span>
                      <Badge variant="outline" className="text-[10px]">
                        {latest.mode === "retrieval_only" ? "Retrieval" : "Full RAG"}
                      </Badge>
                    </div>
                  ) : (
                    <p className="mt-0.5 text-[11px] text-muted-foreground">
                      No completed runs yet
                    </p>
                  )}
                </td>
                <td className="px-4 py-3 text-right align-middle font-mono text-muted-foreground tabular-nums">
                  {card.dataset_count} / {card.case_count}
                </td>
                <td className="px-4 py-3 text-right align-middle font-mono text-foreground tabular-nums">
                  {formatMetricPercent(latest?.recall_at_k)}
                  <TrendPill delta={card.deltas.recall_delta} />
                </td>
                <td className="px-4 py-3 text-right align-middle font-mono text-foreground tabular-nums">
                  {formatMetricPercent(latest?.mrr)}
                  <TrendPill delta={card.deltas.mrr_delta} />
                </td>
                <td className="px-4 py-3 text-right align-middle font-mono text-foreground tabular-nums">
                  {formatMetricPercent(latest?.faithfulness)}
                  <TrendPill delta={card.deltas.faithfulness_delta} />
                </td>
                <td className="px-4 py-3 text-right align-middle font-mono text-foreground tabular-nums">
                  {formatMetricPercent(latest?.answer_correctness)}
                  <TrendPill delta={card.deltas.correctness_delta} />
                </td>
                <td className="px-4 py-3 text-right align-middle font-mono text-muted-foreground tabular-nums">
                  {formatDurationMs(latest?.p95_latency_ms)}
                  <TrendPill delta={card.deltas.p95_latency_delta} invertGood />
                </td>
                <td className="px-4 py-3 text-right align-middle whitespace-nowrap">
                  <div className="inline-flex items-center gap-1.5">
                    {canEdit && card.dataset_count > 0 && (
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => onLaunchForKb(card.kb_id)}
                        className="cursor-pointer"
                      >
                        <Play aria-hidden="true" />
                        Launch
                      </Button>
                    )}
                    <Button
                      size="xs"
                      variant="ghost"
                      render={<Link href={`/knowledge-bases/${card.kb_id}?tab=eval`} />}
                    >
                      <span>Studio</span>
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
  );
}
