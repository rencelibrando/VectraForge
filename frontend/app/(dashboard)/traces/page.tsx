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
import { PageHeader, PageShell, StatusBanner } from "@/components/layout/page-shell";
import { TraceDetailDialog, TraceOutcomePill } from "@/components/traces/trace-detail-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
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
            className="rounded-xl cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
            Refresh
          </Button>
        }
      />

      {error && (
        <StatusBanner variant="error" onDismiss={() => setError(null)}>
          {error}
        </StatusBanner>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="border-border bg-card">
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <p className="text-xs font-medium text-muted-foreground">Matching Traces</p>
              <p className="text-2xl font-bold text-foreground tabular-nums mt-1">
                {summary?.total ?? 0}
              </p>
              <p className="text-xs text-muted-foreground mt-0.5 tabular-nums">
                {summary?.error_count ?? 0} error{(summary?.error_count ?? 0) === 1 ? "" : "s"}
              </p>
            </div>
            <div className="w-10 h-10 rounded-xl bg-muted flex items-center justify-center text-foreground">
              <Activity className="w-5 h-5" aria-hidden="true" />
            </div>
          </CardContent>
        </Card>

        <Card className="border-border bg-card">
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <p className="text-xs font-medium text-muted-foreground">Cache Hit Rate</p>
              <p className="text-2xl font-bold text-foreground tabular-nums mt-1">
                {summary ? `${summary.cache_hit_rate_pct}%` : "--"}
              </p>
              <p className="text-xs text-muted-foreground mt-0.5">Semantic cache bypass</p>
            </div>
            <div className="w-10 h-10 rounded-xl bg-green-soft flex items-center justify-center text-green">
              <DatabaseZap className="w-5 h-5" aria-hidden="true" />
            </div>
          </CardContent>
        </Card>

        <Card className="border-border bg-card">
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <p className="text-xs font-medium text-muted-foreground">Abstained / Blocked</p>
              <p className="text-2xl font-bold text-foreground tabular-nums mt-1">
                {abstainedOrBlocked}
              </p>
              <p className="text-xs text-muted-foreground mt-0.5 tabular-nums">
                {summary?.abstained_count ?? 0} abstained · {summary?.blocked_count ?? 0} blocked
              </p>
            </div>
            <div className="w-10 h-10 rounded-xl bg-gold-soft flex items-center justify-center text-primary">
              <ShieldAlert className="w-5 h-5" aria-hidden="true" />
            </div>
          </CardContent>
        </Card>

        <Card className="border-border bg-card">
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <p className="text-xs font-medium text-muted-foreground">p95 Latency</p>
              <p className="text-2xl font-bold text-foreground tabular-nums mt-1">
                {formatDurationMs(summary?.p95_latency_ms)}
              </p>
              <p className="text-xs text-muted-foreground mt-0.5">Across matching traces</p>
            </div>
            <div className="w-10 h-10 rounded-xl bg-muted flex items-center justify-center text-foreground">
              <Clock className="w-5 h-5" aria-hidden="true" />
            </div>
          </CardContent>
        </Card>
      </div>

      <Card className="border-border bg-card">
        <CardContent className="p-4 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="relative lg:col-span-2">
              <Search
                className="w-4 h-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <Input
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setOffset(0);
                }}
                placeholder="Search query preview, response, model, or error code..."
                aria-label="Search query traces"
                className="pl-9 rounded-xl"
              />
            </div>

            <SelectField
              ariaLabel="Filter by time window"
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

            <SelectField
              ariaLabel="Filter by Knowledge Base"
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

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <SelectField
              ariaLabel="Filter by traffic source"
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

            <SelectField
              ariaLabel="Filter by request type"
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

            <SelectField
              ariaLabel="Filter by outcome"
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

            <SelectField
              ariaLabel="Filter by cache hit"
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
        </CardContent>
      </Card>

      <Card className="border-border bg-card overflow-hidden">
        <CardContent className="p-0">
          {loading && traces.length === 0 ? (
            <div className="py-16 flex items-center justify-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="w-4 h-4 animate-spin text-primary" aria-hidden="true" />
              Loading query traces...
            </div>
          ) : traces.length === 0 ? (
            <div className="py-16 text-center px-4">
              <p className="text-sm font-medium text-foreground">No matching query traces</p>
              <p className="text-xs text-muted-foreground mt-1">
                Run a query in RAG Playground or call /v1/retrieve or /v1/chat to populate traces.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border bg-muted/40 text-left text-xs font-medium text-muted-foreground">
                    <th className="py-3 px-4">Time</th>
                    <th className="py-3 px-4">Query</th>
                    <th className="py-3 px-4">KB / Source</th>
                    <th className="py-3 px-4">Outcome</th>
                    <th className="py-3 px-4 text-right">Latency</th>
                    <th className="py-3 px-4 text-right">Grounding</th>
                    <th className="py-3 px-4 text-right">Tokens</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {traces.map((tr) => (
                    <tr
                      key={tr.id}
                      onClick={() => setSelectedTraceId(tr.id)}
                      className="hover:bg-accent/25 transition-colors cursor-pointer"
                    >
                      <td className="py-3 px-4 whitespace-nowrap text-xs text-muted-foreground tabular-nums">
                        {formatTraceTime(tr.created_at)}
                      </td>
                      <td className="py-3 px-4 max-w-[320px]">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedTraceId(tr.id);
                          }}
                          className="w-full text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded-md cursor-pointer"
                        >
                          <p className="text-sm font-medium text-foreground truncate">
                            {tr.query_preview || (
                              <span className="italic text-muted-foreground font-normal">
                                Telemetry only
                              </span>
                            )}
                          </p>
                        </button>
                        <div className="flex items-center gap-1.5 mt-0.5 text-[11px] text-muted-foreground">
                          <span>{tr.event_type === "retrieve" ? "Retrieve" : "Chat"}</span>
                          {tr.model_id && (
                            <>
                              <span>·</span>
                              <span className="truncate">{tr.model_id}</span>
                            </>
                          )}
                          {tr.cache_hit && (
                            <Badge variant="outline" className="text-[10px] py-0 px-1.5 bg-green-soft text-green border-green/30">
                              Cached
                            </Badge>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <p className="text-xs font-medium text-foreground truncate max-w-[160px]">
                          {tr.kb_name || "--"}
                        </p>
                        <p className="text-[11px] text-muted-foreground">
                          {tr.source === "api"
                            ? `API · ${tr.api_key_prefix || "key"}`
                            : tr.actor_name || "Playground"}
                        </p>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <TraceOutcomePill outcome={tr.outcome} />
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap text-right text-xs font-mono tabular-nums text-foreground">
                        {formatDurationMs(tr.latency_ms)}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap text-right text-xs font-mono tabular-nums text-muted-foreground">
                        {tr.grounding_score !== null ? `${tr.grounding_score}%` : "--"}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap text-right text-xs font-mono tabular-nums text-muted-foreground">
                        {tr.input_tokens + tr.output_tokens}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {total > PAGE_SIZE && (
            <div className="flex items-center justify-between border-t border-border px-4 py-3 text-xs text-muted-foreground">
              <span>
                Showing {offset + 1}-{Math.min(offset + traces.length, total)} of {total} traces
              </span>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={offset === 0}
                  onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                  className="h-7 px-2 rounded-lg cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
                  Prev
                </Button>
                <span className="tabular-nums">
                  Page {page} / {totalPages}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={offset + PAGE_SIZE >= total}
                  onClick={() => setOffset(offset + PAGE_SIZE)}
                  className="h-7 px-2 rounded-lg cursor-pointer"
                >
                  Next
                  <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <TraceDetailDialog
        workspaceId={activeWorkspaceId}
        traceId={selectedTraceId}
        canEdit={canEdit}
        onClose={() => setSelectedTraceId(null)}
      />
    </PageShell>
  );
}
