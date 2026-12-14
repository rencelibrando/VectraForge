"use client";

import { CheckCircle2, FileText, Layers, ShieldCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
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
import {
  LANDING_TRACE_STAGES,
  LANDING_TRACE_TOTAL_MS,
} from "@/lib/landing-content";

const MS_FORMAT = {
  style: "unit",
  unit: "millisecond",
  unitDisplay: "narrow",
} as const;

const WATERFALL_ITEMS: WaterfallData = LANDING_TRACE_STAGES.map((stage) => ({
  value: stage.value,
  label: stage.label,
  start: stage.start,
  duration: stage.duration,
}));

const INGESTION_PIPELINE_STEPS = [
  {
    label: "1. Parse & Clean",
    detail: "PaddleOCR PP-OCRv5 · PDF tables · PII scrubber",
    status: "14 segments",
  },
  {
    label: "2. Chunk Strategy",
    detail: "parent_child (tiktoken cl100k_base · 512 / 128 tokens)",
    status: "148 chunks",
  },
  {
    label: "3. Embed & Reuse",
    detail: "BAAI/bge-m3 (1024-d) · content-hash reuse enabled",
    status: "88% reused",
  },
  {
    label: "4. Atomic Index Swap",
    detail: "pgvector HNSW partial index + simple FTS tsvector",
    status: "index v4 live",
  },
] as const;

export function LandingShowcase() {
  return (
    <div className="overflow-hidden rounded-lg border border-border bg-card">
      <Tabs defaultValue="chat" className="gap-0">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 pt-1">
          <TabsList
            aria-label="VectraForge live architecture preview"
            className="w-auto border-b-0"
          >
            <TabsTrigger value="chat" className="h-9 px-2.5 text-xs">
              Grounded Chat
            </TabsTrigger>
            <TabsTrigger value="ingest" className="h-9 px-2.5 text-xs">
              Ingestion Job
            </TabsTrigger>
            <TabsTrigger value="trace" className="h-9 px-2.5 text-xs">
              Stage Trace
            </TabsTrigger>
          </TabsList>
          <span
            translate="no"
            className="hidden pb-1 font-mono text-[11px] text-muted-foreground sm:inline"
          >
            workspace: acme-security
          </span>
        </div>

        <TabsContent value="chat" className="divide-y divide-border p-0">
          <div className="space-y-1.5 px-4 py-3.5">
            <p className="font-mono text-[11px] uppercase tracking-wider text-muted-foreground">
              POST /v1/kbs/kb_security_docs/chat
            </p>
            <p className="text-[13px] font-medium text-foreground">
              What is the rotation cadence for production webhook signing
              secrets?
            </p>
          </div>

          <div className="space-y-3 bg-muted/20 px-4 py-4">
            <p className="text-[13px] leading-relaxed text-foreground">
              Production webhook signing secrets rotate every{" "}
              <span className="font-mono font-semibold tabular-nums">90</span>{" "}
              days with an overlapping verification window{" "}
              <span className="inline-flex rounded bg-citation px-1.5 py-0.5 font-mono text-[11px] font-medium text-primary">
                [1]
              </span>
              . All secrets are stored with workspace-bound AES-256-GCM AAD
              encryption and never returned in list responses{" "}
              <span className="inline-flex rounded bg-citation px-1.5 py-0.5 font-mono text-[11px] font-medium text-primary">
                [2]
              </span>
              .
            </p>

            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <Badge variant="success">
                <ShieldCheck className="size-3" aria-hidden="true" />
                NLI Grounded · 98%
              </Badge>
              <Badge variant="secondary" className="font-mono tabular-nums">
                Hybrid RRF · 0.94
              </Badge>
              <Badge variant="outline" className="font-mono tabular-nums">
                412 ms
              </Badge>
            </div>
          </div>

          <div className="divide-y divide-border px-4">
            <div className="flex items-center justify-between gap-3 py-2.5 text-xs">
              <div className="flex min-w-0 items-center gap-2">
                <FileText
                  className="size-3.5 shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
                <span translate="no" className="truncate font-mono text-foreground">
                  [1] security-policy.pdf
                </span>
              </div>
              <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
                p. 14 · score 0.94
              </span>
            </div>
            <div className="flex items-center justify-between gap-3 py-2.5 text-xs">
              <div className="flex min-w-0 items-center gap-2">
                <FileText
                  className="size-3.5 shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
                <span translate="no" className="truncate font-mono text-foreground">
                  [2] webhook-ops-runbook.md
                </span>
              </div>
              <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
                sec. 3.2 · score 0.91
              </span>
            </div>
          </div>
        </TabsContent>

        <TabsContent value="ingest" className="divide-y divide-border p-0">
          <div className="flex items-center justify-between gap-3 px-4 py-3.5">
            <div className="min-w-0">
              <p translate="no" className="truncate font-mono text-xs font-medium text-foreground">
                architecture-handbook-2026.pdf
              </p>
              <p className="text-[11px] text-muted-foreground">
                SHA-256 verified · private bucket · SKIP LOCKED worker
              </p>
            </div>
            <Badge variant="success">
              <CheckCircle2 className="size-3" aria-hidden="true" />
              Ready
            </Badge>
          </div>

          <div className="divide-y divide-border">
            {INGESTION_PIPELINE_STEPS.map((step) => (
              <div
                key={step.label}
                className="flex items-center justify-between gap-3 px-4 py-3"
              >
                <div className="min-w-0 space-y-0.5">
                  <p className="text-xs font-medium text-foreground">
                    {step.label}
                  </p>
                  <p className="truncate font-mono text-[11px] text-muted-foreground">
                    {step.detail}
                  </p>
                </div>
                <span className="shrink-0 font-mono text-[11px] font-medium text-primary tabular-nums">
                  {step.status}
                </span>
              </div>
            ))}
          </div>

          <div className="flex items-center justify-between bg-muted/25 px-4 py-2.5 text-[11px] text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <Layers className="size-3.5 text-primary" aria-hidden="true" />
              Segments cached in gzip for lossless re-indexing
            </span>
            <span className="font-mono tabular-nums">0 warnings</span>
          </div>
        </TabsContent>

        <TabsContent value="trace" className="p-0">
          <div className="flex items-center justify-between border-b border-border px-4 py-3">
            <div>
              <p className="text-xs font-medium text-foreground">
                Per-Stage Pipeline Latency
              </p>
              <p className="text-[11px] text-muted-foreground">
                Captured in Query Traces with stage_timings_ms
              </p>
            </div>
            <span className="font-mono text-xs font-semibold text-foreground tabular-nums">
              {LANDING_TRACE_TOTAL_MS} ms
            </span>
          </div>

          <Waterfall
            aria-label="Sample RAG pipeline stage latency waterfall"
            items={WATERFALL_ITEMS}
            range={[0, LANDING_TRACE_TOTAL_MS]}
            format={MS_FORMAT}
            className="w-full text-xs"
          >
            <WaterfallHeaderRow className="grid grid-cols-[120px_56px_1fr] items-center border-b border-border bg-muted/30 px-4 py-2 text-[11px] font-medium text-muted-foreground">
              <WaterfallColumnHeader>Stage</WaterfallColumnHeader>
              <WaterfallColumnHeader className="text-right">
                Time
              </WaterfallColumnHeader>
              <WaterfallColumnHeader aria-label="Timeline" className="pl-3">
                <WaterfallAxis
                  maxTicks={4}
                  className="relative h-4 font-mono text-[10px]"
                />
              </WaterfallColumnHeader>
            </WaterfallHeaderRow>
            <div className="divide-y divide-border">
              {WATERFALL_ITEMS.map((span) => (
                <WaterfallRow
                  key={span.value}
                  value={span.value}
                  className="grid grid-cols-[120px_56px_1fr] items-center px-4 py-2.5 transition-colors outline-none hover:bg-muted/30 focus-visible:bg-muted/40 data-selected:bg-muted/50"
                >
                  <WaterfallRowHeader className="truncate font-medium text-foreground">
                    {span.label}
                  </WaterfallRowHeader>
                  <WaterfallCell className="text-right font-mono text-[11px] text-muted-foreground tabular-nums">
                    {span.duration} ms
                  </WaterfallCell>
                  <WaterfallBar className="relative ml-3 h-4 rounded bg-muted/50 before:absolute before:inset-y-1 before:left-[var(--waterfall-start)] before:min-w-[3px] before:w-[var(--waterfall-size)] before:rounded-sm before:bg-primary before:content-['']" />
                </WaterfallRow>
              ))}
            </div>
          </Waterfall>
        </TabsContent>
      </Tabs>
    </div>
  );
}
