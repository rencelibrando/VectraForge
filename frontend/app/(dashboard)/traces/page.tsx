"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  ChevronLeft,
  ChevronRight,
  Clock,
  DatabaseZap,
  Loader2,
  RefreshCw,
  Search,
  ShieldAlert,
} from "lucide-react";
import {
  DataTableShell,
  FilterToolbar,
  MetricStrip,
  MetricStripItem,
  PageHeader,
  PageShell,
  StatusBanner,
} from "@/components/layout/page-shell";
import { TraceDetailDialog, TraceOutcomePill } from "@/components/traces/trace-detail-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select";
import { useWorkspace } from "@/context/workspace-context";
import { ApiError, apiFetch } from "@/lib/api-client";
import { formatDurationMs } from "@/lib/team-ops";
import type {
  QueryTraceItem,
  QueryTracesListResponse,
  QueryTracesSummary,
} from "@/types/rag-contracts";

const PAGE_SIZE = 25;

function formatTraceTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "--";
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export default function QueryTracesPage() {
  const { activeWorkspaceId, canEdit, knowledgeBases } = useWorkspace();
  return (
    <QueryTracesContent
      key={activeWorkspaceId || "none"}
      activeWorkspaceId={activeWorkspaceId}
      canEdit={canEdit}
      knowledgeBases={knowledgeBases}
    />
  );
}

function QueryTracesContent({
  activeWorkspaceId,
  canEdit,
  knowledgeBases,
}: Pick<ReturnType<typeof useWorkspace>, "activeWorkspaceId" | "canEdit" | "knowledgeBases">) {
  const [days, setDays] = useState("7");
  const [kbId, setKbId] = useState("all");
  const [source, setSource] = useState("all");
  const [eventType, setEventType] = useState("all");
  const [outcome, setOutcome] = useState("all");
  const [cacheHit, setCacheHit] = useState("all");
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [offset, setOffset] = useState(0);

  const [traces, setTraces] = useState<QueryTraceItem[]>([]);
  const [total, setTotal] = useState(0);
  const [summary, setSummary] = useState<QueryTracesSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedTraceId, setSelectedTraceId] = useState<string | null>(null);
  const reqSeqRef = useRef(0);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search), 250);
    return () => clearTimeout(timer);
  }, [search]);

  const loadTraces = useCallback(async () => {
    if (!activeWorkspaceId) return;
    const reqId = ++reqSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      qs.set("limit", String(PAGE_SIZE));
      qs.set("offset", String(offset));
      qs.set("days", days);
      if (kbId !== "all") qs.set("kb_id", kbId);
      if (source !== "all") qs.set("source", source);
      if (eventType !== "all") qs.set("event_type", eventType);
      if (outcome !== "all") qs.set("outcome", outcome);
      if (cacheHit !== "all") qs.set("cache_hit", cacheHit);
      if (debouncedSearch.trim()) qs.set("search", debouncedSearch.trim());

      const res = await apiFetch<QueryTracesListResponse>(`/api/traces?${qs.toString()}`, {
        workspaceId: activeWorkspaceId,
      });
      if (reqId !== reqSeqRef.current) return;
      setTraces(res.traces);
      setTotal(res.total);
      setSummary(res.summary);
    } catch (err) {
      if (reqId !== reqSeqRef.current) return;
      setError(err instanceof ApiError ? err.message : "Failed to load query traces.");
    } finally {
      if (reqId === reqSeqRef.current) setLoading(false);
    }
  }, [activeWorkspaceId, cacheHit, days, debouncedSearch, eventType, kbId, offset, outcome, source]);

  useEffect(() => {
    let active = true;
    const run = async () => {
      if (!active) return;
      await loadTraces();
    };
    void run();
    return () => {
      active = false;
    };
  }, [loadTraces]);

  const page = Math.floor(offset / PAGE_SIZE) + 1;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const abstainedOrBlocked = (summary?.abstained_count ?? 0) + (summary?.blocked_count ?? 0);

  return (
    <PageShell width="wide">
      <PageHeader
        title="Query Traces"
        description="Inspect individual Playground and /v1 API RAG executions, diagnose latency stages and guardrail blocks, and promote failing queries into Eval Studio."
        actions={
          <Button
            variant="outline"
            size="sm"
            onClick={() => void loadTraces()}
            className="cursor-pointer"
          >
            <RefreshCw className={loading ? "animate-spin" : undefined} aria-hidden="true" />
            Refresh
          </Button>
        }
      />

      {error && (
        <StatusBanner variant="error" onDismiss={() => setError(null)}>
          {error}
        </StatusBanner>
      )}

      <MetricStrip columns={4}>
        <MetricStripItem
          label="Matching Traces"
          value={(summary?.total ?? 0).toLocaleString()}
          subtext={`${summary?.error_count ?? 0} error${(summary?.error_count ?? 0) === 1 ? "" : "s"}`}
          icon={<Activity className="size-3.5" aria-hidden="true" />}
        />
        <MetricStripItem
          label="Cache Hit Rate"
          value={summary ? `${summary.cache_hit_rate_pct}%` : "--"}
          subtext="Semantic cache bypass"
          icon={<DatabaseZap className="size-3.5" aria-hidden="true" />}
        />
        <MetricStripItem
          label="Abstained / Blocked"
          value={abstainedOrBlocked.toLocaleString()}
          subtext={`${summary?.abstained_count ?? 0} abstained · ${summary?.blocked_count ?? 0} blocked`}
          icon={<ShieldAlert className="size-3.5" aria-hidden="true" />}
        />
        <MetricStripItem
          label="p95 Latency"
          value={formatDurationMs(summary?.p95_latency_ms)}
          subtext="Across matching traces"
          icon={<Clock className="size-3.5" aria-hidden="true" />}
        />
      </MetricStrip>

      <div className="space-y-2.5">
        <FilterToolbar className="items-stretch">
          <div className="relative min-w-[220px] flex-1">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setOffset(0);
              }}
              placeholder="Search query preview, response, model, or error code…"
              aria-label="Search query traces"
              className="bg-card pl-8"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="w-36">
              <SelectField
                ariaLabel="Filter by time window"
                size="sm"
                value={days}
                onValueChange={(v) => {
                  setDays(v);
                  setOffset(0);
                }}
                options={[
                  { value: "7", label: "Last 7 Days" },
                  { value: "30", label: "Last 30 Days" },
                  { value: "all", label: "All Time" },
                ]}
              />
            </div>

            <div className="w-44">
              <SelectField
                ariaLabel="Filter by Knowledge Base"
                size="sm"
                value={kbId}
                onValueChange={(v) => {
                  setKbId(v);
                  setOffset(0);
                }}
                options={[
                  { value: "all", label: "All Knowledge Bases" },
                  ...knowledgeBases.map((kb) => ({ value: kb.id, label: kb.name })),
                ]}
              />
            </div>

            <div className="w-36">
              <SelectField
                ariaLabel="Filter by traffic source"
                size="sm"
                value={source}
                onValueChange={(v) => {
                  setSource(v);
                  setOffset(0);
                }}
                options={[
                  { value: "all", label: "All Sources" },
                  { value: "playground", label: "Playground" },
                  { value: "api", label: "API (/v1)" },
                ]}
              />
            </div>

            <div className="w-40">
              <SelectField
                ariaLabel="Filter by request type"
                size="sm"
                value={eventType}
                onValueChange={(v) => {
                  setEventType(v);
                  setOffset(0);
                }}
                options={[
                  { value: "all", label: "Chat & Retrieve" },
                  { value: "chat_completion", label: "Chat Completion" },
                  { value: "retrieve", label: "Retrieve Only" },
                ]}
              />
            </div>

            <div className="w-40">
              <SelectField
                ariaLabel="Filter by outcome"
                size="sm"
                value={outcome}
                onValueChange={(v) => {
                  setOutcome(v);
                  setOffset(0);
                }}
                options={[
                  { value: "all", label: "All Outcomes" },
                  { value: "ok", label: "OK" },
                  { value: "abstained", label: "Abstained" },
                  { value: "guardrail_blocked", label: "Guardrail Blocked" },
                  { value: "error", label: "Error" },
                ]}
              />
            </div>

            <div className="w-32">
              <SelectField
                ariaLabel="Filter by cache hit"
                size="sm"
                value={cacheHit}
                onValueChange={(v) => {
                  setCacheHit(v);
                  setOffset(0);
                }}
                options={[
                  { value: "all", label: "Cache: All" },
                  { value: "true", label: "Cache Hit" },
                  { value: "false", label: "Cache Miss" },
                ]}
              />
            </div>
          </div>
        </FilterToolbar>
      </div>

      <DataTableShell
        loading={loading && traces.length === 0}
        loadingState={
          <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
            <Loader2 className="size-4 animate-spin text-primary" aria-hidden="true" />
            Loading query traces…
          </div>
        }
        empty={!loading && traces.length === 0}
        emptyState={
          <div className="space-y-1">
            <p className="text-sm font-medium text-foreground">No matching query traces</p>
            <p className="text-xs text-muted-foreground">
              Run a query in RAG Playground or call /v1/retrieve or /v1/chat to populate traces.
            </p>
          </div>
        }
        footer={
          total > PAGE_SIZE ? (
            <>
              <span className="tabular-nums">
                Showing {offset + 1}-{Math.min(offset + traces.length, total)} of {total} traces
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  size="xs"
                  variant="outline"
                  disabled={offset === 0}
                  onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                  className="cursor-pointer"
                >
                  <ChevronLeft aria-hidden="true" />
                  Prev
                </Button>
                <span className="px-1 font-mono tabular-nums">
                  {page} / {totalPages}
                </span>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={offset + PAGE_SIZE >= total}
                  onClick={() => setOffset(offset + PAGE_SIZE)}
                  className="cursor-pointer"
                >
                  Next
                  <ChevronRight aria-hidden="true" />
                </Button>
              </div>
            </>
          ) : undefined
        }
      >
        <table className="w-full min-w-[780px] border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-border bg-muted/30 text-[11px] font-medium text-muted-foreground">
              <th scope="col" className="px-4 py-2.5 font-medium">
                Time
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                Query
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                KB / Source
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                Outcome
              </th>
              <th scope="col" className="px-4 py-2.5 text-right font-medium">
                Latency
              </th>
              <th scope="col" className="px-4 py-2.5 text-right font-medium">
                Grounding
              </th>
              <th scope="col" className="px-4 py-2.5 text-right font-medium">
                Tokens
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {traces.map((tr) => (
              <tr
                key={tr.id}
                onClick={() => setSelectedTraceId(tr.id)}
                className="cursor-pointer transition-colors hover:bg-muted/40"
              >
                <td className="px-4 py-3 align-middle whitespace-nowrap text-muted-foreground tabular-nums">
                  {formatTraceTime(tr.created_at)}
                </td>
                <td className="max-w-[340px] px-4 py-3 align-middle">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedTraceId(tr.id);
                    }}
                    className="w-full cursor-pointer rounded text-left focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
                  >
                    <p className="truncate text-[13px] font-medium text-foreground">
                      {tr.query_preview || (
                        <span className="font-normal italic text-muted-foreground">
                          Telemetry only
                        </span>
                      )}
                    </p>
                  </button>
                  <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <span>{tr.event_type === "retrieve" ? "Retrieve" : "Chat"}</span>
                    {tr.model_id && (
                      <>
                        <span>&middot;</span>
                        <span className="truncate font-mono">{tr.model_id}</span>
                      </>
                    )}
                    {tr.cache_hit && (
                      <Badge variant="success" className="text-[10px]">
                        Cached
                      </Badge>
                    )}
                  </div>
                </td>
                <td className="px-4 py-3 align-middle whitespace-nowrap">
                  <p className="max-w-[160px] truncate font-medium text-foreground">
                    {tr.kb_name || "--"}
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    {tr.source === "api"
                      ? `API · ${tr.api_key_prefix || "key"}`
                      : tr.actor_name || "Playground"}
                  </p>
                </td>
                <td className="px-4 py-3 align-middle whitespace-nowrap">
                  <TraceOutcomePill outcome={tr.outcome} />
                </td>
                <td className="px-4 py-3 text-right align-middle font-mono whitespace-nowrap text-foreground tabular-nums">
                  {formatDurationMs(tr.latency_ms)}
                </td>
                <td className="px-4 py-3 text-right align-middle font-mono whitespace-nowrap text-muted-foreground tabular-nums">
                  {tr.grounding_score !== null ? `${tr.grounding_score}%` : "--"}
                </td>
                <td className="px-4 py-3 text-right align-middle font-mono whitespace-nowrap text-muted-foreground tabular-nums">
                  {(tr.input_tokens + tr.output_tokens).toLocaleString()}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </DataTableShell>

      <TraceDetailDialog
        workspaceId={activeWorkspaceId}
        traceId={selectedTraceId}
        canEdit={canEdit}
        onClose={() => setSelectedTraceId(null)}
      />
    </PageShell>
  );
}
