"use client";

import { useMemo, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  Activity,
  AlertCircle,
  BarChart3,
  Cpu,
  Database,
  FileCheck2,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select";
import type { KnowledgeBase } from "@/types/rag-contracts";
import type {
  AnalyticsDays,
  AnalyticsSource,
  GroundingBandMetric,
  IngestionStageMetric,
  WorkspaceAnalyticsOverviewResponse,
} from "./analytics-types";
import {
  AnalyticsSkeleton,
  AnalyticsTooltipBox,
  ChartCard,
  ChartEmptyState,
  SegmentedSwitch,
} from "./chart-primitives";

const DAYS_OPTIONS: Array<{ value: AnalyticsDays; label: string }> = [
  { value: "7", label: "7D" },
  { value: "30", label: "30D" },
  { value: "all", label: "All" },
];

const SOURCE_OPTIONS: Array<{ value: AnalyticsSource; label: string }> = [
  { value: "all", label: "All" },
  { value: "playground", label: "Playground" },
  { value: "api", label: "API /v1" },
];

const INGESTION_COLORS: Record<IngestionStageMetric["key"], string> = {
  ready: "var(--chart-2)",
  processing: "var(--chart-4)",
  error: "var(--chart-5)",
};

const GROUNDING_COLORS: Record<GroundingBandMetric["key"], string> = {
  high: "var(--chart-2)",
  medium: "var(--chart-4)",
  low: "var(--chart-5)",
};

const emptySubscribe = () => () => {};
function useIsClient(): boolean {
  return useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );
}

function formatCompactNumber(val: number): string {
  if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(1)}M`;
  if (val >= 1_000) return `${(val / 1_000).toFixed(1)}K`;
  return String(val);
}

interface DashboardAnalyticsSectionProps {
  data: WorkspaceAnalyticsOverviewResponse | null;
  knowledgeBases: KnowledgeBase[];
  days: AnalyticsDays;
  kbId: string;
  source: AnalyticsSource;
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  onDaysChange: (days: AnalyticsDays) => void;
  onKbChange: (kbId: string) => void;
  onSourceChange: (source: AnalyticsSource) => void;
  onRefresh: () => void;
}

export function DashboardAnalyticsSection({
  data,
  knowledgeBases,
  days,
  kbId,
  source,
  loading,
  refreshing,
  error,
  onDaysChange,
  onKbChange,
  onSourceChange,
  onRefresh,
}: DashboardAnalyticsSectionProps) {
  const router = useRouter();
  const isClient = useIsClient();
  const [rightPanelTab, setRightPanelTab] = useState<"kbs" | "grounding">("kbs");

  const hasQueryVolume = useMemo(
    () =>
      Boolean(
        data?.query_timeline.some(
          (pt) => pt.playground_queries > 0 || pt.api_queries > 0
        )
      ),
    [data]
  );

  const tokenChartData = useMemo(
    () =>
      (data?.tokens_by_model || []).map((row) => ({
        ...row,
        shortLabel:
          row.model_id.length > 20
            ? `${row.model_id.slice(0, 18)}…`
            : row.model_id,
      })),
    [data]
  );

  const ingestionPieData = useMemo(
    () => (data?.ingestion_health.stages || []).filter((s) => s.count > 0),
    [data]
  );

  const topKbChartData = useMemo(
    () =>
      (data?.top_knowledge_bases || []).slice(0, 6).map((kb) => ({
        ...kb,
        shortName: kb.name.length > 18 ? `${kb.name.slice(0, 16)}…` : kb.name,
        metricValue: kb.query_count > 0 ? kb.query_count : kb.chunk_count,
      })),
    [data]
  );

  const hasKbQueries = useMemo(
    () => (data?.top_knowledge_bases || []).some((k) => k.query_count > 0),
    [data]
  );

  return (
    <section aria-label="Workspace RAG Telemetry" className="space-y-4">
      {/* Filter Toolbar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
        <div className="flex items-center gap-2">
          <BarChart3 className="w-4 h-4 text-primary" />
          <h2 className="text-sm sm:text-base font-semibold text-foreground">
            Workspace RAG Telemetry
          </h2>
          {data?.generated_at && (
            <span className="hidden sm:inline text-[11px] text-muted-foreground">
              · Updated {new Date(data.generated_at).toLocaleTimeString()}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="w-44 sm:w-52">
            <SelectField
              ariaLabel="Filter analytics by Knowledge Base"
              size="sm"
              value={kbId}
              onValueChange={onKbChange}
              options={[
                { value: "all", label: "All Knowledge Bases" },
                ...knowledgeBases.map((kb) => ({ value: kb.id, label: kb.name })),
              ]}
            />
          </div>

          <SegmentedSwitch
            value={source}
            options={SOURCE_OPTIONS}
            onChange={onSourceChange}
            ariaLabel="Traffic source filter"
            disabled={loading}
          />

          <SegmentedSwitch
            value={days}
            options={DAYS_OPTIONS}
            onChange={onDaysChange}
            ariaLabel="Analytics time window"
            disabled={loading}
          />

          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loading || refreshing}
            onClick={onRefresh}
            className="h-8 px-2.5 rounded-xl text-xs cursor-pointer"
            aria-label="Refresh analytics"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`}
            />
          </Button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive flex items-center justify-between gap-2">
          <span className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            {error}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onRefresh}
            className="h-7 text-[11px] rounded-lg cursor-pointer"
          >
            Retry
          </Button>
        </div>
      )}

      {loading && !data ? (
        <AnalyticsSkeleton />
      ) : !data ? null : (
        <div className="space-y-4">
          {/* Row 1: Query Volume Timeline (7 cols) + Ingestion Pipeline Health (5 cols) */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
            <ChartCard
              className="xl:col-span-7"
              title="Query Volume Timeline"
              description="Playground vs. Developer API (/v1) retrieval & chat requests"
              icon={<Activity className="w-4 h-4 text-primary" />}
              ariaLabel="Query volume timeline chart"
              headerRight={
                <Badge variant="secondary" className="text-[10px] font-mono">
                  {data.summary.total_queries.toLocaleString()} total
                </Badge>
              }
            >
              {!hasQueryVolume ? (
                <ChartEmptyState
                  icon={<Activity className="w-7 h-7" />}
                  title="No queries logged in this window"
                  description="Run a test query in RAG Playground or call POST /v1/kbs/:kbId/chat to populate live traffic trends."
                  actionLabel="Open Playground"
                  onAction={() => router.push("/playground")}
                />
              ) : isClient ? (
                <div className="h-[235px] w-full min-w-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart
                      data={data.query_timeline}
                      margin={{ top: 8, right: 8, left: -18, bottom: 0 }}
                    >
                      <defs>
                        <linearGradient id="vfPlaygroundGrad" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="var(--chart-1)" stopOpacity={0.35} />
                          <stop offset="95%" stopColor="var(--chart-1)" stopOpacity={0.02} />
                        </linearGradient>
                        <linearGradient id="vfApiGrad" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="var(--chart-2)" stopOpacity={0.35} />
                          <stop offset="95%" stopColor="var(--chart-2)" stopOpacity={0.02} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" opacity={0.5} />
                      <XAxis
                        dataKey="label"
                        tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <YAxis
                        allowDecimals={false}
                        tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <Tooltip
                        content={({ active, payload }) => {
                          if (!active || !payload?.length) return null;
                          const pt = payload[0].payload;
                          return (
                            <AnalyticsTooltipBox
                              title={pt.label}
                              subtitle={pt.date}
                              rows={[
                                {
                                  label: "Playground",
                                  value: pt.playground_queries,
                                  color: "var(--chart-1)",
                                },
                                {
                                  label: "API /v1",
                                  value: pt.api_queries,
                                  color: "var(--chart-2)",
                                },
                                {
                                  label: "Chat Calls",
                                  value: pt.chat_calls,
                                },
                                {
                                  label: "Retrieve Calls",
                                  value: pt.retrieve_calls,
                                },
                              ]}
                            />
                          );
                        }}
                      />
                      <Area
                        type="monotone"
                        dataKey="playground_queries"
                        stackId="q"
                        stroke="var(--chart-1)"
                        strokeWidth={2}
                        fill="url(#vfPlaygroundGrad)"
                      />
                      <Area
                        type="monotone"
                        dataKey="api_queries"
                        stackId="q"
                        stroke="var(--chart-2)"
                        strokeWidth={2}
                        fill="url(#vfApiGrad)"
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              ) : null}
            </ChartCard>

            <ChartCard
              className="xl:col-span-5"
              title="Ingestion Pipeline Health"
              description="Document indexing status across ready, processing, and error stages"
              icon={<FileCheck2 className="w-4 h-4 text-primary" />}
              ariaLabel="Ingestion pipeline health chart"
              headerRight={
                data.ingestion_health.success_rate_percent !== null ? (
                  <Badge
                    variant="outline"
                    className="text-[10px] border-green/30 bg-green-soft text-green"
                  >
                    {data.ingestion_health.success_rate_percent}% success
                  </Badge>
                ) : null
              }
            >
              {data.summary.total_documents === 0 ? (
                <ChartEmptyState
                  icon={<FileCheck2 className="w-7 h-7" />}
                  title="No documents ingested yet"
                  description="Upload PDF, DOCX, CSV, XLSX, PPTX, HTML, JSON, or Markdown files to track ingestion pipeline health."
                  actionLabel="Upload Documents"
                  onAction={() => router.push("/knowledge-bases")}
                />
              ) : (
                <div className="flex flex-col sm:flex-row items-center gap-4 flex-1">
                  {isClient && (
                    <div className="w-[155px] h-[155px] shrink-0">
                      <ResponsiveContainer width="100%" height="100%">
                        <PieChart>
                          <Pie
                            data={ingestionPieData}
                            dataKey="count"
                            nameKey="label"
                            innerRadius={44}
                            outerRadius={68}
                            paddingAngle={3}
                            strokeWidth={0}
                          >
                            {ingestionPieData.map((stage) => (
                              <Cell
                                key={stage.key}
                                fill={INGESTION_COLORS[stage.key]}
                              />
                            ))}
                          </Pie>
                          <Tooltip
                            content={({ active, payload }) => {
                              if (!active || !payload?.length) return null;
                              const st = payload[0].payload as IngestionStageMetric;
                              return (
                                <AnalyticsTooltipBox
                                  title={st.label}
                                  rows={[
                                    { label: "Documents", value: st.count, color: INGESTION_COLORS[st.key] },
                                    { label: "Share", value: `${st.share_percent}%` },
                                  ]}
                                />
                              );
                            }}
                          />
                        </PieChart>
                      </ResponsiveContainer>
                    </div>
                  )}

                  <div className="flex-1 w-full space-y-2.5 min-w-0">
                    {data.ingestion_health.stages.map((stage) => (
                      <div key={stage.key} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="flex items-center gap-1.5 text-foreground font-medium">
                            <span
                              className="w-2.5 h-2.5 rounded-full shrink-0"
                              style={{ backgroundColor: INGESTION_COLORS[stage.key] }}
                            />
                            {stage.label}
                          </span>
                          <span className="tabular-nums text-muted-foreground font-mono text-[11px]">
                            {stage.count} ({stage.share_percent}%)
                          </span>
                        </div>
                        <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
                          <div
                            className="h-full rounded-full transition-[width]"
                            style={{
                              width: `${stage.share_percent}%`,
                              backgroundColor: INGESTION_COLORS[stage.key],
                            }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </ChartCard>
          </div>

          {/* Row 2: Token Consumption by Model (6 cols) + Top KBs / Grounding Health (6 cols) */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
            <ChartCard
              className="xl:col-span-6"
              title="Token Consumption by Provider / Model"
              description="Input vs. output token usage across embeddings, retrieval, and completions"
              icon={<Cpu className="w-4 h-4 text-primary" />}
              ariaLabel="Token consumption by model chart"
              headerRight={
                <Badge variant="outline" className="text-[10px] font-mono">
                  {formatCompactNumber(
                    data.summary.total_input_tokens + data.summary.total_output_tokens
                  )}{" "}
                  tok
                </Badge>
              }
            >
              {tokenChartData.length === 0 ? (
                <ChartEmptyState
                  icon={<Cpu className="w-7 h-7" />}
                  title="No token telemetry yet"
                  description="Token counts appear automatically as documents are embedded and Playground or /v1 queries execute."
                  compact
                />
              ) : isClient ? (
                <div className="h-[235px] w-full min-w-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={tokenChartData}
                      margin={{ top: 8, right: 8, left: -12, bottom: 0 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" opacity={0.5} />
                      <XAxis
                        dataKey="shortLabel"
                        tick={{ fontSize: 10, fill: "var(--muted-foreground)" }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <YAxis
                        tickFormatter={formatCompactNumber}
                        tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <Tooltip
                        content={({ active, payload }) => {
                          if (!active || !payload?.length) return null;
                          const item = payload[0].payload;
                          return (
                            <AnalyticsTooltipBox
                              title={item.model_id}
                              subtitle={`Provider: ${item.provider}`}
                              rows={[
                                {
                                  label: "Input Tokens",
                                  value: item.input_tokens.toLocaleString(),
                                  color: "var(--chart-1)",
                                },
                                {
                                  label: "Output Tokens",
                                  value: item.output_tokens.toLocaleString(),
                                  color: "var(--chart-3)",
                                },
                                {
                                  label: "Events",
                                  value: item.request_count.toLocaleString(),
                                },
                              ]}
                            />
                          );
                        }}
                      />
                      <Bar
                        dataKey="input_tokens"
                        fill="var(--chart-1)"
                        radius={[6, 6, 0, 0]}
                        maxBarSize={28}
                      />
                      <Bar
                        dataKey="output_tokens"
                        fill="var(--chart-3)"
                        radius={[6, 6, 0, 0]}
                        maxBarSize={28}
                      />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              ) : null}
            </ChartCard>

            <ChartCard
              className="xl:col-span-6"
              title={
                rightPanelTab === "kbs"
                  ? "Top Knowledge Bases"
                  : "Grounding & Guardrail Health"
              }
              description={
                rightPanelTab === "kbs"
                  ? hasKbQueries
                    ? "Most queried Knowledge Bases in this workspace"
                    : "Active vector chunk volume per Knowledge Base"
                  : "Optional NLI faithfulness score bands across audited completions"
              }
              icon={
                rightPanelTab === "kbs" ? (
                  <Database className="w-4 h-4 text-primary" />
                ) : (
                  <ShieldCheck className="w-4 h-4 text-primary" />
                )
              }
              ariaLabel="Top knowledge bases and grounding panel"
              headerRight={
                <SegmentedSwitch
                  value={rightPanelTab}
                  onChange={setRightPanelTab}
                  ariaLabel="Knowledge base vs grounding view"
                  options={[
                    { value: "kbs", label: "Top KBs" },
                    { value: "grounding", label: "Grounding" },
                  ]}
                />
              }
            >
              {rightPanelTab === "kbs" ? (
                topKbChartData.length === 0 ? (
                  <ChartEmptyState
                    icon={<Database className="w-7 h-7" />}
                    title="No Knowledge Bases yet"
                    description="Create a Knowledge Base to compare query volume, latency, and indexed chunk footprints."
                    actionLabel="Create KB"
                    onAction={() => router.push("/knowledge-bases?create=1")}
                    compact
                  />
                ) : isClient ? (
                  <div className="h-[235px] w-full min-w-0">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart
                        data={topKbChartData}
                        layout="vertical"
                        margin={{ top: 4, right: 16, left: 8, bottom: 0 }}
                      >
                        <CartesianGrid
                          strokeDasharray="3 3"
                          stroke="var(--border)"
                          horizontal={false}
                          opacity={0.5}
                        />
                        <XAxis
                          type="number"
                          allowDecimals={false}
                          tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
                          axisLine={false}
                          tickLine={false}
                        />
                        <YAxis
                          type="category"
                          dataKey="shortName"
                          width={115}
                          tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
                          axisLine={false}
                          tickLine={false}
                        />
                        <Tooltip
                          content={({ active, payload }) => {
                            if (!active || !payload?.length) return null;
                            const item = payload[0].payload;
                            return (
                              <AnalyticsTooltipBox
                                title={item.name}
                                subtitle={`${item.embedding_model_id} · ${item.embedding_dim}d`}
                                rows={[
                                  { label: "Queries", value: item.query_count.toLocaleString(), color: "var(--chart-1)" },
                                  { label: "Active Chunks", value: item.chunk_count.toLocaleString() },
                                  { label: "Documents", value: item.document_count.toLocaleString() },
                                  {
                                    label: "Avg Latency",
                                    value:
                                      item.avg_latency_ms !== null
                                        ? `${item.avg_latency_ms} ms`
                                        : "-",
                                  },
                                ]}
                              />
                            );
                          }}
                        />
                        <Bar
                          dataKey="metricValue"
                          fill="var(--chart-1)"
                          radius={[0, 6, 6, 0]}
                          maxBarSize={22}
                        />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                ) : null
              ) : data.grounding_distribution.scored_count === 0 ? (
                <ChartEmptyState
                  icon={<ShieldCheck className="w-7 h-7" />}
                  title="No NLI grounding scores recorded yet"
                  description={`Enable NLI Faithfulness Verification on any Knowledge Base (${data.summary.nli_enabled_kbs} currently enabled) to audit answer grounding bands here.`}
                  actionLabel="Configure KB Guardrails"
                  onAction={() => router.push("/knowledge-bases")}
                  compact
                />
              ) : (
                <div className="space-y-3 flex-1 flex flex-col justify-center">
                  <div className="flex items-center justify-between rounded-xl border border-border/70 bg-muted/25 px-3.5 py-2.5">
                    <div>
                      <p className="text-[11px] text-muted-foreground">Average Faithfulness</p>
                      <p className="text-lg font-bold text-foreground tabular-nums">
                        {data.grounding_distribution.avg_score !== null
                          ? `${data.grounding_distribution.avg_score}%`
                          : "-"}
                      </p>
                    </div>
                    <Badge variant="secondary" className="text-[11px]">
                      {data.grounding_distribution.scored_count} audited responses
                    </Badge>
                  </div>

                  <div className="space-y-2.5">
                    {data.grounding_distribution.bands.map((band) => (
                      <div key={band.key} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="flex items-center gap-1.5 font-medium text-foreground">
                            <span
                              className="w-2.5 h-2.5 rounded-full shrink-0"
                              style={{ backgroundColor: GROUNDING_COLORS[band.key] }}
                            />
                            {band.label}
                          </span>
                          <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                            {band.count} ({band.share_percent}%)
                          </span>
                        </div>
                        <div className="h-2 w-full rounded-full bg-muted overflow-hidden">
                          <div
                            className="h-full rounded-full transition-[width]"
                            style={{
                              width: `${band.share_percent}%`,
                              backgroundColor: GROUNDING_COLORS[band.key],
                            }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </ChartCard>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <ChartCard
              title="Semantic Cache Efficiency"
              description="Cached retrieval & chat answers served without re-running LLM inference"
              icon={<Database className="w-4 h-4 text-primary" />}
              ariaLabel="Semantic cache hit rate summary"
            >
              <div className="space-y-3 flex-1 flex flex-col justify-center">
                <div className="rounded-xl border border-border/70 bg-muted/25 px-3.5 py-3 flex items-center justify-between gap-2">
                  <div>
                    <p className="text-[11px] text-muted-foreground">Cache Hit Rate</p>
                    <p className="text-2xl font-bold text-foreground tabular-nums">
                      {data.summary.cache_hit_rate !== null &&
                      data.summary.cache_hit_rate !== undefined
                        ? `${data.summary.cache_hit_rate}%`
                        : "-"}
                    </p>
                  </div>
                  <Badge variant="outline" className="bg-green-soft text-green border-green/30 font-mono text-[11px]">
                    {(data.summary.cache_hits ?? 0).toLocaleString()} hits
                  </Badge>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  Out of {data.summary.total_queries.toLocaleString()} total queries in the selected window.
                </p>
                <div className="pt-2 border-t border-border/70 flex items-center justify-between gap-2 text-[11px]">
                  <span className="text-muted-foreground">Document Freshness</span>
                  <div className="flex items-center gap-1.5">
                    <Badge
                      variant="outline"
                      className={
                        (data.summary.expired_documents ?? 0) > 0
                          ? "bg-destructive-soft text-destructive border-destructive/30 text-[10px]"
                          : "text-[10px]"
                      }
                    >
                      {(data.summary.expired_documents ?? 0).toLocaleString()} expired
                    </Badge>
                    <Badge
                      variant="outline"
                      className={
                        (data.summary.expiring_soon_documents ?? 0) > 0
                          ? "bg-gold-soft text-gold border-gold/30 text-[10px]"
                          : "text-[10px]"
                      }
                    >
                      {(data.summary.expiring_soon_documents ?? 0).toLocaleString()} expiring soon
                    </Badge>
                  </div>
                </div>
              </div>
            </ChartCard>

            <ChartCard
              title="Stage Latency Breakdown"
              description="Per-stage p50 and p95 latency across traced RAG executions"
              icon={<BarChart3 className="w-4 h-4 text-primary" />}
              ariaLabel="Pipeline stage latency breakdown"
              className="lg:col-span-2"
            >
              {!data.stage_latency_breakdown || data.stage_latency_breakdown.length === 0 ? (
                <ChartEmptyState
                  icon={<BarChart3 className="w-7 h-7" />}
                  title="No stage timings captured yet"
                  description="Run retrieval or chat queries to inspect stage-by-stage embed, search, rerank, and streaming latency percentiles."
                  actionLabel="Open Playground"
                  onAction={() => router.push("/playground")}
                  compact
                />
              ) : (
                <div className="space-y-2.5">
                  {data.stage_latency_breakdown.slice(0, 8).map((item) => {
                    const maxP95 = Math.max(
                      1,
                      ...(data.stage_latency_breakdown || []).map((s) => s.p95_ms)
                    );
                    const pct = Math.min(100, Math.max(4, Math.round((item.p95_ms / maxP95) * 100)));
                    return (
                      <div key={item.stage} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-mono text-[11px] text-foreground">{item.stage}</span>
                          <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                            p50 {item.p50_ms}ms &middot; p95 {item.p95_ms}ms ({item.sample_count} samples)
                          </span>
                        </div>
                        <div className="h-2 w-full rounded-full bg-muted overflow-hidden">
                          <div
                            className="h-full rounded-full bg-primary/80 transition-[width]"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </ChartCard>
          </div>
        </div>
      )}
    </section>
  );
}
