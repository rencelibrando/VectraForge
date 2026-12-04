"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Cpu,
  Database,
  FileText,
  KeyRound,
  Layers,
  Loader2,
  MessageSquare,
  Plus,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import { useAuth } from "@/context/auth-context";
import { useWorkspace } from "@/context/workspace-context";
import { apiFetch } from "@/lib/api-client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import type {
  AnalyticsDays,
  AnalyticsSource,
  WorkspaceAnalyticsOverviewResponse,
} from "@/components/analytics/analytics-types";

const DashboardAnalyticsSection = dynamic(
  () =>
    import("@/components/analytics/dashboard-analytics-section").then(
      (mod) => mod.DashboardAnalyticsSection
    ),
  {
    ssr: false,
    loading: () => (
      <Card className="rounded-2xl border-border/80 bg-card shadow-xs">
        <CardContent className="p-5 space-y-4">
          <Skeleton className="h-5 w-48 rounded-md" />
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Skeleton className="h-56 w-full rounded-xl" />
            <Skeleton className="h-56 w-full rounded-xl" />
          </div>
        </CardContent>
      </Card>
    ),
  }
);

function getGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

function formatRelativeTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const diffMin = Math.max(0, Math.floor(diffMs / 60000));
  if (diffMin < 1) return "Just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  return `${diffDays}d ago`;
}

export default function DashboardPage() {
  const router = useRouter();
  const { user } = useAuth();
  const {
    activeWorkspace,
    activeWorkspaceId,
    activeRole,
    canEdit,
    canAdmin,
    knowledgeBases,
    isLoading: workspaceLoading,
  } = useWorkspace();

  // Analytics filter state
  const [days, setDays] = useState<AnalyticsDays>("30");
  const [selectedKbId, setSelectedKbId] = useState<string>("all");
  const [source, setSource] = useState<AnalyticsSource>("all");
  const [overview, setOverview] = useState<WorkspaceAnalyticsOverviewResponse | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [refreshingOverview, setRefreshingOverview] = useState<boolean>(false);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  // Command Search (`Cmd+K` / `/`) state
  const [commandQuery, setCommandQuery] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Per-workspace quickstart dismissal map (in-memory overlay over localStorage)
  const [dismissedWsMap, setDismissedWsMap] = useState<Record<string, boolean>>({});

  // Derive workspace-valid KB filter without cascading setState-in-effect
  const effectiveKbId = useMemo(() => {
    if (selectedKbId === "all") return "all";
    return knowledgeBases.some((kb) => kb.id === selectedKbId) ? selectedKbId : "all";
  }, [selectedKbId, knowledgeBases]);

  const quickstartDismissed = useMemo(() => {
    if (!activeWorkspaceId) return false;
    if (dismissedWsMap[activeWorkspaceId]) return true;
    if (typeof window === "undefined") return false;
    try {
      return localStorage.getItem(`vf_quickstart_dismissed_${activeWorkspaceId}`) === "1";
    } catch {
      return false;
    }
  }, [activeWorkspaceId, dismissedWsMap]);

  // Global Cmd+K / Ctrl+K / `/` shortcut to focus Workspace Command Search
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTypingField =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === "/" && !isTypingField) {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === "Escape" && document.activeElement === searchInputRef.current) {
        searchInputRef.current?.blur();
        setSearchFocused(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const requestKey = activeWorkspaceId
    ? `${activeWorkspaceId}:${days}:${effectiveKbId}:${source}:${refreshTick}`
    : null;

  const loadingOverview = Boolean(requestKey && loadedKey !== requestKey && !refreshingOverview);

  useEffect(() => {
    if (!activeWorkspaceId || !requestKey) return;
    let cancelled = false;
    const isManualRefresh = refreshTick > 0;

    const run = async () => {
      try {
        const qs = new URLSearchParams({ days, source });
        if (effectiveKbId !== "all") qs.set("kb_id", effectiveKbId);
        if (isManualRefresh) qs.set("refresh", "1");

        const data = await apiFetch<WorkspaceAnalyticsOverviewResponse>(
          `/api/analytics/overview?${qs.toString()}`,
          { workspaceId: activeWorkspaceId }
        );
        if (!cancelled) {
          setOverview(data);
          setOverviewError(null);
          setLoadedKey(requestKey);
          setRefreshingOverview(false);
        }
      } catch (err) {
        if (!cancelled) {
          setOverviewError(
            err instanceof Error ? err.message : "Failed to load workspace analytics."
          );
          setLoadedKey(requestKey);
          setRefreshingOverview(false);
        }
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [activeWorkspaceId, days, effectiveKbId, source, refreshTick, requestKey]);

  const handleManualRefresh = useCallback(() => {
    if (!activeWorkspaceId) return;
    setRefreshingOverview(true);
    setRefreshTick((t) => t + 1);
  }, [activeWorkspaceId]);

  const dismissQuickstart = () => {
    if (!activeWorkspaceId) return;
    setDismissedWsMap((prev) => ({ ...prev, [activeWorkspaceId]: true }));
    if (typeof window !== "undefined") {
      try {
        localStorage.setItem(`vf_quickstart_dismissed_${activeWorkspaceId}`, "1");
      } catch {}
    }
  };

  // Filtered Command Search results across KBs, Recent Docs, and Recent Sessions
  const commandMatches = useMemo(() => {
    const q = commandQuery.trim().toLowerCase();
    if (!q) {
      return { kbs: [], docs: [], sessions: [] };
    }
    const kbs = knowledgeBases
      .filter(
        (kb) =>
          kb.name.toLowerCase().includes(q) ||
          kb.embedding_model_id.toLowerCase().includes(q)
      )
      .slice(0, 4);
    const docs = (overview?.recent_documents || [])
      .filter(
        (d) =>
          d.filename.toLowerCase().includes(q) ||
          d.kb_name.toLowerCase().includes(q)
      )
      .slice(0, 4);
    const sessions = (overview?.recent_sessions || [])
      .filter(
        (s) =>
          s.title.toLowerCase().includes(q) ||
          (s.kb_name || "").toLowerCase().includes(q)
      )
      .slice(0, 4);
    return { kbs, docs, sessions };
  }, [commandQuery, knowledgeBases, overview]);

  const firstName =
    (user?.user_metadata?.full_name &&
      String(user.user_metadata.full_name).trim().split(" ")[0]) ||
    user?.email?.split("@")[0] ||
    "there";

  const summary = overview?.summary;
  const step1Done = (summary?.total_kbs ?? knowledgeBases.length) >= 1;
  const step2Done = (summary?.ready_documents ?? 0) >= 1;
  const step3Done =
    (summary?.total_queries ?? 0) >= 1 || (summary?.active_api_keys ?? 0) >= 1;
  const showQuickstart =
    !workspaceLoading &&
    !quickstartDismissed &&
    (!step1Done || !step2Done || !step3Done);

  const firstKbId = knowledgeBases[0]?.id;

  const recentKbs = useMemo(() => knowledgeBases.slice(0, 5), [knowledgeBases]);

  return (
    <div className="h-full overflow-y-auto pr-1 space-y-5">
      {/* 1. Top Workspace Header & Primary CTAs */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-foreground">
              {getGreeting()}, {firstName}
            </h1>
            {activeWorkspace && (
              <Badge variant="secondary" className="text-xs font-medium">
                {activeWorkspace.name}
              </Badge>
            )}
            {activeWorkspace?.plan_tier && (
              <Badge variant="outline" className="text-[11px] capitalize">
                {activeWorkspace.plan_tier}
              </Badge>
            )}
            {activeRole && (
              <Badge variant="outline" className="text-[11px] capitalize text-muted-foreground">
                {activeRole}
              </Badge>
            )}
          </div>
          <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
            Workspace RAG Command Center — monitor Knowledge Bases, ingestion queues, query latency, and token telemetry.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          <Link href="/playground">
            <Button variant="outline" size="sm" className="rounded-xl h-9 px-3.5 cursor-pointer">
              <MessageSquare className="w-3.5 h-3.5 mr-1.5" />
              Open Playground
            </Button>
          </Link>
          {canEdit && (
            <Link href="/knowledge-bases?create=1">
              <Button size="sm" className="rounded-xl h-9 px-4 cursor-pointer">
                <Plus className="w-4 h-4 mr-1.5" />
                New Knowledge Base
              </Button>
            </Link>
          )}
        </div>
      </div>

      {/* 2. Workspace Command Search Bar (Cmd+K / `/`) */}
      <div className="relative">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (commandQuery.trim()) {
              router.push(`/playground?prompt=${encodeURIComponent(commandQuery.trim())}`);
            }
          }}
          className="relative flex items-center"
        >
          <Search className="w-4 h-4 text-muted-foreground absolute left-3.5 pointer-events-none" />
          <input
            ref={searchInputRef}
            type="text"
            value={commandQuery}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setTimeout(() => setSearchFocused(false), 180)}
            onChange={(e) => setCommandQuery(e.target.value)}
            placeholder="Search Knowledge Bases, recent documents, or sessions — or press Enter to ask in RAG Playground..."
            className="w-full h-11 rounded-2xl border border-border/80 bg-card pl-10 pr-24 text-sm text-foreground placeholder:text-muted-foreground shadow-xs focus:outline-none focus:ring-2 focus:ring-primary/30"
          />
          <div className="absolute right-2.5 flex items-center gap-1.5">
            {commandQuery && (
              <button
                type="button"
                onClick={() => setCommandQuery("")}
                className="p-1 text-muted-foreground hover:text-foreground cursor-pointer"
                aria-label="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
            <kbd className="hidden sm:inline-flex items-center rounded-lg border border-border bg-muted/60 px-2 py-0.5 text-[10px] font-mono text-muted-foreground">
              ⌘K /
            </kbd>
          </div>
        </form>

        {/* Command Search Instant Dropdown */}
        {searchFocused && commandQuery.trim().length > 0 && (
          <div className="absolute left-0 right-0 top-12 z-40 rounded-2xl border border-border bg-popover text-popover-foreground shadow-xl p-2 space-y-2">
            <button
              type="button"
              onMouseDown={() =>
                router.push(`/playground?prompt=${encodeURIComponent(commandQuery.trim())}`)
              }
              className="w-full flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-xs bg-primary/5 hover:bg-primary/10 text-foreground transition-colors cursor-pointer"
            >
              <span className="flex items-center gap-2 min-w-0">
                <Sparkles className="w-3.5 h-3.5 text-primary shrink-0" />
                <span className="truncate">
                  Ask in RAG Playground: <strong>&ldquo;{commandQuery.trim()}&rdquo;</strong>
                </span>
              </span>
              <ArrowRight className="w-3.5 h-3.5 text-primary shrink-0" />
            </button>

            {commandMatches.kbs.length > 0 && (
              <div className="space-y-0.5">
                <p className="px-3 pt-1 text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">
                  Knowledge Bases
                </p>
                {commandMatches.kbs.map((kb) => (
                  <button
                    key={kb.id}
                    type="button"
                    onMouseDown={() => router.push(`/knowledge-bases/${kb.id}`)}
                    className="w-full flex items-center justify-between rounded-xl px-3 py-1.5 text-xs hover:bg-muted/60 cursor-pointer"
                  >
                    <span className="flex items-center gap-2 truncate">
                      <Database className="w-3.5 h-3.5 text-primary shrink-0" />
                      <span className="font-medium truncate">{kb.name}</span>
                    </span>
                    <span className="font-mono text-[10px] text-muted-foreground">
                      {kb.embedding_dim}d
                    </span>
                  </button>
                ))}
              </div>
            )}

            {commandMatches.docs.length > 0 && (
              <div className="space-y-0.5">
                <p className="px-3 pt-1 text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">
                  Recent Documents
                </p>
                {commandMatches.docs.map((doc) => (
                  <button
                    key={doc.id}
                    type="button"
                    onMouseDown={() => router.push(`/knowledge-bases/${doc.kb_id}`)}
                    className="w-full flex items-center justify-between rounded-xl px-3 py-1.5 text-xs hover:bg-muted/60 cursor-pointer"
                  >
                    <span className="flex items-center gap-2 truncate">
                      <FileText className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                      <span className="truncate">{doc.filename}</span>
                    </span>
                    <span className="text-[10px] text-muted-foreground truncate ml-2">
                      {doc.kb_name}
                    </span>
                  </button>
                ))}
              </div>
            )}

            {commandMatches.sessions.length > 0 && (
              <div className="space-y-0.5">
                <p className="px-3 pt-1 text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">
                  Recent Sessions
                </p>
                {commandMatches.sessions.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onMouseDown={() => router.push(`/playground?session=${s.id}`)}
                    className="w-full flex items-center justify-between rounded-xl px-3 py-1.5 text-xs hover:bg-muted/60 cursor-pointer"
                  >
                    <span className="flex items-center gap-2 truncate">
                      <MessageSquare className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                      <span className="truncate">{s.title}</span>
                    </span>
                    <span className="text-[10px] text-muted-foreground">
                      {formatRelativeTime(s.created_at)}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* 3. Live 3-Step Onboarding Quickstart Banner */}
      {showQuickstart && (
        <Card className="rounded-2xl border-primary/25 bg-primary/[0.03] shadow-xs">
          <CardHeader className="pb-2.5 flex flex-row items-start justify-between gap-2">
            <div>
              <CardTitle className="text-sm font-semibold flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-primary" />
                Workspace Quickstart Checklist
              </CardTitle>
              <CardDescription className="text-xs">
                Launch your first production RAG pipeline in 3 steps.
              </CardDescription>
            </div>
            <button
              type="button"
              onClick={dismissQuickstart}
              className="text-muted-foreground hover:text-foreground p-1 rounded-lg cursor-pointer"
              aria-label="Dismiss quickstart checklist"
            >
              <X className="w-4 h-4" />
            </button>
          </CardHeader>
          <CardContent className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-0">
            <Link
              href="/knowledge-bases?create=1"
              className={`rounded-xl border p-3 transition-colors flex items-start gap-2.5 ${
                step1Done
                  ? "border-emerald-500/30 bg-emerald-500/5"
                  : "border-border bg-card hover:border-primary/40"
              }`}
            >
              <div className="mt-0.5 shrink-0">
                {step1Done ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <span className="w-4 h-4 rounded-full border border-primary text-primary text-[10px] font-bold flex items-center justify-center">
                    1
                  </span>
                )}
              </div>
              <div className="min-w-0">
                <p className="text-xs font-semibold text-foreground">
                  Create a Knowledge Base
                </p>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  Pick a local or cloud embedding model &amp; chunking strategy.
                </p>
              </div>
            </Link>

            <Link
              href={firstKbId ? `/knowledge-bases/${firstKbId}` : "/knowledge-bases"}
              className={`rounded-xl border p-3 transition-colors flex items-start gap-2.5 ${
                step2Done
                  ? "border-emerald-500/30 bg-emerald-500/5"
                  : "border-border bg-card hover:border-primary/40"
              }`}
            >
              <div className="mt-0.5 shrink-0">
                {step2Done ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <span className="w-4 h-4 rounded-full border border-primary text-primary text-[10px] font-bold flex items-center justify-center">
                    2
                  </span>
                )}
              </div>
              <div className="min-w-0">
                <p className="text-xs font-semibold text-foreground">
                  Upload &amp; Index Documents
                </p>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  Ingest PDF, DOCX, Markdown, CSV, XLSX, PPTX, HTML, or JSON files.
                </p>
              </div>
            </Link>

            <Link
              href="/playground"
              className={`rounded-xl border p-3 transition-colors flex items-start gap-2.5 ${
                step3Done
                  ? "border-emerald-500/30 bg-emerald-500/5"
                  : "border-border bg-card hover:border-primary/40"
              }`}
            >
              <div className="mt-0.5 shrink-0">
                {step3Done ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <span className="w-4 h-4 rounded-full border border-primary text-primary text-[10px] font-bold flex items-center justify-center">
                    3
                  </span>
                )}
              </div>
              <div className="min-w-0">
                <p className="text-xs font-semibold text-foreground">
                  Query in Playground or `/v1` API
                </p>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  Test grounded answers or issue scoped `rag_sk_live_...` API keys.
                </p>
              </div>
            </Link>
          </CardContent>
        </Card>
      )}

      {/* 4. Top KPI Strip (5 Workspace-Scoped Metric Cards) */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <Card className="rounded-2xl border-border/80 bg-card shadow-xs">
          <CardContent className="p-3.5 sm:p-4">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>Knowledge Bases</span>
              <Database className="w-3.5 h-3.5 text-primary" />
            </div>
            <p className="text-xl sm:text-2xl font-bold text-foreground tabular-nums mt-1.5">
              {summary ? `${summary.ready_kbs} / ${summary.total_kbs}` : "—"}
            </p>
            <p className="text-[11px] text-muted-foreground mt-1 truncate">
              {summary && summary.reindexing_kbs > 0 ? (
                <span className="text-amber-600 dark:text-amber-400 font-medium">
                  {summary.reindexing_kbs} re-indexing live
                </span>
              ) : (
                "All indices ready"
              )}
            </p>
          </CardContent>
        </Card>

        <Card className="rounded-2xl border-border/80 bg-card shadow-xs">
          <CardContent className="p-3.5 sm:p-4">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>Indexed Docs</span>
              <FileText className="w-3.5 h-3.5 text-primary" />
            </div>
            <p className="text-xl sm:text-2xl font-bold text-foreground tabular-nums mt-1.5">
              {summary ? summary.ready_documents.toLocaleString() : "—"}
            </p>
            <div className="flex items-center gap-2 text-[11px] text-muted-foreground mt-1 flex-wrap">
              {summary && summary.processing_documents > 0 && (
                <span className="text-blue-600 dark:text-blue-400 inline-flex items-center gap-1">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  {summary.processing_documents} active
                </span>
              )}
              {summary && summary.error_documents > 0 ? (
                <span className="text-destructive font-medium">
                  {summary.error_documents} failed
                </span>
              ) : (
                <span>of {summary?.total_documents ?? 0} total</span>
              )}
            </div>
          </CardContent>
        </Card>

        <Card className="rounded-2xl border-border/80 bg-card shadow-xs">
          <CardContent className="p-3.5 sm:p-4">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>Vector Chunks</span>
              <Layers className="w-3.5 h-3.5 text-primary" />
            </div>
            <p className="text-xl sm:text-2xl font-bold text-foreground tabular-nums mt-1.5">
              {summary ? summary.total_chunks.toLocaleString() : "—"}
            </p>
            <p className="text-[11px] font-mono text-muted-foreground mt-1 truncate">
              {summary && summary.embedding_dims.length > 0
                ? summary.embedding_dims.map((d) => `${d}d`).join(" · ")
                : "No active vectors"}
            </p>
          </CardContent>
        </Card>

        <Card className="rounded-2xl border-border/80 bg-card shadow-xs">
          <CardContent className="p-3.5 sm:p-4">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>Queries ({days === "all" ? "All" : `${days}D`})</span>
              <Activity className="w-3.5 h-3.5 text-primary" />
            </div>
            <p className="text-xl sm:text-2xl font-bold text-foreground tabular-nums mt-1.5">
              {summary ? summary.total_queries.toLocaleString() : "—"}
            </p>
            <p className="text-[11px] text-muted-foreground mt-1 truncate">
              {summary
                ? `${summary.playground_queries} Playground · ${summary.api_queries} API /v1`
                : "Playground vs /v1"}
            </p>
          </CardContent>
        </Card>

        <Card className="rounded-2xl border-border/80 bg-card shadow-xs col-span-2 lg:col-span-1">
          <CardContent className="p-3.5 sm:p-4">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>Median Latency (p50)</span>
              <Clock className="w-3.5 h-3.5 text-primary" />
            </div>
            <p className="text-xl sm:text-2xl font-bold text-foreground tabular-nums mt-1.5">
              {summary?.p50_latency_ms !== null && summary?.p50_latency_ms !== undefined
                ? `${summary.p50_latency_ms} ms`
                : "—"}
            </p>
            <p className="text-[11px] text-muted-foreground mt-1 truncate">
              {summary?.p95_latency_ms !== null && summary?.p95_latency_ms !== undefined
                ? `p95: ${summary.p95_latency_ms} ms`
                : "No latency samples"}{" "}
              · {summary?.connected_llms ?? 0} LLMs
            </p>
          </CardContent>
        </Card>
      </div>

      {/* 5. Quick Actions Strip (4 Role-Aware B2B Navigation Cards) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        <Link href="/knowledge-bases" className="group">
          <Card className="h-full rounded-2xl border-border/80 bg-card hover:border-primary/40 transition-all shadow-xs">
            <CardContent className="p-4 flex items-start gap-3">
              <div className="w-9 h-9 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
                <Database className="w-4 h-4" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-1">
                  <p className="text-sm font-semibold text-foreground group-hover:text-primary transition-colors">
                    Knowledge Bases
                  </p>
                  <ArrowRight className="w-3.5 h-3.5 text-muted-foreground group-hover:text-primary group-hover:translate-x-0.5 transition-all" />
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Upload docs, inspect chunks, tune retrieval &amp; re-index models.
                </p>
              </div>
            </CardContent>
          </Card>
        </Link>

        <Link href="/playground" className="group">
          <Card className="h-full rounded-2xl border-border/80 bg-card hover:border-primary/40 transition-all shadow-xs">
            <CardContent className="p-4 flex items-start gap-3">
              <div className="w-9 h-9 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
                <MessageSquare className="w-4 h-4" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-1">
                  <p className="text-sm font-semibold text-foreground group-hover:text-primary transition-colors">
                    RAG Playground
                  </p>
                  <ArrowRight className="w-3.5 h-3.5 text-muted-foreground group-hover:text-primary group-hover:translate-x-0.5 transition-all" />
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Stream grounded answers or debug Retrieval-Only hybrid scores.
                </p>
              </div>
            </CardContent>
          </Card>
        </Link>

        <Link href="/models" className="group">
          <Card className="h-full rounded-2xl border-border/80 bg-card hover:border-primary/40 transition-all shadow-xs">
            <CardContent className="p-4 flex items-start gap-3">
              <div className="w-9 h-9 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
                <Cpu className="w-4 h-4" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-1">
                  <p className="text-sm font-semibold text-foreground group-hover:text-primary transition-colors">
                    Models &amp; BYOM APIs
                  </p>
                  <ArrowRight className="w-3.5 h-3.5 text-muted-foreground group-hover:text-primary group-hover:translate-x-0.5 transition-all" />
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Connect encrypted cloud/local LLMs &amp; browse 27 embedding models.
                </p>
              </div>
            </CardContent>
          </Card>
        </Link>

        <Link href="/api-keys" className="group">
          <Card className="h-full rounded-2xl border-border/80 bg-card hover:border-primary/40 transition-all shadow-xs">
            <CardContent className="p-4 flex items-start gap-3">
              <div className="w-9 h-9 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
                <KeyRound className="w-4 h-4" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-1">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <p className="text-sm font-semibold text-foreground group-hover:text-primary transition-colors truncate">
                      Developer API Keys
                    </p>
                    {!canAdmin && (
                      <Badge variant="outline" className="text-[9px] h-4 px-1">
                        View
                      </Badge>
                    )}
                  </div>
                  <ArrowRight className="w-3.5 h-3.5 text-muted-foreground group-hover:text-primary group-hover:translate-x-0.5 transition-all shrink-0" />
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Issue scoped `rag_sk_live_` keys &amp; copy `/v1` SDK snippets.
                </p>
              </div>
            </CardContent>
          </Card>
        </Link>
      </div>

      {/* 6. Workspace Recharts Telemetry Section */}
      <DashboardAnalyticsSection
        data={overview}
        knowledgeBases={knowledgeBases}
        days={days}
        kbId={effectiveKbId}
        source={source}
        loading={loadingOverview}
        refreshing={refreshingOverview}
        error={overviewError}
        onDaysChange={setDays}
        onKbChange={setSelectedKbId}
        onSourceChange={setSource}
        onRefresh={handleManualRefresh}
      />

      {/* 7. Bottom 2-Column Operational Feed */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 pb-2">
        {/* Left: Recent Knowledge Bases */}
        <Card className="xl:col-span-6 rounded-2xl border-border/80 bg-card shadow-xs">
          <CardHeader className="pb-2.5 flex flex-row items-center justify-between gap-2">
            <div>
              <CardTitle className="text-sm font-semibold">
                Recent Knowledge Bases
              </CardTitle>
              <CardDescription className="text-xs">
                Active indices, dimensions, and document counts in this workspace
              </CardDescription>
            </div>
            <Link href="/knowledge-bases">
              <Button variant="ghost" size="sm" className="h-7 text-xs rounded-lg cursor-pointer">
                View all
                <ArrowRight className="w-3 h-3 ml-1" />
              </Button>
            </Link>
          </CardHeader>
          <CardContent className="p-0">
            {recentKbs.length === 0 ? (
              <div className="py-10 px-4 text-center text-xs text-muted-foreground">
                No Knowledge Bases created yet.
              </div>
            ) : (
              <div className="divide-y divide-border/70 border-t border-border/70">
                {recentKbs.map((kb) => (
                  <div
                    key={kb.id}
                    className="p-3.5 sm:px-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <Link
                          href={`/knowledge-bases/${kb.id}`}
                          className="text-sm font-semibold text-foreground hover:text-primary truncate"
                        >
                          {kb.name}
                        </Link>
                        {kb.status === "reindexing" ? (
                          <Badge className="bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30 text-[10px]">
                            Re-indexing {kb.reindex_progress}%
                          </Badge>
                        ) : (
                          <Badge
                            variant="secondary"
                            className="bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 text-[10px]"
                          >
                            Ready
                          </Badge>
                        )}
                      </div>
                      <p className="text-[11px] text-muted-foreground font-mono mt-0.5 truncate">
                        {kb.embedding_model_id} · {kb.embedding_dim}d · v{kb.active_index_version} ·{" "}
                        {kb.document_count ?? 0} docs · {(kb.chunk_count ?? 0).toLocaleString()} chunks
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0 self-end sm:self-center">
                      <Link href={`/playground?kb=${kb.id}`}>
                        <Button variant="ghost" size="sm" className="h-7 px-2.5 text-xs rounded-lg cursor-pointer">
                          Test
                        </Button>
                      </Link>
                      <Link href={`/knowledge-bases/${kb.id}`}>
                        <Button variant="outline" size="sm" className="h-7 px-2.5 text-xs rounded-lg cursor-pointer">
                          Manage
                        </Button>
                      </Link>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Right: Recent Ingestion Activity & Playground Sessions */}
        <Card className="xl:col-span-6 rounded-2xl border-border/80 bg-card shadow-xs">
          <CardHeader className="pb-2.5 flex flex-row items-center justify-between gap-2">
            <div>
              <CardTitle className="text-sm font-semibold">
                Recent Ingestion &amp; Playground Activity
              </CardTitle>
              <CardDescription className="text-xs">
                Latest document pipeline updates and workspace chat sessions
              </CardDescription>
            </div>
            <Link href="/history">
              <Button variant="ghost" size="sm" className="h-7 text-xs rounded-lg cursor-pointer">
                History
                <ArrowRight className="w-3 h-3 ml-1" />
              </Button>
            </Link>
          </CardHeader>
          <CardContent className="p-0 divide-y divide-border/70 border-t border-border/70">
            {/* Ingestion feed */}
            <div className="p-3.5 sm:px-4 space-y-2">
              <p className="text-[10px] uppercase tracking-wider font-semibold text-muted-foreground">
                Latest Document Ingestion
              </p>
              {!overview || overview.recent_documents.length === 0 ? (
                <p className="text-xs text-muted-foreground py-2">
                  No documents uploaded in this workspace yet.
                </p>
              ) : (
                <div className="space-y-2">
                  {overview.recent_documents.slice(0, 4).map((doc) => (
                    <Link
                      key={doc.id}
                      href={`/knowledge-bases/${doc.kb_id}`}
                      className="flex items-center justify-between gap-2 rounded-xl border border-border/60 bg-muted/15 px-3 py-2 hover:border-primary/40 transition-colors"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <FileText className="w-3.5 h-3.5 text-primary shrink-0" />
                          <span className="text-xs font-medium text-foreground truncate">
                            {doc.filename}
                          </span>
                          {doc.warnings_count > 0 && (
                            <Badge
                              variant="outline"
                              className="text-[9px] h-4 px-1 text-amber-700 dark:text-amber-300 border-amber-500/40"
                            >
                              <AlertTriangle className="w-2.5 h-2.5 mr-0.5" />
                              {doc.warnings_count}
                            </Badge>
                          )}
                        </div>
                        <p className="text-[10px] text-muted-foreground mt-0.5 truncate">
                          {doc.kb_name} · {doc.chunk_count} chunks · {formatRelativeTime(doc.updated_at)}
                        </p>
                      </div>
                      <Badge
                        variant={doc.status === "error" ? "destructive" : "secondary"}
                        className="text-[10px] capitalize shrink-0"
                      >
                        {doc.status === "ready"
                          ? "Ready"
                          : doc.status === "error"
                          ? "Error"
                          : `${doc.status} ${doc.progress}%`}
                      </Badge>
                    </Link>
                  ))}
                </div>
              )}
            </div>

            {/* Playground Sessions feed */}
            <div className="p-3.5 sm:px-4 space-y-2">
              <p className="text-[10px] uppercase tracking-wider font-semibold text-muted-foreground">
                Recent Playground Sessions
              </p>
              {!overview || overview.recent_sessions.length === 0 ? (
                <p className="text-xs text-muted-foreground py-2">
                  No Playground sessions started yet.
                </p>
              ) : (
                <div className="space-y-1.5">
                  {overview.recent_sessions.slice(0, 4).map((sess) => (
                    <Link
                      key={sess.id}
                      href={`/playground?session=${sess.id}`}
                      className="flex items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 hover:bg-muted/40 transition-colors"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <MessageSquare className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                        <span className="text-xs font-medium text-foreground truncate">
                          {sess.title}
                        </span>
                        {sess.kb_name && (
                          <Badge variant="outline" className="text-[10px] h-4 px-1.5 hidden sm:inline-flex">
                            {sess.kb_name}
                          </Badge>
                        )}
                      </div>
                      <span className="text-[10px] text-muted-foreground shrink-0">
                        {formatRelativeTime(sess.created_at)}
                      </span>
                    </Link>
                  ))}
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
