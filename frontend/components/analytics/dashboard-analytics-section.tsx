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
import { FilterToolbar } from "@/components/layout/structural-primitives";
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
  const [rightPanelTab, setRightPanelTab] = useState<"kbs" | "grounding">(
    "kbs"
  );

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
    <section aria-label="Workspace RAG Telemetry" className="space-y-3.5">
      <FilterToolbar>
        <div className="flex items-center gap-2">
          <BarChart3
            className="size-4 text-muted-foreground"
            aria-hidden="true"
          />
          <h2 className="text-sm font-semibold tracking-tight text-foreground">
            Workspace Telemetry
          </h2>
          {data?.generated_at ? (
            <span className="hidden text-[11px] text-muted-foreground tabular-nums sm:inline">
              · Updated {new Date(data.generated_at).toLocaleTimeString()}
            </span>
          ) : null}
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
                ...knowledgeBases.map((kb) => ({
                  value: kb.id,
                  label: kb.name,
                })),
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
            size="icon-sm"
            disabled={loading || refreshing}
            onClick={onRefresh}
            aria-label="Refresh analytics"
          >
            <RefreshCw
              className={`size-3.5 ${refreshing ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
          </Button>
        </div>
      </FilterToolbar>

      {error ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-lg border border-destructive/25 bg-destructive-soft px-3.5 py-2.5 text-xs text-destructive"
        >
          <span className="flex items-center gap-2">
            <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
            {error}
          </span>
          <Button type="button" variant="outline" size="xs" onClick={onRefresh}>
            Retry
          </Button>
        </div>
      ) : null}

      {loading && !data ? (
        <AnalyticsSkeleton />
      ) : !data ? null : (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
            <ChartCard
              className="xl:col-span-7"
              title="Query Volume Timeline"
              description="Playground vs. Developer API (/v1) retrieval & chat requests"
              icon={<Activity className="size-4" />}
              ariaLabel="Query volume timeline chart"
              headerRight={
                <Badge variant="secondary" className="font-mono text-[10px] tabular-nums">
                  {data.summary.total_queries.toLocaleString()} total
                </Badge>
              }
            >
              {!hasQueryVolume ? (
                <ChartEmptyState
                  icon={<Activity className="size-6" />}
                  title="No queries logged in this window"
                  description="Run a test query in RAG Playground or call POST /v1/kbs/:kbId/chat to populate live traffic trends."
                  actionLabel="Open Playground"
                  onAction={() => router.push("/playground")}
                />
              ) : isClient ? (
                <div className="h-[230px] w-full min-w-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart
                      data={data.query_timeline}
                      margin={{ top: 8, right: 8, left: -18, bottom: 0 }}
                    >
                      <defs>
                        <linearGradient
                          id="vfPlaygroundGrad"
                          x1="0"
                          y1="0"
                          x2="0"
                          y2="1"
                        >
                          <stop
                            offset="5%"
                            stopColor="var(--chart-1)"
                            stopOpacity={0.3}
                          />
                          <stop
                            offset="95%"
                            stopColor="var(--chart-1)"
                            stopOpacity={0.02}
                          />
                        </linearGradient>
                        <linearGradient
                          id="vfApiGrad"
                          x1="0"
                          y1="0"
                          x2="0"
                          y2="1"
                        >
                          <stop
                            offset="5%"
                            stopColor="var(--chart-2)"
                            stopOpacity={0.3}
                          />
                          <stop
                            offset="95%"
                            stopColor="var(--chart-2)"
                            stopOpacity={0.02}
                          />
                        </linearGradient>
                      </defs>
                      <CartesianGrid
                        strokeDasharray="3 3"
                        stroke="var(--border)"
                        opacity={0.5}
                      />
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
              icon={<FileCheck2 className="size-4" />}
              ariaLabel="Ingestion pipeline health chart"
              headerRight={
                data.ingestion_health.success_rate_percent !== null ? (
                  <Badge variant="success" className="text-[10px] tabular-nums">
                    {data.ingestion_health.success_rate_percent}% success
                  </Badge>
                ) : null
              }
            >
              {data.summary.total_documents === 0 ? (
                <ChartEmptyState
                  icon={<FileCheck2 className="size-6" />}
                  title="No documents ingested yet"
                  description="Upload PDF, DOCX, CSV, XLSX, PPTX, HTML, JSON, or Markdown files to track ingestion pipeline health."
                  actionLabel="Upload Documents"
                  onAction={() => router.push("/knowledge-bases")}
                />
              ) : (
                <div className="flex flex-1 flex-col items-center gap-4 sm:flex-row">
                  {isClient ? (
                    <div className="size-[150px] shrink-0">
                      <ResponsiveContainer width="100%" height="100%">
                        <PieChart>
                          <Pie
                            data={ingestionPieData}
                            dataKey="count"
                            nameKey="label"
                            innerRadius={44}
                            outerRadius={66}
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
                              const st = payload[0]
                                .payload as IngestionStageMetric;
                              return (
                                <AnalyticsTooltipBox
                                  title={st.label}
                                  rows={[
                                    {
                                      label: "Documents",
                                      value: st.count,
                                      color: INGESTION_COLORS[st.key],
                                    },
                                    {
                                      label: "Share",
                                      value: `${st.share_percent}%`,
                                    },
                                  ]}
                                />
                              );
                            }}
                          />
                        </PieChart>
                      </ResponsiveContainer>
                    </div>
                  ) : null}

                  <div className="w-full min-w-0 flex-1 space-y-2.5">
                    {data.ingestion_health.stages.map((stage) => (
                      <div key={stage.key} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="flex items-center gap-1.5 font-medium text-foreground">
                            <span
                              className="size-2 shrink-0 rounded-full"
                              style={{
                                backgroundColor: INGESTION_COLORS[stage.key],
                              }}
                            />
                            {stage.label}
                          </span>
                          <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                            {stage.count} ({stage.share_percent}%)
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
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

          <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
            <ChartCard
              className="xl:col-span-6"
              title="Token Consumption by Provider / Model"
              description="Input vs. output token usage across embeddings, retrieval, and completions"
              icon={<Cpu className="size-4" />}
              ariaLabel="Token consumption by model chart"
              headerRight={
                <Badge variant="outline" className="font-mono text-[10px] tabular-nums">
                  {formatCompactNumber(
                    data.summary.total_input_tokens +
                      data.summary.total_output_tokens
                  )}{" "}
                  tok
                </Badge>
              }
            >
              {tokenChartData.length === 0 ? (
                <ChartEmptyState
                  icon={<Cpu className="size-6" />}
                  title="No token telemetry yet"
                  description="Token counts appear automatically as documents are embedded and Playground or /v1 queries execute."
                  compact
                />
              ) : isClient ? (
                <div className="h-[230px] w-full min-w-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={tokenChartData}
                      margin={{ top: 8, right: 8, left: -12, bottom: 0 }}
                    >
                      <CartesianGrid
                        strokeDasharray="3 3"
                        stroke="var(--border)"
                        opacity={0.5}
                      />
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
                        radius={[4, 4, 0, 0]}
                        maxBarSize={26}
                      />
                      <Bar
                        dataKey="output_tokens"
                        fill="var(--chart-3)"
                        radius={[4, 4, 0, 0]}
                        maxBarSize={26}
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
                  <Database className="size-4" />
                ) : (
                  <ShieldCheck className="size-4" />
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
                    icon={<Database className="size-6" />}
                    title="No Knowledge Bases yet"
                    description="Create a Knowledge Base to compare query volume, latency, and indexed chunk footprints."
                    actionLabel="Create KB"
                    onAction={() => router.push("/knowledge-bases?create=1")}
                    compact
                  />
                ) : isClient ? (
                  <div className="h-[230px] w-full min-w-0">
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
                          tick={{
                            fontSize: 11,
                            fill: "var(--muted-foreground)",
                          }}
                          axisLine={false}
                          tickLine={false}
                        />
                        <YAxis
                          type="category"
                          dataKey="shortName"
                          width={115}
                          tick={{
                            fontSize: 11,
                            fill: "var(--muted-foreground)",
                          }}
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
                                  {
                                    label: "Queries",
                                    value: item.query_count.toLocaleString(),
                                    color: "var(--chart-1)",
                                  },
                                  {
                                    label: "Active Chunks",
                                    value: item.chunk_count.toLocaleString(),
                                  },
                                  {
                                    label: "Documents",
                                    value: item.document_count.toLocaleString(),
                                  },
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
                          radius={[0, 4, 4, 0]}
                          maxBarSize={20}
                        />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                ) : null
              ) : data.grounding_distribution.scored_count === 0 ? (
                <ChartEmptyState
                  icon={<ShieldCheck className="size-6" />}
                  title="No NLI grounding scores recorded yet"
                  description={`Enable NLI Faithfulness Verification on any Knowledge Base (${data.summary.nli_enabled_kbs} currently enabled) to audit answer grounding bands here.`}
                  actionLabel="Configure KB Guardrails"
                  onAction={() => router.push("/knowledge-bases")}
                  compact
                />
              ) : (
                <div className="flex flex-1 flex-col justify-center space-y-4">
                  <div className="flex items-center justify-between border-b border-border pb-3">
                    <div>
                      <p className="text-[11px] text-muted-foreground">
                        Average Faithfulness
                      </p>
                      <p className="text-xl font-semibold text-foreground tabular-nums">
                        {data.grounding_distribution.avg_score !== null
                          ? `${data.grounding_distribution.avg_score}%`
                          : "-"}
                      </p>
                    </div>
                    <Badge variant="secondary" className="tabular-nums">
                      {data.grounding_distribution.scored_count} audited
                      responses
                    </Badge>
                  </div>

                  <div className="space-y-2.5">
                    {data.grounding_distribution.bands.map((band) => (
                      <div key={band.key} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="flex items-center gap-1.5 font-medium text-foreground">
                            <span
                              className="size-2 shrink-0 rounded-full"
                              style={{
                                backgroundColor: GROUNDING_COLORS[band.key],
                              }}
                            />
                            {band.label}
                          </span>
                          <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                            {band.count} ({band.share_percent}%)
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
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

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <ChartCard
              title="Semantic Cache Efficiency"
              description="Cached retrieval & chat answers served without re-running LLM inference"
              icon={<Database className="size-4" />}
              ariaLabel="Semantic cache hit rate summary"
            >
              <div className="flex flex-1 flex-col justify-between gap-4">
                <div className="space-y-2">
                  <div className="flex items-baseline justify-between gap-2">
                    <div>
                      <p className="text-[11px] text-muted-foreground">
                        Cache Hit Rate
                      </p>
                      <p className="text-2xl font-semibold tracking-tight text-foreground tabular-nums">
                        {data.summary.cache_hit_rate !== null &&
                        data.summary.cache_hit_rate !== undefined
                          ? `${data.summary.cache_hit_rate}%`
                          : "-"}
                      </p>
                    </div>
                    <Badge variant="success" className="font-mono tabular-nums">
                      {(data.summary.cache_hits ?? 0).toLocaleString()} hits
                    </Badge>
                  </div>
                  <p className="text-[11px] text-muted-foreground tabular-nums">
                    Out of {data.summary.total_queries.toLocaleString()} total
                    queries in the selected window.
                  </p>
                </div>

                <div className="flex items-center justify-between gap-2 border-t border-border pt-3 text-[11px]">
                  <span className="text-muted-foreground">
                    Document Freshness
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Badge
                      variant={
                        (data.summary.expired_documents ?? 0) > 0
                          ? "destructive"
                          : "outline"
                      }
                      className="text-[10px] tabular-nums"
                    >
                      {(data.summary.expired_documents ?? 0).toLocaleString()}{" "}
                      expired
                    </Badge>
                    <Badge
                      variant={
                        (data.summary.expiring_soon_documents ?? 0) > 0
                          ? "warning"
                          : "outline"
                      }
                      className="text-[10px] tabular-nums"
                    >
                      {(
                        data.summary.expiring_soon_documents ?? 0
                      ).toLocaleString()}{" "}
                      expiring soon
                    </Badge>
                  </div>
                </div>
              </div>
            </ChartCard>

            <ChartCard
              title="Stage Latency Breakdown"
              description="Per-stage p50 and p95 latency across traced RAG executions"
              icon={<BarChart3 className="size-4" />}
              ariaLabel="Pipeline stage latency breakdown"
              className="lg:col-span-2"
            >
              {!data.stage_latency_breakdown ||
              data.stage_latency_breakdown.length === 0 ? (
                <ChartEmptyState
                  icon={<BarChart3 className="size-6" />}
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
                      ...(data.stage_latency_breakdown || []).map(
                        (s) => s.p95_ms
                      )
                    );
                    const pct = Math.min(
                      100,
                      Math.max(4, Math.round((item.p95_ms / maxP95) * 100))
                    );
                    return (
                      <div key={item.stage} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-mono text-[11px] text-foreground">
                            {item.stage}
                          </span>
                          <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                            p50 {item.p50_ms}ms · p95 {item.p95_ms}ms (
                            {item.sample_count} samples)
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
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
