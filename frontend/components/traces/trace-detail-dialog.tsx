"use client";

import React, { useEffect, useState } from "react";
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
import { StatusBanner } from "@/components/layout/page-shell";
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

function outcomeBadgeClass(outcome: TraceOutcome): string {
  switch (outcome) {
    case "ok":
      return "bg-green-soft text-green border-green/30";
    case "abstained":
      return "bg-gold-soft text-primary border-primary/30";
    case "guardrail_blocked":
      return "bg-destructive/10 text-destructive border-destructive/30";
    case "error":
      return "bg-destructive/15 text-destructive border-destructive/40";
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
  const waterfallBars = activeTrace
    ? computeStageWaterfallBars(activeTrace.stage_timings_ms, activeTrace.latency_ms)
    : [];
  const replayHref = activeTrace
    ? buildPlaygroundReplayHref({
        kbId: activeTrace.kb_id,
        eventType: activeTrace.event_type,
        queryPreview: activeTrace.query_preview,
      })
    : null;
  const canSaveToEval = Boolean(
    canEdit && activeTrace?.kb_id && activeTrace?.query_preview
  );

  return (
    <>
      <Dialog open={traceId !== null} onOpenChange={(open) => !open && onClose()}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle className="flex flex-wrap items-center gap-2">
              <span>Query Trace Inspector</span>
              {activeTrace && (
                <Badge
                  variant="outline"
                  className={`text-[11px] ${outcomeBadgeClass(activeTrace.outcome)}`}
                >
                  {outcomeLabel(activeTrace.outcome)}
                </Badge>
              )}
              {activeTrace?.cache_hit && (
                <Badge variant="outline" className="text-[11px] bg-green-soft text-green border-green/30">
                  Cache Hit
                </Badge>
              )}
            </DialogTitle>
            <DialogDescription>
              {activeTrace
                ? `${activeTrace.event_type === "retrieve" ? "Retrieval" : "Chat Completion"} · ${new Date(activeTrace.created_at).toLocaleString()}`
                : "Inspect query previews, stage timings, grounding score, and workspace routing."}
            </DialogDescription>
          </DialogHeader>

          <DialogBody className="space-y-5">
            {loading && !activeTrace ? (
              <div className="py-12 flex items-center justify-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="w-4 h-4 animate-spin text-primary" aria-hidden="true" />
                Loading trace telemetry...
              </div>
            ) : error ? (
              <StatusBanner variant="error">{error}</StatusBanner>
            ) : activeTrace ? (
              <>
                {(activeTrace.error_code || activeTrace.abstention_reason) && (
                  <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 flex items-start gap-2.5">
                    <ShieldAlert className="w-4 h-4 text-destructive shrink-0 mt-0.5" aria-hidden="true" />
                    <div className="text-xs space-y-0.5">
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

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="rounded-xl border border-border bg-muted/30 p-3.5 space-y-1.5">
                    <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                      Query Preview
                    </p>
                    {activeTrace.query_preview ? (
                      <p className="text-sm text-foreground whitespace-pre-wrap break-words">
                        {activeTrace.query_preview}
                      </p>
                    ) : (
                      <p className="text-xs italic text-muted-foreground">
                        Telemetry only (captured before trace previews)
                      </p>
                    )}
                  </div>

                  <div className="rounded-xl border border-border bg-muted/30 p-3.5 space-y-1.5">
                    <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                      Response Preview
                    </p>
                    {activeTrace.response_preview ? (
                      <p className="text-sm text-foreground whitespace-pre-wrap break-words">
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

                <div className="rounded-xl border border-border bg-card p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-semibold text-foreground uppercase tracking-wide">
                      Stage Latency Waterfall
                    </p>
                    <span className="text-xs font-mono text-muted-foreground">
                      Total: {formatDurationMs(activeTrace.latency_ms)}
                    </span>
                  </div>
                  {waterfallBars.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      No per-stage timing breakdown recorded for this request.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {waterfallBars.map((bar) => (
                        <div key={bar.stage} className="space-y-1">
                          <div className="flex items-center justify-between text-xs">
                            <span className="text-foreground font-medium">{bar.label}</span>
                            <span className="font-mono text-muted-foreground tabular-nums">
                              {formatDurationMs(bar.ms)} ({bar.widthPct}%)
                            </span>
                          </div>
                          <div className="h-2 w-full rounded-full bg-muted overflow-hidden">
                            <div
                              className="h-full rounded-full bg-primary transition-all"
                              style={{ width: `${Math.max(bar.ms > 0 ? 2 : 0, bar.widthPct)}%` }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                  <div className="rounded-xl border border-border bg-card p-3">
                    <p className="text-muted-foreground">Source</p>
                    <p className="font-medium text-foreground mt-1 truncate">
                      {activeTrace.source === "api"
                        ? `API Key (${activeTrace.api_key_prefix || "v1"})`
                        : activeTrace.actor_name || "Playground"}
                    </p>
                  </div>
                  <div className="rounded-xl border border-border bg-card p-3">
                    <p className="text-muted-foreground">Model / Provider</p>
                    <p className="font-medium text-foreground mt-1 truncate">
                      {activeTrace.model_id || "--"}
                    </p>
                    {activeTrace.provider && (
                      <p className="text-[11px] text-muted-foreground truncate">
                        {activeTrace.provider}
                      </p>
                    )}
                  </div>
                  <div className="rounded-xl border border-border bg-card p-3">
                    <p className="text-muted-foreground">Tokens (In / Out)</p>
                    <p className="font-medium text-foreground mt-1 font-mono tabular-nums">
                      {activeTrace.input_tokens} / {activeTrace.output_tokens}
                    </p>
                  </div>
                  <div className="rounded-xl border border-border bg-card p-3">
                    <p className="text-muted-foreground">Grounding / Citations</p>
                    <p className="font-medium text-foreground mt-1 tabular-nums">
                      {activeTrace.grounding_score !== null
                        ? `${activeTrace.grounding_score}%`
                        : "--"}{" "}
                      · {activeTrace.citations_count} cite{activeTrace.citations_count === 1 ? "" : "s"}
                    </p>
                  </div>
                </div>

                {activeTrace.queried_kbs.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-medium text-muted-foreground">Queried KBs:</span>
                    {activeTrace.queried_kbs.map((kb) => (
                      <Link key={kb.id} href={`/knowledge-bases/${kb.id}`}>
                        <Badge variant="outline" className="hover:border-primary/50 text-xs">
                          {kb.name}
                        </Badge>
                      </Link>
                    ))}
                  </div>
                )}
              </>
            ) : null}
          </DialogBody>

          <DialogFooter className="flex-wrap gap-2">
            {activeTrace?.session_accessible && activeTrace.session_id && (
              <Link href={`/playground?session=${encodeURIComponent(activeTrace.session_id)}`}>
                <Button variant="outline" size="sm" className="rounded-xl cursor-pointer">
                  <ExternalLink className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
                  Open Session
                </Button>
              </Link>
            )}

            {replayHref ? (
              <Link href={replayHref}>
                <Button variant="outline" size="sm" className="rounded-xl cursor-pointer">
                  <Play className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
                  Replay in Playground
                </Button>
              </Link>
            ) : (
              <Button variant="outline" size="sm" disabled className="rounded-xl">
                <Play className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
                Replay in Playground
              </Button>
            )}

            {canSaveToEval && (
              <Button
                size="sm"
                onClick={() => setSaveEvalOpen(true)}
                className="rounded-xl cursor-pointer"
              >
                <FlaskConical className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
                Save to Eval Dataset
              </Button>
            )}

            <Button variant="ghost" size="sm" onClick={onClose} className="rounded-xl cursor-pointer">
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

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
    <Badge variant="outline" className={`text-[11px] whitespace-nowrap ${outcomeBadgeClass(outcome)}`}>
      {outcome === "ok" && <Sparkles className="w-3 h-3 mr-1" aria-hidden="true" />}
      {outcomeLabel(outcome)}
    </Badge>
  );
}
