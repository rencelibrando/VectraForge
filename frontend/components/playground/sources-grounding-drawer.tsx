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
    analytics?.grounding_score !== null &&
    analytics?.grounding_score !== undefined;

  const entailedCount = verdicts.filter((v) => v.verdict === "entailed").length;
  const neutralCount = verdicts.filter((v) => v.verdict === "neutral").length;
  const contradictedCount = verdicts.filter(
    (v) => v.verdict === "contradicted"
  ).length;

  return (
    <div className="flex h-full flex-col border-l border-border bg-background">
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border px-4">
        <div className="flex min-w-0 items-center gap-2">
          <BookOpen
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          <h2 className="truncate text-xs font-semibold text-foreground">
            Sources &amp; Grounding
          </h2>
          <Badge
            variant="secondary"
            className="px-1.5 font-mono text-[10px] tabular-nums"
          >
            {uniqueCitations.length}
          </Badge>
        </div>
        {onClose ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={onClose}
            aria-label="Close sources drawer"
          >
            <X className="size-3.5" aria-hidden="true" />
          </Button>
        ) : null}
      </div>

      <div className="custom-scrollbar flex-1 divide-y divide-border overflow-y-auto">
        {hasGroundingScore || analytics?.abstained ? (
          <section className="space-y-2.5 px-4 py-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
                {analytics?.grounding_status === "grounded" ? (
                  <ShieldCheck
                    className="size-3.5 text-green"
                    aria-hidden="true"
                  />
                ) : (
                  <ShieldAlert
                    className="size-3.5 text-gold"
                    aria-hidden="true"
                  />
                )}
                Faithfulness Audit
              </span>
              {hasGroundingScore ? (
                <Badge
                  variant={
                    analytics?.grounding_status === "grounded"
                      ? "success"
                      : "warning"
                  }
                  className="font-mono text-[10px] tabular-nums"
                >
                  {Number(analytics?.grounding_score).toFixed(1)}%
                </Badge>
              ) : null}
            </div>

            {analytics?.abstained ? (
              <div className="rounded-md border border-gold/25 bg-gold-soft px-2.5 py-2 text-[11px] text-foreground">
                Guardrail abstained (
                {analytics.abstention_reason || "policy_fallback"}).
              </div>
            ) : null}

            {verdicts.length > 0 ? (
              <div className="space-y-2">
                <div className="flex items-center gap-2 font-mono text-[10px] text-muted-foreground tabular-nums">
                  <span className="text-green">{entailedCount} entailed</span>
                  <span>·</span>
                  <span>{neutralCount} neutral</span>
                  <span>·</span>
                  <span className="text-destructive">
                    {contradictedCount} contradicted
                  </span>
                </div>
                <div className="max-h-56 divide-y divide-border overflow-y-auto border-t border-border">
                  {verdicts.map((item, idx) => (
                    <div
                      key={`${idx}-${item.claim.slice(0, 24)}`}
                      className="space-y-1 py-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-[11px] leading-snug text-foreground">
                          {item.claim}
                        </p>
                        <Badge
                          variant={
                            item.verdict === "entailed"
                              ? "success"
                              : item.verdict === "contradicted"
                                ? "destructive"
                                : "secondary"
                          }
                          className="shrink-0 text-[9px]"
                        >
                          {item.verdict}
                        </Badge>
                      </div>
                      {item.rationale ? (
                        <p className="text-[10px] leading-snug text-muted-foreground">
                          {item.rationale}
                        </p>
                      ) : null}
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </section>
        ) : null}

        <section>
          <div className="bg-muted/20 px-4 py-1.5 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
            Cited Excerpts
          </div>
          {uniqueCitations.length === 0 ? (
            <div className="space-y-1.5 px-4 py-8 text-center">
              <FileText
                className="mx-auto size-5 text-muted-foreground/50"
                aria-hidden="true"
              />
              <p className="text-xs font-medium text-foreground">
                No citations selected
              </p>
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                Send a query or select an assistant reply to inspect its
                retrieved document excerpts.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-border">
              {uniqueCitations.map((cit, idx) => {
                const loc = formatCitationLocation(cit);
                return (
                  <div
                    key={cit.chunk_id}
                    className="space-y-2 px-4 py-3 transition-colors hover:bg-muted/25"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="inline-flex size-4.5 shrink-0 items-center justify-center rounded bg-muted font-mono text-[10px] font-semibold text-foreground tabular-nums">
                            {idx + 1}
                          </span>
                          <p
                            className="truncate text-xs font-medium text-foreground"
                            title={cit.filename}
                          >
                            {cit.filename}
                          </p>
                        </div>
                        {loc ? (
                          <p className="mt-0.5 pl-6 text-[10px] text-muted-foreground">
                            {loc}
                          </p>
                        ) : null}
                        {cit.kb_name ? (
                          <div className="mt-1 pl-6">
                            <Badge variant="info" className="h-4 px-1.5 text-[9px]">
                              {cit.kb_name}
                            </Badge>
                          </div>
                        ) : null}
                      </div>
                      <Badge
                        variant="success"
                        className="shrink-0 font-mono text-[10px] tabular-nums"
                      >
                        {formatSimilarityPercent(cit.similarity)}
                      </Badge>
                    </div>

                    {cit.excerpt ? (
                      <p className="line-clamp-5 text-[11px] leading-relaxed text-muted-foreground">
                        {cit.excerpt}
                      </p>
                    ) : null}

                    <div className="flex items-center justify-between pt-0.5">
                      <span className="max-w-[140px] truncate font-mono text-[10px] text-muted-foreground">
                        {cit.chunk_id}
                      </span>
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        onClick={() => onPreviewDocument(cit)}
                      >
                        <Eye className="size-3" aria-hidden="true" />
                        Preview
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {analytics ? (
          <section className="space-y-2.5 px-4 py-3.5 text-[11px] text-muted-foreground">
            <div className="flex items-center justify-between gap-2">
              <p className="flex items-center gap-1.5 text-[11px] font-semibold text-foreground">
                {analytics.abstained ? (
                  <AlertTriangle
                    className="size-3.5 text-gold"
                    aria-hidden="true"
                  />
                ) : (
                  <CheckCircle2
                    className="size-3.5 text-green"
                    aria-hidden="true"
                  />
                )}
                Run Telemetry
              </p>
              {analytics.cache_hit ? (
                <Badge variant="success" className="text-[10px]">
                  Cache Hit
                </Badge>
              ) : null}
            </div>

            {analytics.rewritten_query ? (
              <div className="space-y-0.5 border-l-2 border-border pl-2.5">
                <span className="text-[10px] font-medium text-foreground">
                  Rewritten Search Query
                </span>
                <p className="font-mono text-[10px] break-words text-muted-foreground">
                  {analytics.rewritten_query}
                </p>
              </div>
            ) : null}

            <div className="grid grid-cols-2 gap-1.5 font-mono text-[10px] tabular-nums">
              <span>Latency: {analytics.latency_ms}ms</span>
              <span>Reranker: {analytics.reranker || "none"}</span>
              <span>In Tokens: {analytics.input_tokens}</span>
              <span>Out Tokens: {analytics.output_tokens}</span>
              {analytics.ttft_ms !== null && analytics.ttft_ms !== undefined ? (
                <span>TTFT: {analytics.ttft_ms}ms</span>
              ) : null}
              {analytics.queue_wait_ms !== null &&
              analytics.queue_wait_ms !== undefined ? (
                <span>Queue Wait: {analytics.queue_wait_ms}ms</span>
              ) : null}
            </div>

            {analytics.stage_timings_ms &&
            Object.keys(analytics.stage_timings_ms).length > 0 ? (
              <div className="space-y-1.5 border-t border-border pt-2.5">
                <span className="block text-[10px] font-medium text-foreground">
                  Stage Latency Waterfall
                </span>
                <div className="space-y-1.5">
                  {Object.entries(analytics.stage_timings_ms)
                    .filter(([, ms]) => Number(ms) > 0)
                    .map(([stage, ms]) => {
                      const pct =
                        analytics.latency_ms > 0
                          ? Math.min(
                              100,
                              Math.max(
                                4,
                                Math.round(
                                  (Number(ms) / analytics.latency_ms) * 100
                                )
                              )
                            )
                          : 8;
                      return (
                        <div key={stage} className="space-y-0.5">
                          <div className="flex items-center justify-between font-mono text-[10px] tabular-nums">
                            <span className="truncate">{stage}</span>
                            <span>{ms}ms</span>
                          </div>
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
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
            ) : null}

            {analytics.provider || analytics.model_id ? (
              <p className="truncate font-mono text-[10px]">
                Model:{" "}
                {[analytics.provider, analytics.model_id]
                  .filter(Boolean)
                  .join(" / ")}
              </p>
            ) : null}
          </section>
        ) : null}
      </div>
    </div>
  );
}
