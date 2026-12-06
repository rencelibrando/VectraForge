"use client";

import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Eye,
  FileText,
  ShieldAlert,
  ShieldCheck,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  dedupeCitations,
  formatCitationLocation,
  formatSimilarityPercent,
} from "@/lib/citation-utils";
import type { CitationItem, RagAnalytics } from "@/types/rag-contracts";

interface SourcesGroundingDrawerProps {
  citations: CitationItem[];
  analytics: RagAnalytics | null;
  onPreviewDocument: (citation: CitationItem) => void;
  onClose?: () => void;
}

export function SourcesGroundingDrawer({
  citations,
  analytics,
  onPreviewDocument,
  onClose,
}: SourcesGroundingDrawerProps) {
  const uniqueCitations = dedupeCitations(citations);
  const verdicts = analytics?.grounding_verdicts ?? [];
  const hasGroundingScore =
    analytics?.grounding_score !== null && analytics?.grounding_score !== undefined;

  const entailedCount = verdicts.filter((v) => v.verdict === "entailed").length;
  const neutralCount = verdicts.filter((v) => v.verdict === "neutral").length;
  const contradictedCount = verdicts.filter((v) => v.verdict === "contradicted").length;

  return (
    <div className="flex flex-col h-full bg-card border-l border-border">
      <div className="px-4 py-3 border-b border-border flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <BookOpen className="w-4 h-4 text-primary shrink-0" />
          <h2 className="text-xs font-semibold uppercase tracking-wider text-foreground truncate">
            Sources &amp; Grounding
          </h2>
          <Badge variant="secondary" className="text-[10px] font-mono px-1.5 py-0">
            {uniqueCitations.length}
          </Badge>
        </div>
        {onClose && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onClose}
            className="h-7 w-7 p-0 rounded-lg cursor-pointer"
            title="Close drawer"
          >
            <X className="w-3.5 h-3.5" />
          </Button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto custom-scrollbar p-3.5 space-y-4">
        {/* Grounding & Guardrail Summary */}
        {(hasGroundingScore || analytics?.abstained) && (
          <div className="rounded-xl border border-border/80 bg-muted/25 p-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                {analytics?.grounding_status === "grounded" ? (
                  <ShieldCheck className="w-3.5 h-3.5 text-green" aria-hidden="true" />
                ) : (
                  <ShieldAlert className="w-3.5 h-3.5 text-gold" aria-hidden="true" />
                )}
                Faithfulness Audit
              </span>
              {hasGroundingScore && (
                <Badge
                  variant="outline"
                  className={
                    analytics?.grounding_status === "grounded"
                      ? "bg-green-soft text-green border-green/30 font-mono text-[11px]"
                      : "bg-gold-soft text-gold border-gold/30 font-mono text-[11px]"
                  }
                >
                  {Number(analytics?.grounding_score).toFixed(1)}%
                </Badge>
              )}
            </div>

            {analytics?.abstained && (
              <div className="rounded-lg bg-gold-soft border border-gold/30 px-2.5 py-2 text-[11px] text-foreground">
                Guardrail abstained ({analytics.abstention_reason || "policy_fallback"}).
              </div>
            )}

            {verdicts.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center gap-2 text-[10px] font-mono text-muted-foreground">
                  <span className="text-green">
                    {entailedCount} entailed
                  </span>
                  <span>&middot;</span>
                  <span>{neutralCount} neutral</span>
                  <span>&middot;</span>
                  <span className="text-destructive">{contradictedCount} contradicted</span>
                </div>
                <div className="space-y-1.5 max-h-56 overflow-y-auto pr-0.5">
                  {verdicts.map((item, idx) => (
                    <div
                      key={`${idx}-${item.claim.slice(0, 24)}`}
                      className="rounded-lg border border-border/60 bg-background/70 p-2 space-y-1"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-[11px] text-foreground leading-snug">{item.claim}</p>
                        <Badge
                          variant="outline"
                          className={
                            item.verdict === "entailed"
                              ? "text-[9px] shrink-0 bg-green-soft text-green border-green/30"
                              : item.verdict === "contradicted"
                                ? "text-[9px] shrink-0 bg-destructive-soft text-destructive border-destructive/30"
                                : "text-[9px] shrink-0 bg-muted text-muted-foreground"
                          }
                        >
                          {item.verdict}
                        </Badge>
                      </div>
                      {item.rationale && (
                        <p className="text-[10px] text-muted-foreground leading-snug">
                          {item.rationale}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Cited Chunks */}
        {uniqueCitations.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border/80 p-5 text-center space-y-1.5">
            <FileText className="w-6 h-6 text-muted-foreground/60 mx-auto" />
            <p className="text-xs font-medium text-foreground">No citations selected</p>
            <p className="text-[11px] text-muted-foreground">
              Send a query or click an assistant reply to inspect its retrieved document excerpts.
            </p>
          </div>
        ) : (
          <div className="space-y-2.5">
            {uniqueCitations.map((cit, idx) => {
              const loc = formatCitationLocation(cit);
              return (
                <div
                  key={cit.chunk_id}
                  className="rounded-xl border border-border/80 bg-muted/20 p-3 space-y-2 hover:border-primary/40 transition-colors"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="inline-flex items-center justify-center w-5 h-5 rounded-md bg-primary/10 text-primary text-[10px] font-mono font-semibold shrink-0">
                          {idx + 1}
                        </span>
                        <p
                          className="text-xs font-semibold text-foreground truncate"
                          title={cit.filename}
                        >
                          {cit.filename}
                        </p>
                      </div>
                      {loc && (
                        <p className="text-[10px] text-muted-foreground mt-0.5 pl-6.5">{loc}</p>
                      )}
                      {cit.kb_name && (
                        <div className="pl-6.5 mt-1">
                          <Badge
                            variant="outline"
                            className="text-[9px] px-1.5 py-0 h-4 bg-blue-soft text-blue-text border-border"
                          >
                            {cit.kb_name}
                          </Badge>
                        </div>
                      )}
                    </div>
                    <Badge
                      variant="outline"
                      className="font-mono text-[10px] shrink-0 bg-green-soft text-green border-green/30"
                    >
                      {formatSimilarityPercent(cit.similarity)}
                    </Badge>
                  </div>

                  {cit.excerpt && (
                    <p className="text-[11px] text-muted-foreground leading-relaxed line-clamp-5">
                      {cit.excerpt}
                    </p>
                  )}

                  <div className="flex items-center justify-between pt-1">
                    <span className="text-[10px] font-mono text-muted-foreground truncate max-w-[140px]">
                      {cit.chunk_id}
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => onPreviewDocument(cit)}
                      className="h-7 px-2.5 text-[11px] rounded-lg cursor-pointer"
                    >
                      <Eye className="w-3 h-3 mr-1" />
                      Preview
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Turn Telemetry Footer */}
        {analytics && (
          <div className="rounded-xl border border-border/60 bg-muted/15 p-3 text-[11px] space-y-2 text-muted-foreground">
            <div className="flex items-center justify-between gap-2">
              <p className="font-semibold text-foreground text-[11px] flex items-center gap-1.5">
                {analytics.abstained ? (
                  <AlertTriangle className="w-3.5 h-3.5 text-gold" aria-hidden="true" />
                ) : (
                  <CheckCircle2 className="w-3.5 h-3.5 text-green" aria-hidden="true" />
                )}
                Run Telemetry
              </p>
              {analytics.cache_hit && (
                <Badge
                  variant="outline"
                  className="text-[10px] px-1.5 py-0 bg-green-soft text-green border-green/30"
                >
                  Semantic Cache Hit
                </Badge>
              )}
            </div>
            {analytics.rewritten_query && (
              <div className="rounded-lg border border-border/60 bg-background/70 px-2.5 py-1.5 space-y-0.5">
                <span className="text-[10px] font-medium text-foreground">
                  Rewritten Search Query
                </span>
                <p className="text-[10px] font-mono text-muted-foreground break-words">
                  {analytics.rewritten_query}
                </p>
              </div>
            )}
            <div className="grid grid-cols-2 gap-1.5 font-mono text-[10px]">
              <span>Latency: {analytics.latency_ms}ms</span>
              <span>Reranker: {analytics.reranker || "none"}</span>
              <span>In Tokens: {analytics.input_tokens}</span>
              <span>Out Tokens: {analytics.output_tokens}</span>
              {analytics.ttft_ms !== null && analytics.ttft_ms !== undefined && (
                <span>TTFT: {analytics.ttft_ms}ms</span>
              )}
              {analytics.queue_wait_ms !== null && analytics.queue_wait_ms !== undefined && (
                <span>Queue Wait: {analytics.queue_wait_ms}ms</span>
              )}
            </div>
            {analytics.stage_timings_ms && Object.keys(analytics.stage_timings_ms).length > 0 && (
              <div className="space-y-1 pt-1 border-t border-border/50">
                <span className="text-[10px] font-medium text-foreground block">
                  Stage Latency Waterfall
                </span>
                <div className="space-y-1">
                  {Object.entries(analytics.stage_timings_ms)
                    .filter(([, ms]) => Number(ms) > 0)
                    .map(([stage, ms]) => {
                      const pct = analytics.latency_ms > 0
                        ? Math.min(100, Math.max(4, Math.round((Number(ms) / analytics.latency_ms) * 100)))
                        : 8;
                      return (
                        <div key={stage} className="space-y-0.5">
                          <div className="flex items-center justify-between text-[10px] font-mono">
                            <span className="truncate">{stage}</span>
                            <span>{ms}ms</span>
                          </div>
                          <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
                            <div
                              className="h-full rounded-full bg-primary/80"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                </div>
              </div>
            )}
            {(analytics.provider || analytics.model_id) && (
              <p className="text-[10px] font-mono truncate">
                Model: {[analytics.provider, analytics.model_id].filter(Boolean).join(" / ")}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
