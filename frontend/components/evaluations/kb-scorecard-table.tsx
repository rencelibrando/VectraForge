"use client";

import React from "react";
import Link from "next/link";
import { ArrowDownRight, ArrowUpRight, ExternalLink, Play } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
          ? "inline-flex items-center text-[10px] font-mono text-green ml-1"
          : "inline-flex items-center text-[10px] font-mono text-destructive ml-1"
      }
    >
      {delta > 0 ? (
        <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
      ) : (
        <ArrowDownRight className="w-3 h-3" aria-hidden="true" />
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
    <Card className="border-border bg-card overflow-hidden">
      <CardHeader className="pb-3">
        <CardTitle className="text-base">Knowledge Base Quality Scorecard</CardTitle>
        <CardDescription>
          Latest completed evaluation metrics per Knowledge Base with trend deltas against the prior run on the same dataset.
        </CardDescription>
      </CardHeader>
      <CardContent className="p-0">
        {scorecards.length === 0 ? (
          <div className="py-12 text-center text-sm text-muted-foreground">
            Create a Knowledge Base to begin tracking evaluation quality.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-y border-border bg-muted/40 text-left text-xs font-medium text-muted-foreground">
                  <th className="py-3 px-4">Knowledge Base</th>
                  <th className="py-3 px-4 text-right">Datasets / Cases</th>
                  <th className="py-3 px-4 text-right">Recall@K</th>
                  <th className="py-3 px-4 text-right">MRR</th>
                  <th className="py-3 px-4 text-right">Faithfulness</th>
                  <th className="py-3 px-4 text-right">Correctness</th>
                  <th className="py-3 px-4 text-right">p95 Latency</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/70">
                {scorecards.map((card) => {
                  const latest = card.latest_run;
                  return (
                    <tr key={card.kb_id} className="hover:bg-accent/20 transition-colors">
                      <td className="py-3 px-4">
                        <p className="font-medium text-foreground">{card.kb_name}</p>
                        {latest ? (
                          <div className="flex items-center gap-1.5 mt-0.5 text-[11px] text-muted-foreground">
                            <span className="truncate max-w-[180px]">{latest.name}</span>
                            <Badge variant="outline" className="text-[10px] py-0 px-1.5">
                              {latest.mode === "retrieval_only" ? "Retrieval" : "Full RAG"}
                            </Badge>
                          </div>
                        ) : (
                          <p className="text-[11px] text-muted-foreground mt-0.5">
                            No completed runs yet
                          </p>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right text-xs tabular-nums text-muted-foreground">
                        {card.dataset_count} / {card.case_count}
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-xs tabular-nums text-foreground">
                        {formatMetricPercent(latest?.recall_at_k)}
                        <TrendPill delta={card.deltas.recall_delta} />
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-xs tabular-nums text-foreground">
                        {formatMetricPercent(latest?.mrr)}
                        <TrendPill delta={card.deltas.mrr_delta} />
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-xs tabular-nums text-foreground">
                        {formatMetricPercent(latest?.faithfulness)}
                        <TrendPill delta={card.deltas.faithfulness_delta} />
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-xs tabular-nums text-foreground">
                        {formatMetricPercent(latest?.answer_correctness)}
                        <TrendPill delta={card.deltas.correctness_delta} />
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-xs tabular-nums text-muted-foreground">
                        {formatDurationMs(latest?.p95_latency_ms)}
                        <TrendPill delta={card.deltas.p95_latency_delta} invertGood />
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {canEdit && card.dataset_count > 0 && (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => onLaunchForKb(card.kb_id)}
                              className="h-7 px-2.5 text-xs rounded-lg cursor-pointer"
                            >
                              <Play className="w-3 h-3 mr-1" aria-hidden="true" />
                              Launch
                            </Button>
                          )}
                          <Link href={`/knowledge-bases/${card.kb_id}?tab=eval`}>
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 px-2.5 text-xs rounded-lg cursor-pointer"
                            >
                              Studio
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
      </CardContent>
    </Card>
  );
}
