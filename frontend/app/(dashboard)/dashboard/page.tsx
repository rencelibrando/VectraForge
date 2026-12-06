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
  Database,
  FileText,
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
import { PageHeader, PageShell } from "@/components/layout/page-shell";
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
  const [activeResultIdx, setActiveResultIdx] = useState(0);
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

  const commandRoutes = useMemo(() => {
    const trimmed = commandQuery.trim();
    if (!trimmed) return [];
    const routes: Array<{ id: string; href: string }> = [
      {
        id: "cmd-opt-ask",
        href: `/playground?prompt=${encodeURIComponent(trimmed)}`,
      },
    ];
    commandMatches.kbs.forEach((kb) =>
      routes.push({ id: `cmd-opt-kb-${kb.id}`, href: `/knowledge-bases/${kb.id}` })
    );
    commandMatches.docs.forEach((doc) =>
      routes.push({ id: `cmd-opt-doc-${doc.id}`, href: `/knowledge-bases/${doc.kb_id}` })
    );
    commandMatches.sessions.forEach((sess) =>
      routes.push({ id: `cmd-opt-sess-${sess.id}`, href: `/playground?session=${sess.id}` })
    );
    return routes;
  }, [commandQuery, commandMatches]);

  const isSearchDropdownOpen = searchFocused && commandQuery.trim().length > 0;
  const clampedActiveIdx =
    commandRoutes.length > 0 ? Math.min(activeResultIdx, commandRoutes.length - 1) : 0;

  return (
    <PageShell width="wide">
      <PageHeader
        title={`${getGreeting()}, ${firstName}`}
        description="Monitor Knowledge Bases, ingestion health, query latency, and token telemetry for this workspace."
        badge={
          activeWorkspace ? (
            <Badge variant="outline" className="text-xs font-normal">
              {activeWorkspace.name}
              {activeRole ? ` (${activeRole})` : ""}
            </Badge>
          ) : null
        }
        actions={
          <>
            <Link href="/playground">
              <Button variant="outline" size="sm" className="rounded-xl h-9 px-3.5 cursor-pointer">
                <MessageSquare className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
                Open Playground
              </Button>
            </Link>
            {canEdit && (
              <Link href="/knowledge-bases?create=1">
                <Button size="sm" className="rounded-xl h-9 px-4 cursor-pointer">
                  <Plus className="w-4 h-4 mr-1.5" aria-hidden="true" />
                  New Knowledge Base
                </Button>
              </Link>
            )}
          </>
        }
      />

      {/* Workspace Command Search Bar (Cmd+K / `/`) */}
      <div className="relative">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const chosen = commandRoutes[clampedActiveIdx];
            if (chosen) {
              setSearchFocused(false);
              router.push(chosen.href);
            } else if (commandQuery.trim()) {
              setSearchFocused(false);
              router.push(`/playground?prompt=${encodeURIComponent(commandQuery.trim())}`);
            }
          }}
          className="relative flex items-center"
        >
          <Search
            className="w-4 h-4 text-muted-foreground absolute left-3.5 pointer-events-none"
            aria-hidden="true"
          />
          <input
            ref={searchInputRef}
            type="text"
            role="combobox"
            aria-label="Workspace command search"
            aria-expanded={isSearchDropdownOpen}
            aria-controls="dashboard-command-listbox"
            aria-autocomplete="list"
            aria-activedescendant={
              isSearchDropdownOpen && commandRoutes[clampedActiveIdx]
                ? commandRoutes[clampedActiveIdx].id
                : undefined
            }
            value={commandQuery}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setTimeout(() => setSearchFocused(false), 180)}
            onChange={(e) => {
              setCommandQuery(e.target.value);
              setActiveResultIdx(0);
            }}
            onKeyDown={(e) => {
              if (!commandRoutes.length) return;
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setSearchFocused(true);
                setActiveResultIdx((prev) => (prev + 1) % commandRoutes.length);
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setSearchFocused(true);
                setActiveResultIdx(
                  (prev) => (prev - 1 + commandRoutes.length) % commandRoutes.length
                );
              }
            }}
            placeholder="Search Knowledge Bases, recent documents, or sessions, or press Enter to ask in Playground…"
            className="w-full h-11 rounded-2xl border border-border/80 bg-card pl-10 pr-24 text-sm text-foreground placeholder:text-muted-foreground shadow-xs focus:outline-none focus:ring-2 focus:ring-primary/30"
          />
          <div className="absolute right-2.5 flex items-center gap-1.5">
            {commandQuery && (
              <button
                type="button"
                onClick={() => {
                  setCommandQuery("");
                  setActiveResultIdx(0);
                }}
                className="p-1 text-muted-foreground hover:text-foreground cursor-pointer rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-label="Clear search"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            )}
            <kbd className="hidden sm:inline-flex items-center rounded-lg border border-border bg-muted/60 px-2 py-0.5 text-[10px] font-mono text-muted-foreground">
              ⌘K /
            </kbd>
          </div>
        </form>

        {/* Command Search Instant Dropdown */}
        {isSearchDropdownOpen && (
          <div
            id="dashboard-command-listbox"
            role="listbox"
            aria-label="Command search matches"
            className="absolute left-0 right-0 top-12 z-40 rounded-2xl border border-border bg-popover text-popover-foreground shadow-xl p-2 space-y-2 max-h-96 overflow-y-auto"
          >
            <button
              id="cmd-opt-ask"
              role="option"
              aria-selected={clampedActiveIdx === 0}
              type="button"
              onMouseDown={() =>
                router.push(`/playground?prompt=${encodeURIComponent(commandQuery.trim())}`)
              }
              className={`w-full flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-xs text-foreground transition-colors cursor-pointer ${
                clampedActiveIdx === 0 ? "bg-primary/15" : "bg-primary/5 hover:bg-primary/10"
              }`}
            >
              <span className="flex items-center gap-2 min-w-0">
                <Sparkles className="w-3.5 h-3.5 text-primary shrink-0" aria-hidden="true" />
                <span className="truncate">
                  Ask in RAG Playground: <strong>&ldquo;{commandQuery.trim()}&rdquo;</strong>
                </span>
              </span>
              <ArrowRight className="w-3.5 h-3.5 text-primary shrink-0" aria-hidden="true" />
            </button>

            {commandMatches.kbs.length > 0 && (
              <div className="space-y-0.5">
                <p className="px-3 pt-1 text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">
                  Knowledge Bases
                </p>
                {commandMatches.kbs.map((kb) => {
                  const optId = `cmd-opt-kb-${kb.id}`;
                  const isSel = commandRoutes[clampedActiveIdx]?.id === optId;
                  return (
                    <button
                      key={kb.id}
                      id={optId}
                      role="option"
                      aria-selected={isSel}
                      type="button"
                      onMouseDown={() => router.push(`/knowledge-bases/${kb.id}`)}
                      className={`w-full flex items-center justify-between rounded-xl px-3 py-1.5 text-xs cursor-pointer ${
                        isSel ? "bg-muted" : "hover:bg-muted/60"
                      }`}
                    >
                      <span className="flex items-center gap-2 truncate">
                        <Database className="w-3.5 h-3.5 text-primary shrink-0" aria-hidden="true" />
                        <span className="font-medium truncate">{kb.name}</span>
                      </span>
                      <span className="font-mono text-[10px] text-muted-foreground">
                        {kb.embedding_dim}d
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {commandMatches.docs.length > 0 && (
              <div className="space-y-0.5">
                <p className="px-3 pt-1 text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">
                  Recent Documents
                </p>
                {commandMatches.docs.map((doc) => {
                  const optId = `cmd-opt-doc-${doc.id}`;
                  const isSel = commandRoutes[clampedActiveIdx]?.id === optId;
                  return (
                    <button
                      key={doc.id}
                      id={optId}
                      role="option"
                      aria-selected={isSel}
                      type="button"
                      onMouseDown={() => router.push(`/knowledge-bases/${doc.kb_id}`)}
                      className={`w-full flex items-center justify-between rounded-xl px-3 py-1.5 text-xs cursor-pointer ${
                        isSel ? "bg-muted" : "hover:bg-muted/60"
                      }`}
                    >
                      <span className="flex items-center gap-2 truncate">
                        <FileText className="w-3.5 h-3.5 text-muted-foreground shrink-0" aria-hidden="true" />
                        <span className="truncate">{doc.filename}</span>
                      </span>
                      <span className="text-[10px] text-muted-foreground truncate ml-2">
                        {doc.kb_name}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {commandMatches.sessions.length > 0 && (
              <div className="space-y-0.5">
                <p className="px-3 pt-1 text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">
                  Recent Sessions
                </p>
                {commandMatches.sessions.map((s) => {
                  const optId = `cmd-opt-sess-${s.id}`;
                  const isSel = commandRoutes[clampedActiveIdx]?.id === optId;
                  return (
                    <button
                      key={s.id}
                      id={optId}
                      role="option"
                      aria-selected={isSel}
                      type="button"
                      onMouseDown={() => router.push(`/playground?session=${s.id}`)}
                      className={`w-full flex items-center justify-between rounded-xl px-3 py-1.5 text-xs cursor-pointer ${
                        isSel ? "bg-muted" : "hover:bg-muted/60"
                      }`}
                    >
                      <span className="flex items-center gap-2 truncate">
                        <MessageSquare className="w-3.5 h-3.5 text-muted-foreground shrink-0" aria-hidden="true" />
                        <span className="truncate">{s.title}</span>
                      </span>
                      <span className="text-[10px] text-muted-foreground">
                        {formatRelativeTime(s.created_at)}
                      </span>
                    </button>
                  );
                })}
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
                  ? "border-green/30 bg-green-soft"
                  : "border-border bg-card hover:border-primary/40"
              }`}
            >
              <div className="mt-0.5 shrink-0">
                {step1Done ? (
                  <CheckCircle2 className="w-4 h-4 text-green" aria-hidden="true" />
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
                  ? "border-green/30 bg-green-soft"
                  : "border-border bg-card hover:border-primary/40"
              }`}
            >
              <div className="mt-0.5 shrink-0">
                {step2Done ? (
                  <CheckCircle2 className="w-4 h-4 text-green" aria-hidden="true" />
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
                  ? "border-green/30 bg-green-soft"
                  : "border-border bg-card hover:border-primary/40"
              }`}
            >
              <div className="mt-0.5 shrink-0">
                {step3Done ? (
                  <CheckCircle2 className="w-4 h-4 text-green" aria-hidden="true" />
                ) : (
                  <span className="w-4 h-4 rounded-full border border-primary text-primary text-[10px] font-bold flex items-center justify-center">
                    3
                  </span>
                )}
              </div>
              <div className="min-w-0">
                <p className="text-xs font-semibold text-foreground">
                  Query in Playground or <code className="font-mono">/v1</code> API
                </p>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  Test grounded answers or issue scoped <code className="font-mono">rag_sk_live_…</code> API keys.
                </p>
              </div>
            </Link>
          </CardContent>
        </Card>
      )}

      {/* Balanced 4-Column Workspace KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
        <Card className="rounded-2xl border-border/80 bg-card shadow-xs">
          <CardContent className="p-4">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>Knowledge Bases</span>
              <Database className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
            </div>
            <p className="text-2xl font-bold text-foreground tabular-nums mt-1.5">
              {summary ? `${summary.ready_kbs} / ${summary.total_kbs}` : "-"}
            </p>
            <p className="text-[11px] text-muted-foreground mt-1 truncate">
              {summary && summary.reindexing_kbs > 0 ? (
                <span className="text-gold font-medium">
                  {summary.reindexing_kbs} re-indexing live
                </span>
              ) : (
                "All vector indices ready"
              )}
            </p>
          </CardContent>
        </Card>

        <Card className="rounded-2xl border-border/80 bg-card shadow-xs">
          <CardContent className="p-4">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>Indexed Corpus</span>
              <FileText className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
            </div>
            <p className="text-2xl font-bold text-foreground tabular-nums mt-1.5">
              {summary ? `${summary.ready_documents.toLocaleString()} docs` : "-"}
            </p>
            <div className="flex items-center gap-2 text-[11px] text-muted-foreground mt-1 flex-wrap">
              <span>
                {summary ? `${summary.total_chunks.toLocaleString()} chunks` : "0 chunks"}
              </span>
              {summary && summary.processing_documents > 0 && (
                <span className="text-blue-text inline-flex items-center gap-1">
                  <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                  {summary.processing_documents} active
                </span>
              )}
              {summary && summary.error_documents > 0 && (
                <span className="text-destructive font-medium">
                  {summary.error_documents} failed
                </span>
              )}
            </div>
          </CardContent>
        </Card>

        <Card className="rounded-2xl border-border/80 bg-card shadow-xs">
          <CardContent className="p-4">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>Queries ({days === "all" ? "All" : `${days}D`})</span>
              <Activity className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
            </div>
            <p className="text-2xl font-bold text-foreground tabular-nums mt-1.5">
              {summary ? summary.total_queries.toLocaleString() : "-"}
            </p>
            <p className="text-[11px] text-muted-foreground mt-1 truncate">
              {summary
                ? `${summary.playground_queries} Playground · ${summary.api_queries} API /v1`
                : "Playground vs /v1"}
            </p>
          </CardContent>
        </Card>

        <Card className="rounded-2xl border-border/80 bg-card shadow-xs">
          <CardContent className="p-4">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>Median Latency (p50)</span>
              <Clock className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
            </div>
            <p className="text-2xl font-bold text-foreground tabular-nums mt-1.5">
              {summary?.p50_latency_ms !== null && summary?.p50_latency_ms !== undefined
                ? `${summary.p50_latency_ms} ms`
                : "-"}
            </p>
            <p className="text-[11px] text-muted-foreground mt-1 truncate">
              {summary?.p95_latency_ms !== null && summary?.p95_latency_ms !== undefined
                ? `p95: ${summary.p95_latency_ms} ms`
                : "No latency samples"}{" "}
              &middot; {summary?.connected_llms ?? 0} LLMs
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Workspace Recharts Telemetry Section */}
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
                          <Badge
                            variant="outline"
                            className="bg-gold-soft text-gold border-gold/30 text-[10px]"
                          >
                            Re-indexing {kb.reindex_progress}%
                          </Badge>
                        ) : (
                          <Badge
                            variant="outline"
                            className="bg-green-soft text-green border-green/30 text-[10px]"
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
            <Link href="/playground?tab=history">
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
                              className="text-[9px] h-4 px-1 text-gold border-gold/40 bg-gold-soft"
                            >
                              <AlertTriangle className="w-2.5 h-2.5 mr-0.5" aria-hidden="true" />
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
    </PageShell>
  );
}
