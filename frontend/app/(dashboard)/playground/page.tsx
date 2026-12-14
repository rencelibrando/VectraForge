"use client";

import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  Cpu,
  Database,
  FileSearch,
  Filter,
  History as HistoryIcon,
  Loader2,
  MessageSquare,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { useAuth } from "@/context/auth-context";
import { useChat, type PlaygroundMessage } from "@/context/chat-context";
import { useWorkspace } from "@/context/workspace-context";
import { PageShell } from "@/components/layout/page-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SegmentedControlField } from "@/components/ui/segmented-control";
import { SelectField } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { FILTER_OPERATOR_OPTIONS } from "@/lib/retrieval-config";
import {
  getPlaygroundGreeting,
  getPlaygroundInputPlaceholder,
  getStarterPromptsForKb,
} from "@/lib/user-persona";
import { ChatMessageItem } from "@/components/playground/chat-message-item";
import { QueryHistoryPanel } from "@/components/playground/query-history-panel";
import { RetrievalResultsView } from "@/components/playground/retrieval-results-view";
import { SourcesGroundingDrawer } from "@/components/playground/sources-grounding-drawer";
import type {
  CitationItem,
  MetadataFilterOperator,
} from "@/types/rag-contracts";

const DocumentPreview = dynamic(
  () =>
    import("@/components/document-preview").then((mod) => mod.DocumentPreview),
  {
    ssr: false,
    loading: () => (
      <div className="flex h-full items-center justify-center gap-2 text-xs text-muted-foreground">
        <Loader2
          className="size-4 animate-spin text-primary"
          aria-hidden="true"
        />
        Loading document preview…
      </div>
    ),
  }
);

const SaveToEvalDialog = dynamic(
  () =>
    import(
      "@/components/knowledge-bases/eval-studio/save-to-eval-dialog"
    ).then((mod) => mod.SaveToEvalDialog),
  { ssr: false }
);

const subscribeDesktopViewport = (onStoreChange: () => void) => {
  if (typeof window === "undefined") return () => {};
  const mql = window.matchMedia("(min-width: 1024px)");
  mql.addEventListener("change", onStoreChange);
  return () => mql.removeEventListener("change", onStoreChange);
};

const getDesktopViewportSnapshot = () =>
  typeof window !== "undefined" &&
  window.matchMedia("(min-width: 1024px)").matches;

const getDesktopViewportServerSnapshot = () => false;

function PlaygroundContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user } = useAuth();
  const {
    activeWorkspaceId,
    knowledgeBases,
    isLoading: loadingWorkspace,
  } = useWorkspace();
  const {
    mode,
    setMode,
    selectedKbId,
    setSelectedKbId,
    extraKbIds,
    setExtraKbIds,
    activeKbIds,
    bypassCache,
    setBypassCache,
    aclGroupsInput,
    setAclGroupsInput,
    selectedKb,
    selectedLlmId,
    setSelectedLlmId,
    llmConnections,
    metadataFilters,
    setMetadataFilters,
    sessionId,
    sessionTitle,
    messages,
    selectedTurnId,
    setSelectedTurnId,
    retrievalQuery,
    retrievalResults,
    retrievalLatencyMs,
    retrievalReranker,
    retrievalIndexVersion,
    retrievalAbstained,
    isTyping,
    isLoadingSession,
    statusMessage,
    error,
    clearError,
    startNewChat,
    loadSession,
    sendQuery,
    stopGeneration,
  } = useChat();

  const [inputText, setInputText] = useState(
    () => searchParams.get("prompt")?.trim() || ""
  );
  const isDesktopViewport = useSyncExternalStore(
    subscribeDesktopViewport,
    getDesktopViewportSnapshot,
    getDesktopViewportServerSnapshot
  );
  const [drawerOverride, setDrawerOverride] = useState<boolean | null>(null);
  const drawerOpen = drawerOverride ?? isDesktopViewport;
  const setDrawerOpen = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      setDrawerOverride((prev) => {
        const current = prev ?? isDesktopViewport;
        return typeof next === "function" ? next(current) : next;
      });
    },
    [isDesktopViewport]
  );
  const [filterOpen, setFilterOpen] = useState(false);
  const [multiKbOpen, setMultiKbOpen] = useState(false);
  const [previewCitation, setPreviewCitation] = useState<CitationItem | null>(
    null
  );
  const [evalTargetTurn, setEvalTargetTurn] = useState<{
    question: string;
    msg: PlaygroundMessage;
  } | null>(null);

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const isNearBottomRef = useRef<boolean>(true);
  const loadedParamRef = useRef<string>("");
  const prevWorkspaceRef = useRef<string | null>(activeWorkspaceId);

  const activeTab =
    searchParams.get("tab")?.trim() === "history" ? "history" : "playground";

  useEffect(() => {
    if (
      prevWorkspaceRef.current &&
      prevWorkspaceRef.current !== activeWorkspaceId
    ) {
      loadedParamRef.current = "";
      if (searchParams.get("session") || searchParams.get("kb")) {
        router.replace(
          activeTab === "history" ? "/playground?tab=history" : "/playground",
          { scroll: false }
        );
      }
    }
    prevWorkspaceRef.current = activeWorkspaceId;
  }, [activeWorkspaceId, activeTab, router, searchParams]);

  useEffect(() => {
    if (!activeWorkspaceId) return;
    const sessionParam = searchParams.get("session")?.trim() || "";
    const kbParam = searchParams.get("kb")?.trim() || "";
    const promptParam = searchParams.get("prompt")?.trim() || "";
    const modeParam = searchParams.get("mode")?.trim() || "";
    const signature = `${activeWorkspaceId}|${sessionParam}|${kbParam}|${promptParam}|${modeParam}`;
    if (loadedParamRef.current === signature) return;
    loadedParamRef.current = signature;

    const applyParams = async () => {
      if (modeParam === "retrieve" || modeParam === "chat") {
        setMode(modeParam);
      }
      if (sessionParam) {
        await loadSession(sessionParam);
        return;
      }
      if (kbParam && knowledgeBases.some((kb) => kb.id === kbParam)) {
        setSelectedKbId(kbParam);
      }
      if (promptParam) {
        setInputText(promptParam);
      }
    };
    void applyParams();
  }, [
    activeWorkspaceId,
    knowledgeBases,
    loadSession,
    searchParams,
    setMode,
    setSelectedKbId,
  ]);

  const handleTabChange = useCallback(
    (nextTab: string) => {
      if (nextTab === "history") {
        router.replace("/playground?tab=history", { scroll: false });
        return;
      }
      router.replace(
        sessionId
          ? `/playground?session=${encodeURIComponent(sessionId)}`
          : "/playground",
        { scroll: false }
      );
    },
    [router, sessionId]
  );

  const handleStartNewChat = useCallback(
    (overrideKbId?: string) => {
      startNewChat(overrideKbId);
      if (searchParams.get("session") || searchParams.get("tab")) {
        router.replace("/playground", { scroll: false });
      }
    },
    [router, searchParams, startNewChat]
  );

  const handleSelectHistorySession = useCallback(
    async (targetSessionId: string) => {
      loadedParamRef.current = `${activeWorkspaceId || ""}|${targetSessionId}|||`;
      router.replace(
        `/playground?session=${encodeURIComponent(targetSessionId)}`,
        { scroll: false }
      );
      await loadSession(targetSessionId);
    },
    [activeWorkspaceId, loadSession, router]
  );

  const handleSessionDeleted = useCallback(
    (deletedSessionId: string) => {
      if (sessionId === deletedSessionId) {
        startNewChat();
      }
    },
    [sessionId, startNewChat]
  );

  const handleTranscriptScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    isNearBottomRef.current = distanceFromBottom < 120;
  }, []);

  useEffect(() => {
    if (!isNearBottomRef.current) return;
    const el = scrollContainerRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [messages, isTyping]);

  const handleOpenSources = useCallback(
    (msgId: string) => {
      setSelectedTurnId(msgId);
      setDrawerOpen(true);
    },
    [setSelectedTurnId, setDrawerOpen]
  );

  const activeTurn: PlaygroundMessage | null = useMemo(() => {
    if (selectedTurnId) {
      const found = messages.find((m) => m.id === selectedTurnId);
      if (found && found.role === "assistant") return found;
    }
    const reversed = [...messages].reverse();
    return reversed.find((m) => m.role === "assistant") ?? null;
  }, [messages, selectedTurnId]);

  const activeFilterCount = useMemo(
    () => metadataFilters.filter((f) => f.key.trim() && f.value.trim()).length,
    [metadataFilters]
  );

  const starterPrompts = useMemo(
    () => getStarterPromptsForKb(selectedKb),
    [selectedKb]
  );

  const firstName = useMemo(() => {
    const raw =
      (user?.user_metadata?.full_name as string | undefined) ||
      user?.email?.split("@")[0] ||
      "";
    return raw.trim().split(/\s+/)[0] || "";
  }, [user]);

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = inputText.trim();
    if (!trimmed || isTyping) return;
    setInputText("");
    await sendQuery(trimmed);
  };

  if (
    loadingWorkspace &&
    knowledgeBases.length === 0 &&
    activeTab !== "history"
  ) {
    return (
      <PageShell width="full" scroll="locked">
        <div className="flex flex-1 items-center justify-center gap-2 bg-background text-muted-foreground">
          <Loader2
            className="size-4 animate-spin text-primary"
            aria-hidden="true"
          />
          <span className="text-xs font-medium">Loading RAG Playground…</span>
        </div>
      </PageShell>
    );
  }

  return (
    <PageShell width="full" scroll="locked">
      <Tabs
        value={activeTab}
        onValueChange={handleTabChange}
        className="flex min-h-0 flex-1 flex-col gap-0 overflow-hidden bg-background"
      >
        <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border bg-background px-3 sm:px-4">
          <TabsList
            aria-label="Playground sections"
            className="h-full w-fit shrink-0 border-b-0"
          >
            <TabsTrigger value="playground" className="h-full px-2.5 sm:px-3">
              <MessageSquare className="size-3.5" aria-hidden="true" />
              Playground
            </TabsTrigger>
            <TabsTrigger value="history" className="h-full px-2.5 sm:px-3">
              <HistoryIcon className="size-3.5" aria-hidden="true" />
              History
            </TabsTrigger>
          </TabsList>

          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="xs"
              aria-label="Start new chat"
              onClick={() => handleStartNewChat()}
            >
              <Plus aria-hidden="true" />
              <span className="hidden sm:inline">New Chat</span>
            </Button>

            {activeTab === "playground" &&
            knowledgeBases.length > 0 &&
            mode === "chat" ? (
              <Button
                type="button"
                variant={drawerOpen ? "secondary" : "outline"}
                size="xs"
                onClick={() => setDrawerOpen((prev) => !prev)}
                aria-pressed={drawerOpen}
                aria-label="Toggle Sources and Grounding drawer"
                title="Toggle Sources & Grounding Drawer"
              >
                {drawerOpen ? (
                  <PanelRightClose aria-hidden="true" />
                ) : (
                  <PanelRightOpen aria-hidden="true" />
                )}
                <span className="hidden sm:inline">Sources</span>
              </Button>
            ) : null}
          </div>
        </div>

        <TabsContent
          value="playground"
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          {loadingWorkspace && knowledgeBases.length === 0 ? (
            <div className="flex flex-1 items-center justify-center gap-2 p-8 text-xs text-muted-foreground">
              <Loader2 className="size-4 animate-spin text-primary" aria-hidden="true" />
              <span>Loading Knowledge Bases…</span>
            </div>
          ) : knowledgeBases.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center space-y-3 p-8 text-center">
              <div className="flex size-10 items-center justify-center rounded-lg border border-border bg-muted text-muted-foreground">
                <Database className="size-5" aria-hidden="true" />
              </div>
              <div className="max-w-md space-y-1">
                <h1 className="text-sm font-semibold text-foreground">
                  Create a Knowledge Base First
                </h1>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Upload your team documents into a Knowledge Base to test
                  hybrid retrieval, reranking, guardrails, and cited RAG
                  responses here.
                </p>
              </div>
              <Button size="sm" render={<Link href="/knowledge-bases?create=1" />}>
                <Plus aria-hidden="true" />
                <span>New Knowledge Base</span>
              </Button>
            </div>
          ) : (
            <>
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/20 px-4 py-2">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <div className="flex min-w-0 max-w-[260px] items-center gap-1.5">
                    <Database
                      className="size-3.5 shrink-0 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <SelectField
                      ariaLabel="Select Knowledge Base"
                      size="sm"
                      value={selectedKbId}
                      onValueChange={(nextKb) => {
                        setSelectedKbId(nextKb);
                        if (messages.length > 0) {
                          handleStartNewChat(nextKb);
                        }
                      }}
                      options={knowledgeBases.map((kb) => ({
                        value: kb.id,
                        label: `${kb.name} (${kb.embedding_dim}d · ${kb.ready_document_count ?? 0} docs)`,
                      }))}
                    />
                  </div>

                  <SegmentedControlField
                    value={mode}
                    onValueChange={setMode}
                    ariaLabel="Playground query mode"
                    size="sm"
                    options={[
                      {
                        value: "chat",
                        label: (
                          <>
                            <MessageSquare
                              className="size-3"
                              aria-hidden="true"
                            />
                            Full RAG
                          </>
                        ),
                      },
                      {
                        value: "retrieve",
                        label: (
                          <>
                            <FileSearch
                              className="size-3"
                              aria-hidden="true"
                            />
                            Retrieval-Only
                          </>
                        ),
                      },
                    ]}
                  />

                  {mode === "chat" ? (
                    <div className="flex min-w-0 max-w-[230px] items-center gap-1.5">
                      <Cpu
                        className="size-3.5 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                      <SelectField
                        ariaLabel="Select LLM Connection"
                        size="sm"
                        value={selectedLlmId}
                        onValueChange={setSelectedLlmId}
                        options={[
                          {
                            value: "",
                            label: (() => {
                              const effId =
                                selectedKb?.effective_config?.default_llm_connection_id ||
                                selectedKb?.default_llm_connection_id ||
                                null;
                              const resolved =
                                (effId ? llmConnections.find((c) => c.id === effId) : null) ||
                                llmConnections.find((c) => c.is_default);
                              return resolved
                                ? `Default: ${resolved.name} (${resolved.model_id})`
                                : "KB / Workspace Default LLM";
                            })(),
                          },
                          ...llmConnections.map((conn) => ({
                            value: conn.id,
                            label: `${conn.name} (${conn.model_id})${
                              conn.is_default ? " · Default" : ""
                            }`,
                          })),
                        ]}
                      />
                    </div>
                  ) : null}
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  {knowledgeBases.length > 1 ? (
                    <Button
                      type="button"
                      variant={
                        activeKbIds.length > 1 || multiKbOpen
                          ? "secondary"
                          : "outline"
                      }
                      size="xs"
                      onClick={() => setMultiKbOpen((prev) => !prev)}
                      aria-expanded={multiKbOpen}
                    >
                      <Database aria-hidden="true" />
                      Multi-KB
                      {activeKbIds.length > 1 ? (
                        <Badge
                          variant="default"
                          className="ml-0.5 h-4 px-1 text-[10px] tabular-nums"
                        >
                          {activeKbIds.length}
                        </Badge>
                      ) : null}
                    </Button>
                  ) : null}

                  <Button
                    type="button"
                    variant={
                      activeFilterCount > 0 || filterOpen
                        ? "secondary"
                        : "outline"
                    }
                    size="xs"
                    onClick={() => setFilterOpen((prev) => !prev)}
                    aria-expanded={filterOpen}
                  >
                    <Filter aria-hidden="true" />
                    Filters
                    {activeFilterCount > 0 ? (
                      <Badge
                        variant="default"
                        className="ml-0.5 h-4 px-1 text-[10px] tabular-nums"
                      >
                        {activeFilterCount}
                      </Badge>
                    ) : null}
                  </Button>
                </div>
              </div>

              {multiKbOpen && knowledgeBases.length > 1 ? (
                <div className="shrink-0 space-y-2 border-b border-border bg-card px-4 py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[11px] font-medium text-foreground">
                      Federated Multi-KB Search (primary KB plus up to 7
                      additional KBs)
                    </p>
                    {extraKbIds.length > 0 ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() => setExtraKbIds([])}
                      >
                        Reset to single KB
                      </Button>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {knowledgeBases.map((kb) => {
                      const isPrimary = kb.id === selectedKbId;
                      const isSelected = activeKbIds.includes(kb.id);
                      return (
                        <button
                          key={kb.id}
                          type="button"
                          disabled={isPrimary}
                          aria-pressed={isSelected}
                          onClick={() => {
                            if (isPrimary) return;
                            setExtraKbIds((prev) => {
                              if (prev.includes(kb.id))
                                return prev.filter((id) => id !== kb.id);
                              if (activeKbIds.length >= 8) return prev;
                              return [...prev, kb.id];
                            });
                          }}
                          className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] transition-colors ${
                            isSelected
                              ? "border-primary/40 bg-primary/10 font-medium text-primary"
                              : "border-border bg-background text-muted-foreground hover:text-foreground"
                          } ${isPrimary ? "cursor-default opacity-80" : "cursor-pointer"}`}
                        >
                          <span>{kb.name}</span>
                          <span className="font-mono text-[10px] opacity-75">
                            ({kb.embedding_dim}d)
                          </span>
                          {isPrimary ? (
                            <span className="text-[9px] uppercase">Primary</span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {filterOpen ? (
                <div className="shrink-0 space-y-2.5 border-b border-border bg-card px-4 py-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-[11px] font-medium text-foreground">
                      Metadata Filter DSL, ACL Groups &amp; Cache Override
                    </p>
                    <div className="flex items-center gap-3">
                      <label className="inline-flex cursor-pointer items-center gap-2 text-[11px] text-foreground">
                        <Switch
                          checked={bypassCache}
                          onCheckedChange={setBypassCache}
                          size="sm"
                        />
                        <span>Bypass Semantic Cache</span>
                      </label>
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        onClick={() =>
                          setMetadataFilters((prev) => [
                            ...prev,
                            { key: "", op: "$eq", value: "" },
                          ])
                        }
                      >
                        <Plus aria-hidden="true" />
                        Add Filter
                      </Button>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      value={aclGroupsInput}
                      onChange={(e) => setAclGroupsInput(e.target.value)}
                      placeholder="Optional ACL groups (comma-separated, e.g. hr,managers)"
                      aria-label="Caller ACL groups"
                      className="h-7.5 max-w-sm text-xs"
                    />
                  </div>

                  {metadataFilters.length === 0 ? (
                    <p className="text-[11px] text-muted-foreground">
                      No request filters set. Click &ldquo;Add Filter&rdquo; to
                      narrow results with DSL operators.
                    </p>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2">
                      {metadataFilters.map((pair, idx) => (
                        <div key={idx} className="flex items-center gap-1">
                          <Input
                            value={pair.key}
                            onChange={(e) =>
                              setMetadataFilters((prev) =>
                                prev.map((item, i) =>
                                  i === idx
                                    ? { ...item, key: e.target.value }
                                    : item
                                )
                              )
                            }
                            placeholder="key (e.g. department)"
                            className="h-7 w-32 text-xs"
                          />
                          <div className="w-32">
                            <SelectField
                              size="sm"
                              ariaLabel={`Filter operator ${idx + 1}`}
                              value={pair.op || "$eq"}
                              onValueChange={(val) =>
                                setMetadataFilters((prev) =>
                                  prev.map((item, i) =>
                                    i === idx
                                      ? {
                                          ...item,
                                          op: val as MetadataFilterOperator,
                                        }
                                      : item
                                  )
                                )
                              }
                              options={FILTER_OPERATOR_OPTIONS}
                            />
                          </div>
                          <Input
                            value={pair.value}
                            onChange={(e) =>
                              setMetadataFilters((prev) =>
                                prev.map((item, i) =>
                                  i === idx
                                    ? { ...item, value: e.target.value }
                                    : item
                                )
                              )
                            }
                            placeholder="value"
                            className="h-7 w-32 text-xs"
                          />
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            aria-label={`Remove filter ${idx + 1}`}
                            onClick={() =>
                              setMetadataFilters((prev) =>
                                prev.filter((_, i) => i !== idx)
                              )
                            }
                            className="text-muted-foreground hover:text-destructive"
                          >
                            <Trash2 className="size-3.5" aria-hidden="true" />
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ) : null}

              {error ? (
                <div
                  role="alert"
                  className="flex shrink-0 items-center justify-between gap-2 border-b border-destructive/25 bg-destructive-soft px-4 py-2 text-xs text-destructive"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <AlertTriangle
                      className="size-4 shrink-0"
                      aria-hidden="true"
                    />
                    <span className="truncate">{error}</span>
                  </span>
                  <button
                    type="button"
                    onClick={clearError}
                    aria-label="Dismiss error"
                    className="cursor-pointer rounded p-0.5 hover:bg-destructive/10"
                  >
                    <X className="size-3.5" aria-hidden="true" />
                  </button>
                </div>
              ) : null}

              <div className="flex min-h-0 flex-1 overflow-hidden">
                <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                  {mode === "retrieve" ? (
                    <RetrievalResultsView
                      query={retrievalQuery}
                      chunks={retrievalResults}
                      latencyMs={retrievalLatencyMs}
                      reranker={retrievalReranker}
                      indexVersion={retrievalIndexVersion}
                      abstained={retrievalAbstained}
                      onPreviewDocument={setPreviewCitation}
                    />
                  ) : isLoadingSession ? (
                    <div className="flex flex-1 items-center justify-center gap-2 text-muted-foreground">
                      <Loader2
                        className="size-4 animate-spin text-primary"
                        aria-hidden="true"
                      />
                      <span className="text-xs">
                        Loading session transcript…
                      </span>
                    </div>
                  ) : messages.length === 0 ? (
                    <div className="custom-scrollbar flex flex-1 flex-col overflow-y-auto px-4 py-6 sm:px-6 sm:py-8">
                      <div className="mx-auto my-auto flex w-full max-w-2xl flex-col items-center space-y-5 text-center">
                        <div className="max-w-lg space-y-2">
                          <div className="mx-auto flex size-10 items-center justify-center rounded-lg border border-border bg-card text-primary">
                            <Sparkles className="size-4" aria-hidden="true" />
                          </div>
                          <h1 className="font-heading text-base font-semibold tracking-tight text-foreground sm:text-lg">
                            {selectedKb?.prompt_config?.assistant_name ||
                              "VectraForge RAG Playground"}
                          </h1>
                          <p className="text-xs leading-relaxed text-muted-foreground sm:text-[13px]">
                            {getPlaygroundGreeting({
                              firstName,
                              kbName: selectedKb?.name,
                              assistantName:
                                selectedKb?.prompt_config?.assistant_name,
                            })}
                          </p>

                          {selectedKb ? (
                            <div className="flex flex-wrap items-center justify-center gap-1.5 pt-1">
                              <Badge
                                variant="outline"
                                className="font-mono text-[10px]"
                              >
                                {selectedKb.embedding_model_id} ·{" "}
                                {selectedKb.embedding_dim}d
                              </Badge>
                              <Badge variant="outline" className="text-[10px]">
                                Reranker:{" "}
                                {selectedKb.retrieval_config?.reranker || "none"}
                              </Badge>
                              {selectedKb.guardrail_config
                                ?.strict_context_only ? (
                                <Badge variant="success" className="text-[10px]">
                                  <ShieldCheck
                                    className="size-3"
                                    aria-hidden="true"
                                  />
                                  Strict Context
                                </Badge>
                              ) : null}
                              {selectedKb.retrieval_config
                                ?.nli_grounding_enabled ? (
                                <Badge variant="outline" className="text-[10px]">
                                  NLI Grounding On
                                </Badge>
                              ) : null}
                            </div>
                          ) : null}
                        </div>

                        <div className="grid w-full grid-cols-1 gap-2 sm:grid-cols-2">
                          {starterPrompts.slice(0, 6).map((promptText, idx) => (
                            <button
                              key={idx}
                              type="button"
                              onClick={() => void sendQuery(promptText)}
                              className="cursor-pointer rounded-lg border border-border bg-card px-3.5 py-2.5 text-left text-xs leading-relaxed text-foreground transition-colors hover:border-ring/50 hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
                            >
                              {promptText}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div
                      ref={scrollContainerRef}
                      onScroll={handleTranscriptScroll}
                      className="custom-scrollbar flex-1 overflow-y-auto px-4 py-4 sm:px-6"
                    >
                      <div className="mx-auto max-w-3xl space-y-4">
                        {sessionTitle ? (
                          <div className="flex items-center justify-between border-b border-border pb-2 text-[11px] text-muted-foreground">
                            <span className="truncate font-medium">
                              {sessionTitle}
                            </span>
                            {selectedKb ? (
                              <span className="shrink-0 font-mono text-[10px]">
                                v{selectedKb.active_index_version}
                              </span>
                            ) : null}
                          </div>
                        ) : null}

                        {messages.map((msg, idx) => {
                          let precedingQuestion = "";
                          if (msg.role === "assistant") {
                            for (let j = idx - 1; j >= 0; j -= 1) {
                              if (messages[j].role === "user") {
                                precedingQuestion = messages[j].content;
                                break;
                              }
                            }
                          }
                          return (
                            <ChatMessageItem
                              key={msg.id}
                              msg={msg}
                              isSelected={activeTurn?.id === msg.id}
                              statusMessage={
                                msg.isStreaming ? statusMessage : null
                              }
                              onSelectTurn={setSelectedTurnId}
                              onOpenSources={handleOpenSources}
                              onSaveToEval={
                                selectedKbId &&
                                msg.role === "assistant" &&
                                !msg.error
                                  ? (targetMsg) =>
                                      setEvalTargetTurn({
                                        question: precedingQuestion,
                                        msg: targetMsg,
                                      })
                                  : undefined
                              }
                            />
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <form
                    onSubmit={handleSubmit}
                    className="shrink-0 border-t border-border bg-background px-4 py-3 sm:px-6"
                  >
                    <div className="mx-auto max-w-3xl space-y-1.5">
                      {isTyping && statusMessage ? (
                        <div className="flex items-center gap-1.5 px-1 text-[11px] text-primary">
                          <Loader2
                            className="size-3 animate-spin"
                            aria-hidden="true"
                          />
                          <span>{statusMessage}</span>
                        </div>
                      ) : null}
                      <div className="flex items-end gap-2">
                        <Textarea
                          id="playground-message-input"
                          name="playground_message"
                          rows={1}
                          value={inputText}
                          aria-label="Playground message input"
                          onChange={(e) => setInputText(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && !e.shiftKey) {
                              e.preventDefault();
                              void handleSubmit();
                            }
                          }}
                          placeholder={getPlaygroundInputPlaceholder(
                            mode,
                            selectedKb?.name
                          )}
                          className="max-h-36 min-h-[38px] flex-1 resize-none text-xs sm:text-[13px]"
                        />
                        {isTyping ? (
                          <Button
                            type="button"
                            variant="destructive"
                            size="lg"
                            onClick={() => void stopGeneration()}
                            className="shrink-0"
                          >
                            <Square aria-hidden="true" />
                            Stop
                          </Button>
                        ) : (
                          <Button
                            type="submit"
                            size="lg"
                            disabled={!inputText.trim() || !selectedKbId}
                            className="shrink-0"
                          >
                            <Send aria-hidden="true" />
                            {mode === "retrieve" ? "Search" : "Send"}
                          </Button>
                        )}
                      </div>
                    </div>
                  </form>
                </div>

                {mode === "chat" && drawerOpen ? (
                  <aside className="fixed inset-0 z-40 flex min-h-0 justify-end bg-background/75 supports-backdrop-filter:backdrop-blur-[2px] lg:static lg:inset-auto lg:z-auto lg:block lg:w-80 lg:shrink-0 lg:bg-transparent lg:backdrop-blur-none xl:w-96">
                    <div className="h-full w-[88vw] max-w-sm shadow-xl lg:w-full lg:max-w-none lg:shadow-none">
                      <SourcesGroundingDrawer
                        citations={activeTurn?.citations ?? []}
                        analytics={activeTurn?.rag_analytics ?? null}
                        onPreviewDocument={setPreviewCitation}
                        onClose={() => setDrawerOpen(false)}
                      />
                    </div>
                  </aside>
                ) : null}
              </div>

              <Dialog
                open={Boolean(previewCitation)}
                onOpenChange={(open) => !open && setPreviewCitation(null)}
              >
                <DialogContent className="flex h-[82vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-4xl">
                  <DialogHeader className="border-b border-border px-5 py-4">
                    <DialogTitle className="truncate pr-8">
                      {previewCitation?.filename || "Source Document Preview"}
                    </DialogTitle>
                    <DialogDescription>
                      Authorized private preview via short-lived HMAC token
                      scoped to your active workspace.
                    </DialogDescription>
                  </DialogHeader>
                  <div className="min-h-0 flex-1 p-4">
                    {previewCitation && selectedKbId && activeWorkspaceId ? (
                      <DocumentPreview
                        document={{
                          id: previewCitation.document_id,
                          filename: previewCitation.filename,
                          kb_id: selectedKbId,
                          workspace_id: activeWorkspaceId,
                          mime_type: null,
                        }}
                        kbId={selectedKbId}
                        workspaceId={activeWorkspaceId}
                        className="h-full"
                      />
                    ) : null}
                  </div>
                </DialogContent>
              </Dialog>

              {selectedKbId && evalTargetTurn ? (
                <SaveToEvalDialog
                  open={Boolean(evalTargetTurn)}
                  onOpenChange={(open) => !open && setEvalTargetTurn(null)}
                  kbId={selectedKbId}
                  kbName={selectedKb?.name}
                  question={evalTargetTurn.question}
                  answer={evalTargetTurn.msg.content}
                  abstained={Boolean(
                    evalTargetTurn.msg.rag_analytics?.abstained
                  )}
                  citations={evalTargetTurn.msg.citations}
                />
              ) : null}
            </>
          )}
        </TabsContent>

        <TabsContent
          value="history"
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          <QueryHistoryPanel
            activeSessionId={sessionId}
            onSelectSession={handleSelectHistorySession}
            onNewChat={() => handleStartNewChat()}
            onSessionDeleted={handleSessionDeleted}
          />
        </TabsContent>
      </Tabs>
    </PageShell>
  );
}

export default function PlaygroundPage() {
  return (
    <Suspense
      fallback={
        <PageShell width="full" scroll="locked">
          <div className="flex flex-1 items-center justify-center bg-background">
            <Loader2
              className="size-5 animate-spin text-primary"
              aria-hidden="true"
            />
          </div>
        </PageShell>
      }
    >
      <PlaygroundContent />
    </Suspense>
  );
}
