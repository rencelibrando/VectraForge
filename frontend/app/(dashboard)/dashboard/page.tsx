"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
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
import {
  DataTableShell,
  MetricStrip,
  MetricStripItem,
  PageHeader,
  PageShell,
} from "@/components/layout/page-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
      <div className="space-y-3 rounded-lg border border-border bg-card p-4">
        <Skeleton className="h-4 w-44" />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Skeleton className="h-52 w-full" />
          <Skeleton className="h-52 w-full" />
        </div>
      </div>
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

  const [days, setDays] = useState<AnalyticsDays>("30");
  const [selectedKbId, setSelectedKbId] = useState<string>("all");
  const [source, setSource] = useState<AnalyticsSource>("all");
  const [overview, setOverview] =
    useState<WorkspaceAnalyticsOverviewResponse | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [refreshingOverview, setRefreshingOverview] = useState<boolean>(false);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  const [commandOpen, setCommandOpen] = useState(false);
  const [commandQuery, setCommandQuery] = useState("");
  const [dismissedWsMap, setDismissedWsMap] = useState<Record<string, boolean>>(
    {}
  );

  const effectiveKbId = useMemo(() => {
    if (selectedKbId === "all") return "all";
    return knowledgeBases.some((kb) => kb.id === selectedKbId)
      ? selectedKbId
      : "all";
  }, [selectedKbId, knowledgeBases]);

  const quickstartDismissed = useMemo(() => {
    if (!activeWorkspaceId) return false;
    if (dismissedWsMap[activeWorkspaceId]) return true;
    if (typeof window === "undefined") return false;
    try {
      return (
        localStorage.getItem(`vf_quickstart_dismissed_${activeWorkspaceId}`) ===
        "1"
      );
    } catch {
      return false;
    }
  }, [activeWorkspaceId, dismissedWsMap]);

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
        setCommandOpen((prev) => !prev);
      } else if (e.key === "/" && !isTypingField && !commandOpen) {
        e.preventDefault();
        setCommandOpen(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [commandOpen]);

  const requestKey = activeWorkspaceId
    ? `${activeWorkspaceId}:${days}:${effectiveKbId}:${source}:${refreshTick}`
    : null;

  const loadingOverview = Boolean(
    requestKey && loadedKey !== requestKey && !refreshingOverview
  );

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
            err instanceof Error
              ? err.message
              : "Failed to load workspace analytics."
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
  }, [
    activeWorkspaceId,
    days,
    effectiveKbId,
    source,
    refreshTick,
    requestKey,
  ]);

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
        localStorage.setItem(
          `vf_quickstart_dismissed_${activeWorkspaceId}`,
          "1"
        );
      } catch {}
    }
  };

  const commandMatches = useMemo(() => {
    const q = commandQuery.trim().toLowerCase();
    const kbs = knowledgeBases
      .filter(
        (kb) =>
          !q ||
          kb.name.toLowerCase().includes(q) ||
          kb.embedding_model_id.toLowerCase().includes(q)
      )
      .slice(0, 5);
    const docs = (overview?.recent_documents || [])
      .filter(
        (d) =>
          !q ||
          d.filename.toLowerCase().includes(q) ||
          d.kb_name.toLowerCase().includes(q)
      )
      .slice(0, 4);
    const sessions = (overview?.recent_sessions || [])
      .filter(
        (s) =>
          !q ||
          s.title.toLowerCase().includes(q) ||
          (s.kb_name || "").toLowerCase().includes(q)
      )
      .slice(0, 4);
    return { kbs, docs, sessions };
  }, [commandQuery, knowledgeBases, overview]);

  const handleCommandAction = useCallback(
    (value: string) => {
      setCommandOpen(false);
      setCommandQuery("");
      if (value.startsWith("href:")) {
        router.push(value.slice(5));
      }
    },
    [router]
  );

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
  const recentKbs = useMemo(
    () => knowledgeBases.slice(0, 5),
    [knowledgeBases]
  );

  const trimmedQuery = commandQuery.trim();

  return (
    <PageShell width="wide">
      <PageHeader
        title={`${getGreeting()}, ${firstName}`}
        description="Monitor Knowledge Bases, ingestion health, query latency, and token telemetry for this workspace."
        badge={
          activeWorkspace ? (
            <Badge variant="outline" className="font-normal">
              {activeWorkspace.name}
              {activeRole ? ` · ${activeRole}` : ""}
            </Badge>
          ) : null
        }
        actions={
          <>
            <button
              type="button"
              onClick={() => setCommandOpen(true)}
              aria-label="Open workspace command search"
              className="inline-flex h-8 w-full cursor-pointer items-center justify-between gap-3 rounded-md border border-border bg-card px-2.5 text-xs text-muted-foreground transition-colors hover:border-ring/40 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none sm:w-56"
            >
              <span className="inline-flex items-center gap-1.5 truncate">
                <Search className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">Jump or ask…</span>
              </span>
              <kbd className="hidden rounded border border-border bg-muted px-1.5 py-0.25 font-mono text-[10px] text-muted-foreground sm:inline-block">
                ⌘K
              </kbd>
            </button>

            <Button variant="outline" size="sm" render={<Link href="/playground" />}>
              <MessageSquare aria-hidden="true" />
              <span>Playground</span>
            </Button>

            {canEdit ? (
              <Button size="sm" render={<Link href="/knowledge-bases?create=1" />}>
                <Plus aria-hidden="true" />
                <span>New Knowledge Base</span>
              </Button>
            ) : null}
          </>
        }
      />

      <Dialog open={commandOpen} onOpenChange={setCommandOpen}>
        <DialogContent
          showCloseButton={false}
          className="gap-0 overflow-hidden p-0 sm:max-w-xl"
        >
          <DialogHeader className="sr-only">
            <DialogTitle>Workspace Command Search</DialogTitle>
            <DialogDescription>
              Search Knowledge Bases, recent documents, Playground sessions, or
              ask a question in RAG Playground.
            </DialogDescription>
          </DialogHeader>
          <Command
            query={commandQuery}
            onQueryChange={setCommandQuery}
            onAction={handleCommandAction}
            filter={() => true}
            className="border-0 rounded-none"
          >
            <CommandInput
              aria-label="Workspace command search"
              placeholder="Search Knowledge Bases, documents, sessions, or press Enter to ask in Playground…"
              autoFocus
            />
            <CommandEmpty>No matching workspace resources.</CommandEmpty>
            <CommandList className="max-h-96">
              {trimmedQuery ? (
                <CommandGroup>
                  <CommandGroupLabel>RAG Playground</CommandGroupLabel>
                  <CommandItem
                    value={`href:/playground?prompt=${encodeURIComponent(trimmedQuery)}`}
                    label={`Ask in RAG Playground: ${trimmedQuery}`}
                  >
                    <Sparkles
                      className="size-3.5 shrink-0 text-primary"
                      aria-hidden="true"
                    />
                    <span className="min-w-0 flex-1 truncate">
                      Ask in RAG Playground:{" "}
                      <strong className="font-semibold">
                        &ldquo;{trimmedQuery}&rdquo;
                      </strong>
                    </span>
                    <ArrowRight
                      className="size-3.5 shrink-0 text-muted-foreground"
                      aria-hidden="true"
                    />
                  </CommandItem>
                </CommandGroup>
              ) : null}

              {commandMatches.kbs.length > 0 ? (
                <CommandGroup>
                  <CommandGroupLabel>Knowledge Bases</CommandGroupLabel>
                  {commandMatches.kbs.map((kb) => (
                    <CommandItem
                      key={kb.id}
                      value={`href:/knowledge-bases/${kb.id}`}
                      label={kb.name}
                    >
                      <Database
                        className="size-3.5 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                      <span className="min-w-0 flex-1 truncate font-medium">
                        {kb.name}
                      </span>
                      <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
                        {kb.embedding_dim}d
                      </span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              ) : null}

              {commandMatches.docs.length > 0 ? (
                <CommandGroup>
                  <CommandGroupLabel>Recent Documents</CommandGroupLabel>
                  {commandMatches.docs.map((doc) => (
                    <CommandItem
                      key={doc.id}
                      value={`href:/knowledge-bases/${doc.kb_id}`}
                      label={doc.filename}
                    >
                      <FileText
                        className="size-3.5 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                      <span className="min-w-0 flex-1 truncate">
                        {doc.filename}
                      </span>
                      <span className="max-w-36 truncate text-[10px] text-muted-foreground">
                        {doc.kb_name}
                      </span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              ) : null}

              {commandMatches.sessions.length > 0 ? (
                <CommandGroup>
                  <CommandGroupLabel>Recent Sessions</CommandGroupLabel>
                  {commandMatches.sessions.map((sess) => (
                    <CommandItem
                      key={sess.id}
                      value={`href:/playground?session=${sess.id}`}
                      label={sess.title}
                    >
                      <MessageSquare
                        className="size-3.5 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                      <span className="min-w-0 flex-1 truncate">
                        {sess.title}
                      </span>
                      <span className="text-[10px] text-muted-foreground tabular-nums">
                        {formatRelativeTime(sess.created_at)}
                      </span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              ) : null}
            </CommandList>
          </Command>
        </DialogContent>
      </Dialog>

      {showQuickstart ? (
        <section
          aria-label="Workspace Quickstart Checklist"
          className="overflow-hidden rounded-lg border border-border bg-card"
        >
          <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/25 px-4 py-2.5">
            <div className="flex items-center gap-2">
              <Sparkles
                className="size-3.5 text-primary"
                aria-hidden="true"
              />
              <h2 className="text-xs font-semibold text-foreground">
                Workspace Quickstart
              </h2>
              <span className="hidden text-xs text-muted-foreground sm:inline">
                Launch your first grounded RAG pipeline in three steps.
              </span>
            </div>
            <button
              type="button"
              onClick={dismissQuickstart}
              aria-label="Dismiss quickstart checklist"
              className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </div>
          <div className="grid grid-cols-1 divide-y divide-border md:grid-cols-3 md:divide-x md:divide-y-0">
            <Link
              href="/knowledge-bases?create=1"
              className="flex items-start gap-3 px-4 py-3.5 transition-colors hover:bg-muted/30"
            >
              <div className="mt-0.5 shrink-0">
                {step1Done ? (
                  <CheckCircle2
                    className="size-4 text-green"
                    aria-hidden="true"
                  />
                ) : (
                  <span className="flex size-4 items-center justify-center rounded-full border border-primary text-[10px] font-semibold text-primary">
                    1
                  </span>
                )}
              </div>
              <div className="min-w-0">
                <p className="text-xs font-semibold text-foreground">
                  Create a Knowledge Base
                </p>
                <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
                  Pick a local or cloud embedding model &amp; chunking strategy.
                </p>
              </div>
            </Link>

            <Link
              href={
                firstKbId ? `/knowledge-bases/${firstKbId}` : "/knowledge-bases"
              }
              className="flex items-start gap-3 px-4 py-3.5 transition-colors hover:bg-muted/30"
            >
              <div className="mt-0.5 shrink-0">
                {step2Done ? (
                  <CheckCircle2
                    className="size-4 text-green"
                    aria-hidden="true"
                  />
                ) : (
                  <span className="flex size-4 items-center justify-center rounded-full border border-primary text-[10px] font-semibold text-primary">
                    2
                  </span>
                )}
              </div>
              <div className="min-w-0">
                <p className="text-xs font-semibold text-foreground">
                  Upload &amp; Index Documents
                </p>
                <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
                  Ingest PDF, DOCX, Markdown, CSV, XLSX, PPTX, HTML, or JSON
                  files.
                </p>
              </div>
            </Link>

            <Link
              href="/playground"
              className="flex items-start gap-3 px-4 py-3.5 transition-colors hover:bg-muted/30"
            >
              <div className="mt-0.5 shrink-0">
                {step3Done ? (
                  <CheckCircle2
                    className="size-4 text-green"
                    aria-hidden="true"
                  />
                ) : (
                  <span className="flex size-4 items-center justify-center rounded-full border border-primary text-[10px] font-semibold text-primary">
                    3
                  </span>
                )}
              </div>
              <div className="min-w-0">
                <p className="text-xs font-semibold text-foreground">
                  Query in Playground or{" "}
                  <code className="font-mono text-[11px]">/v1</code> API
                </p>
                <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
                  Test grounded answers or issue scoped{" "}
                  <code className="font-mono text-[10px]">rag_sk_live_…</code>{" "}
                  API keys.
                </p>
              </div>
            </Link>
          </div>
        </section>
      ) : null}

      <MetricStrip columns={4}>
        <MetricStripItem
          label="Knowledge Bases"
          icon={<Database className="size-3.5" aria-hidden="true" />}
          value={summary ? `${summary.ready_kbs} / ${summary.total_kbs}` : "-"}
          subtext={
            summary && summary.reindexing_kbs > 0 ? (
              <span className="font-medium text-gold">
                {summary.reindexing_kbs} re-indexing live
              </span>
            ) : (
              "All vector indices ready"
            )
          }
        />

        <MetricStripItem
          label="Indexed Corpus"
          icon={<FileText className="size-3.5" aria-hidden="true" />}
          value={
            summary ? `${summary.ready_documents.toLocaleString()} docs` : "-"
          }
          subtext={
            <span className="inline-flex flex-wrap items-center gap-2 tabular-nums">
              <span>
                {summary
                  ? `${summary.total_chunks.toLocaleString()} chunks`
                  : "0 chunks"}
              </span>
              {summary && summary.processing_documents > 0 ? (
                <span className="inline-flex items-center gap-1 text-blue-text">
                  <Loader2
                    className="size-3 animate-spin"
                    aria-hidden="true"
                  />
                  {summary.processing_documents} active
                </span>
              ) : null}
              {summary && summary.error_documents > 0 ? (
                <span className="font-medium text-destructive">
                  {summary.error_documents} failed
                </span>
              ) : null}
            </span>
          }
        />

        <MetricStripItem
          label={`Queries (${days === "all" ? "All" : `${days}D`})`}
          icon={<Activity className="size-3.5" aria-hidden="true" />}
          value={summary ? summary.total_queries.toLocaleString() : "-"}
          subtext={
            summary
              ? `${summary.playground_queries} Playground · ${summary.api_queries} API /v1`
              : "Playground vs /v1"
          }
        />

        <MetricStripItem
          label="Median Latency (p50)"
          icon={<Clock className="size-3.5" aria-hidden="true" />}
          value={
            summary?.p50_latency_ms !== null &&
            summary?.p50_latency_ms !== undefined
              ? `${summary.p50_latency_ms} ms`
              : "-"
          }
          subtext={
            <>
              {summary?.p95_latency_ms !== null &&
              summary?.p95_latency_ms !== undefined
                ? `p95: ${summary.p95_latency_ms} ms`
                : "No latency samples"}{" "}
              · {summary?.connected_llms ?? 0} LLMs
            </>
          }
        />
      </MetricStrip>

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

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <DataTableShell
          className="xl:col-span-6"
          header={
            <>
              <div>
                <h2 className="text-[13px] font-semibold text-foreground">
                  Recent Knowledge Bases
                </h2>
                <p className="text-[11px] text-muted-foreground">
                  Active indices, vector dimensions, and document counts
                </p>
              </div>
              <Button variant="ghost" size="xs" render={<Link href="/knowledge-bases" />}>
                <span>View all</span>
                <ArrowRight className="size-3" aria-hidden="true" />
              </Button>
            </>
          }
          empty={recentKbs.length === 0}
          emptyState={
            <p className="text-xs text-muted-foreground">
              No Knowledge Bases created yet.
            </p>
          }
        >
          <div className="divide-y divide-border">
            {recentKbs.map((kb) => (
              <div
                key={kb.id}
                className="flex flex-col justify-between gap-2.5 px-4 py-3 transition-colors hover:bg-muted/30 sm:flex-row sm:items-center"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      href={`/knowledge-bases/${kb.id}`}
                      className="truncate text-[13px] font-medium text-foreground hover:text-primary"
                    >
                      {kb.name}
                    </Link>
                    {kb.status === "reindexing" ? (
                      <Badge variant="warning" className="text-[10px]">
                        Re-indexing {kb.reindex_progress}%
                      </Badge>
                    ) : (
                      <Badge variant="success" className="text-[10px]">
                        Ready
                      </Badge>
                    )}
                  </div>
                  <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground tabular-nums">
                    {kb.embedding_model_id} · {kb.embedding_dim}d · v
                    {kb.active_index_version} · {kb.document_count ?? 0} docs ·{" "}
                    {(kb.chunk_count ?? 0).toLocaleString()} chunks
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5 self-end sm:self-center">
                  <Button variant="ghost" size="xs" render={<Link href={`/playground?kb=${kb.id}`} />}>
                    Test
                  </Button>
                  <Button variant="outline" size="xs" render={<Link href={`/knowledge-bases/${kb.id}`} />}>
                    Manage
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </DataTableShell>

        <DataTableShell
          className="xl:col-span-6"
          header={
            <>
              <div>
                <h2 className="text-[13px] font-semibold text-foreground">
                  Recent Ingestion &amp; Playground Activity
                </h2>
                <p className="text-[11px] text-muted-foreground">
                  Latest document pipeline updates and workspace chat sessions
                </p>
              </div>
              <Button variant="ghost" size="xs" render={<Link href="/playground?tab=history" />}>
                <span>History</span>
                <ArrowRight className="size-3" aria-hidden="true" />
              </Button>
            </>
          }
        >
          <div className="divide-y divide-border">
            <div className="bg-muted/20 px-4 py-1.5 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
              Latest Document Ingestion
            </div>
            {!overview || overview.recent_documents.length === 0 ? (
              <p className="px-4 py-4 text-xs text-muted-foreground">
                No documents uploaded in this workspace yet.
              </p>
            ) : (
              overview.recent_documents.slice(0, 4).map((doc) => (
                <Link
                  key={doc.id}
                  href={`/knowledge-bases/${doc.kb_id}`}
                  className="flex items-center justify-between gap-3 px-4 py-2.5 transition-colors hover:bg-muted/30"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <FileText
                        className="size-3.5 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                      <span className="truncate text-xs font-medium text-foreground">
                        {doc.filename}
                      </span>
                      {doc.warnings_count > 0 ? (
                        <Badge
                          variant="warning"
                          className="h-4 gap-0.5 px-1 text-[9px] tabular-nums"
                        >
                          <AlertTriangle
                            className="size-2.5"
                            aria-hidden="true"
                          />
                          {doc.warnings_count}
                        </Badge>
                      ) : null}
                    </div>
                    <p className="mt-0.5 truncate text-[11px] text-muted-foreground tabular-nums">
                      {doc.kb_name} · {doc.chunk_count} chunks ·{" "}
                      {formatRelativeTime(doc.updated_at)}
                    </p>
                  </div>
                  <Badge
                    variant={
                      doc.status === "error"
                        ? "destructive"
                        : doc.status === "ready"
                          ? "success"
                          : "secondary"
                    }
                    className="shrink-0 text-[10px] capitalize"
                  >
                    {doc.status === "ready"
                      ? "Ready"
                      : doc.status === "error"
                        ? "Error"
                        : `${doc.status} ${doc.progress}%`}
                  </Badge>
                </Link>
              ))
            )}

            <div className="bg-muted/20 px-4 py-1.5 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
              Recent Playground Sessions
            </div>
            {!overview || overview.recent_sessions.length === 0 ? (
              <p className="px-4 py-4 text-xs text-muted-foreground">
                No Playground sessions started yet.
              </p>
            ) : (
              overview.recent_sessions.slice(0, 4).map((sess) => (
                <Link
                  key={sess.id}
                  href={`/playground?session=${sess.id}`}
                  className="flex items-center justify-between gap-3 px-4 py-2.5 transition-colors hover:bg-muted/30"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <MessageSquare
                      className="size-3.5 shrink-0 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <span className="truncate text-xs font-medium text-foreground">
                      {sess.title}
                    </span>
                    {sess.kb_name ? (
                      <Badge
                        variant="outline"
                        className="hidden h-4 px-1.5 text-[10px] sm:inline-flex"
                      >
                        {sess.kb_name}
                      </Badge>
                    ) : null}
                  </div>
                  <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                    {formatRelativeTime(sess.created_at)}
                  </span>
                </Link>
              ))
            )}
          </div>
        </DataTableShell>
      </div>
    </PageShell>
  );
}
