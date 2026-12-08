"use client";

import React, { useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import {
  ExternalLink,
  FlaskConical,
  Loader2,
  Play,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import {
  InspectorDrawer,
  MetricStrip,
  MetricStripItem,
  StatusBanner,
} from "@/components/layout/page-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Waterfall,
  WaterfallAxis,
  WaterfallBar,
  WaterfallCell,
  WaterfallColumnHeader,
  WaterfallHeaderRow,
  WaterfallRow,
  WaterfallRowHeader,
  type WaterfallData,
} from "@/components/ui/waterfall";
import { ApiError, apiFetch } from "@/lib/api-client";
import {
  buildPlaygroundReplayHref,
  computeStageWaterfallBars,
  formatDurationMs,
} from "@/lib/team-ops";
import type { QueryTraceDetail, TraceOutcome } from "@/types/rag-contracts";

const SaveToEvalDialog = dynamic(
  () =>
    import("@/components/knowledge-bases/eval-studio/save-to-eval-dialog").then(
      (mod) => mod.SaveToEvalDialog
    ),
  { ssr: false }
);

interface TraceDetailDialogProps {
  workspaceId: string | null;
  traceId: string | null;
  canEdit: boolean;
  onClose: () => void;
}

function outcomeVariant(outcome: TraceOutcome): "success" | "warning" | "destructive" {
  switch (outcome) {
    case "ok":
      return "success";
    case "abstained":
      return "warning";
    case "guardrail_blocked":
    case "error":
      return "destructive";
  }
}

function outcomeLabel(outcome: TraceOutcome): string {
  switch (outcome) {
    case "ok":
      return "OK";
    case "abstained":
      return "Abstained";
    case "guardrail_blocked":
      return "Guardrail Blocked";
    case "error":
      return "Error";
  }
}

const MS_FORMAT = {
  style: "unit",
  unit: "millisecond",
  unitDisplay: "narrow",
} as const;

export function TraceDetailDialog({
  workspaceId,
  traceId,
  canEdit,
  onClose,
}: TraceDetailDialogProps) {
  const [trace, setTrace] = useState<QueryTraceDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saveEvalOpen, setSaveEvalOpen] = useState(false);

  useEffect(() => {
    if (!traceId || !workspaceId) return;
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await apiFetch<{ trace: QueryTraceDetail }>(`/api/traces/${traceId}`, {
          workspaceId,
        });
        if (!cancelled) {
          setTrace(res.trace);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof ApiError ? err.message : "Failed to load trace details.");
          setTrace(null);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [traceId, workspaceId]);

  const activeTrace = trace && trace.id === traceId ? trace : null;

  const { waterfallItems, stageByValue, rangeEnd } = useMemo(() => {
    if (!activeTrace) {
      return {
        waterfallItems: [] as WaterfallData,
        stageByValue: new Map<string, { ms: number; widthPct: number }>(),
        rangeEnd: 100,
      };
    }
    const bars = computeStageWaterfallBars(activeTrace.stage_timings_ms, activeTrace.latency_ms);
    let cursor = 0;
    const map = new Map<string, { ms: number; widthPct: number }>();
    const items: WaterfallData = bars.map((bar) => {
      const duration = Math.max(0, Math.round(bar.ms));
      const start = cursor;
      cursor += duration;
      map.set(bar.stage, { ms: bar.ms, widthPct: bar.widthPct });
      return {
        value: bar.stage,
        label: bar.label,
        start,
        duration,
      };
    });
    const end = Math.max(1, activeTrace.latency_ms || cursor);
    return { waterfallItems: items, stageByValue: map, rangeEnd: end };
  }, [activeTrace]);

  const replayHref = activeTrace
    ? buildPlaygroundReplayHref({
        kbId: activeTrace.kb_id,
        eventType: activeTrace.event_type,
        queryPreview: activeTrace.query_preview,
      })
    : null;
  const canSaveToEval = Boolean(canEdit && activeTrace?.kb_id && activeTrace?.query_preview);

  return (
    <>
      <InspectorDrawer
        open={traceId !== null}
        onOpenChange={(open) => !open && onClose()}
        title="Query Trace Inspector"
        description={
          activeTrace
            ? `${activeTrace.event_type === "retrieve" ? "Retrieval" : "Chat Completion"} · ${new Date(activeTrace.created_at).toLocaleString()}`
            : "Inspect query previews, stage timings, grounding score, and workspace routing."
        }
        headerBadge={
          activeTrace ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant={outcomeVariant(activeTrace.outcome)}>
                {outcomeLabel(activeTrace.outcome)}
              </Badge>
              {activeTrace.cache_hit && <Badge variant="success">Cache Hit</Badge>}
            </div>
          ) : undefined
        }
        contentClassName="w-[min(96vw,44rem)] max-w-3xl"
        footer={
          <div className="flex w-full flex-wrap items-center justify-end gap-2">
            {activeTrace?.session_accessible && activeTrace.session_id && (
              <Button
                variant="outline"
                size="sm"
                render={
                  <Link href={`/playground?session=${encodeURIComponent(activeTrace.session_id)}`} />
                }
              >
                <ExternalLink aria-hidden="true" />
                <span>Open Session</span>
              </Button>
            )}

            {replayHref ? (
              <Button variant="outline" size="sm" render={<Link href={replayHref} />}>
                <Play aria-hidden="true" />
                <span>Replay in Playground</span>
              </Button>
            ) : (
              <Button variant="outline" size="sm" disabled>
                <Play aria-hidden="true" />
                Replay in Playground
              </Button>
            )}

            {canSaveToEval && (
              <Button size="sm" onClick={() => setSaveEvalOpen(true)} className="cursor-pointer">
                <FlaskConical aria-hidden="true" />
                Save to Eval Dataset
              </Button>
            )}

            <Button variant="ghost" size="sm" onClick={onClose} className="cursor-pointer">
              Close
            </Button>
          </div>
        }
      >
        <div className="space-y-5">
          {loading && !activeTrace ? (
            <div className="flex items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
              <Loader2 className="size-4 animate-spin text-primary" aria-hidden="true" />
              Loading trace telemetry…
            </div>
          ) : error ? (
            <StatusBanner variant="error">{error}</StatusBanner>
          ) : activeTrace ? (
            <>
              {(activeTrace.error_code || activeTrace.abstention_reason) && (
                <div className="flex items-start gap-2.5 rounded-lg border border-destructive/30 bg-destructive-soft px-3.5 py-3">
                  <ShieldAlert
                    className="mt-0.5 size-4 shrink-0 text-destructive"
                    aria-hidden="true"
                  />
                  <div className="space-y-0.5 text-xs">
                    {activeTrace.error_code && (
                      <p className="font-semibold text-destructive">
                        Error Code: <span className="font-mono">{activeTrace.error_code}</span>
                      </p>
                    )}
                    {activeTrace.abstention_reason && (
                      <p className="text-foreground">
                        Reason: <span className="font-mono">{activeTrace.abstention_reason}</span>
                      </p>
                    )}
                  </div>
                </div>
              )}

              <MetricStrip columns={2}>
                <MetricStripItem
                  label="Source"
                  value={
                    activeTrace.source === "api"
                      ? `API (${activeTrace.api_key_prefix || "v1"})`
                      : activeTrace.actor_name || "Playground"
                  }
                  valueClassName="text-sm"
                />
                <MetricStripItem
                  label="Model / Provider"
                  value={activeTrace.model_id || "--"}
                  valueClassName="text-sm font-mono"
                  subtext={activeTrace.provider || undefined}
                />
                <MetricStripItem
                  label="Tokens (In / Out)"
                  value={`${activeTrace.input_tokens.toLocaleString()} / ${activeTrace.output_tokens.toLocaleString()}`}
                  valueClassName="text-sm font-mono"
                />
                <MetricStripItem
                  label="Grounding / Citations"
                  value={
                    activeTrace.grounding_score !== null
                      ? `${activeTrace.grounding_score}%`
                      : "--"
                  }
                  valueClassName="text-sm font-mono"
                  subtext={`${activeTrace.citations_count} citation${activeTrace.citations_count === 1 ? "" : "s"}`}
                />
              </MetricStrip>

              <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
                <div className="space-y-1 px-4 py-3">
                  <p className="text-[11px] font-medium text-muted-foreground">Query Preview</p>
                  {activeTrace.query_preview ? (
                    <p className="text-xs leading-relaxed break-words whitespace-pre-wrap text-foreground">
                      {activeTrace.query_preview}
                    </p>
                  ) : (
                    <p className="text-xs italic text-muted-foreground">
                      Telemetry only (captured before trace previews)
                    </p>
                  )}
                </div>

                <div className="space-y-1 px-4 py-3">
                  <p className="text-[11px] font-medium text-muted-foreground">Response Preview</p>
                  {activeTrace.response_preview ? (
                    <p className="text-xs leading-relaxed break-words whitespace-pre-wrap text-foreground">
                      {activeTrace.response_preview}
                    </p>
                  ) : (
                    <p className="text-xs italic text-muted-foreground">
                      {activeTrace.event_type === "retrieve"
                        ? "Retrieval-only request (no LLM response generated)."
                        : "Telemetry only (captured before trace previews)"}
                    </p>
                  )}
                </div>
              </div>

              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-foreground">Stage Latency Waterfall</h3>
                  <span className="font-mono text-xs text-muted-foreground tabular-nums">
                    Total: {formatDurationMs(activeTrace.latency_ms)}
                  </span>
                </div>

                {waterfallItems.length === 0 ? (
                  <p className="rounded-lg border border-border bg-card px-4 py-3 text-xs text-muted-foreground">
                    No per-stage timing breakdown recorded for this request.
                  </p>
                ) : (
                  <div className="overflow-hidden rounded-lg border border-border bg-card">
                    <Waterfall
                      aria-label="Query pipeline stage latency waterfall"
                      items={waterfallItems}
                      range={[0, rangeEnd]}
                      format={MS_FORMAT}
                      className="w-full text-xs"
                    >
                      <WaterfallHeaderRow className="grid grid-cols-[130px_78px_1fr] items-center border-b border-border bg-muted/30 px-3 py-2 text-[11px] font-medium text-muted-foreground">
                        <WaterfallColumnHeader>Stage</WaterfallColumnHeader>
                        <WaterfallColumnHeader className="text-right">Duration</WaterfallColumnHeader>
                        <WaterfallColumnHeader aria-label="Timeline" className="pl-3">
                          <WaterfallAxis maxTicks={4} className="relative h-4 text-[10px] font-mono" />
                        </WaterfallColumnHeader>
                      </WaterfallHeaderRow>
                      <div className="divide-y divide-border">
                        {waterfallItems.map((span) => {
                          const meta = stageByValue.get(span.value);
                          return (
                            <WaterfallRow
                              key={span.value}
                              value={span.value}
                              className="grid grid-cols-[130px_78px_1fr] items-center px-3 py-2 transition-colors outline-none hover:bg-muted/30 focus-visible:bg-muted/40 data-selected:bg-muted/50"
                            >
                              <WaterfallRowHeader className="truncate font-medium text-foreground">
                                {span.label}
                              </WaterfallRowHeader>
                              <WaterfallCell className="text-right font-mono text-[11px] text-muted-foreground tabular-nums">
                                {formatDurationMs(meta?.ms ?? span.duration)}
                              </WaterfallCell>
                              <WaterfallBar className="relative ml-3 h-4 rounded bg-muted/50 before:absolute before:inset-y-1 before:left-[var(--waterfall-start)] before:min-w-[3px] before:w-[var(--waterfall-size)] before:rounded-sm before:bg-primary before:content-['']" />
                            </WaterfallRow>
                          );
                        })}
                      </div>
                    </Waterfall>
                  </div>
                )}
              </div>

              {activeTrace.queried_kbs.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs font-medium text-muted-foreground">Queried KBs:</span>
                  {activeTrace.queried_kbs.map((kb) => (
                    <Link key={kb.id} href={`/knowledge-bases/${kb.id}`}>
                      <Badge variant="outline" className="hover:border-primary/50">
                        {kb.name}
                      </Badge>
                    </Link>
                  ))}
                </div>
              )}
            </>
          ) : null}
        </div>
      </InspectorDrawer>

      {canSaveToEval && activeTrace && activeTrace.kb_id && activeTrace.query_preview && (
        <SaveToEvalDialog
          open={saveEvalOpen}
          onOpenChange={setSaveEvalOpen}
          kbId={activeTrace.kb_id}
          kbName={activeTrace.kb_name || undefined}
          question={activeTrace.query_preview}
          answer={activeTrace.response_preview || ""}
          abstained={activeTrace.abstained}
          citations={[]}
        />
      )}
    </>
  );
}

export function TraceOutcomePill({ outcome }: { outcome: TraceOutcome }) {
  return (
    <Badge variant={outcomeVariant(outcome)} className="whitespace-nowrap">
      {outcome === "ok" && <Sparkles aria-hidden="true" />}
      {outcomeLabel(outcome)}
    </Badge>
  );
}
