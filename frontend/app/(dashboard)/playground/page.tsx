"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { SelectField } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { FILTER_OPERATOR_OPTIONS } from "@/lib/retrieval-config";
import type { MetadataFilterOperator } from "@/types/rag-contracts";
import { ChatMessageItem } from "@/components/playground/chat-message-item";
import { QueryHistoryPanel } from "@/components/playground/query-history-panel";
import { RetrievalResultsView } from "@/components/playground/retrieval-results-view";
import { SourcesGroundingDrawer } from "@/components/playground/sources-grounding-drawer";

const DocumentPreview = dynamic(
  () => import("@/components/document-preview").then((mod) => mod.DocumentPreview),
  {
    ssr: false,
    loading: () => (
      <div className="h-full flex items-center justify-center text-xs text-muted-foreground gap-2">
        <Loader2 className="w-4 h-4 animate-spin text-primary" />
        Loading document preview…
      </div>
    ),
  }
);

const SaveToEvalDialog = dynamic(
  () =>
    import("@/components/knowledge-bases/eval-studio/save-to-eval-dialog").then(
      (mod) => mod.SaveToEvalDialog
    ),
  { ssr: false }
);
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
import {
  getPlaygroundGreeting,
  getPlaygroundInputPlaceholder,
  getStarterPromptsForKb,
} from "@/lib/user-persona";
import type { CitationItem } from "@/types/rag-contracts";

function PlaygroundContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user } = useAuth();
  const { activeWorkspaceId, knowledgeBases, isLoading: loadingWorkspace } = useWorkspace();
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
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [filterOpen, setFilterOpen] = useState(false);
  const [multiKbOpen, setMultiKbOpen] = useState(false);
  const [previewCitation, setPreviewCitation] = useState<CitationItem | null>(null);
  const [evalTargetTurn, setEvalTargetTurn] = useState<{
    question: string;
    msg: PlaygroundMessage;
  } | null>(null);

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const isNearBottomRef = useRef<boolean>(true);
  const loadedParamRef = useRef<string>("");
  const prevWorkspaceRef = useRef<string | null>(activeWorkspaceId);

  const activeTab = searchParams.get("tab")?.trim() === "history" ? "history" : "playground";

  // Clear workspace-scoped URL params (?session=, ?kb=) when switching workspaces
  useEffect(() => {
    if (prevWorkspaceRef.current && prevWorkspaceRef.current !== activeWorkspaceId) {
      loadedParamRef.current = "";
      if (searchParams.get("session") || searchParams.get("kb")) {
        router.replace(activeTab === "history" ? "/playground?tab=history" : "/playground", {
          scroll: false,
        });
      }
    }
    prevWorkspaceRef.current = activeWorkspaceId;
  }, [activeWorkspaceId, activeTab, router, searchParams]);

  // Synchronize URL query parameters (?session=, ?kb=, ?prompt=, ?mode=)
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
  }, [activeWorkspaceId, knowledgeBases, loadSession, searchParams, setMode, setSelectedKbId]);

  const handleTabChange = useCallback(
    (nextTab: string) => {
      if (nextTab === "history") {
        router.replace("/playground?tab=history", { scroll: false });
        return;
      }
      router.replace(
        sessionId ? `/playground?session=${encodeURIComponent(sessionId)}` : "/playground",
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
      router.replace(`/playground?session=${encodeURIComponent(targetSessionId)}`, {
        scroll: false,
      });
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
    [setSelectedTurnId]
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

  const starterPrompts = useMemo(() => getStarterPromptsForKb(selectedKb), [selectedKb]);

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

  if (loadingWorkspace && knowledgeBases.length === 0 && activeTab !== "history") {
    return (
      <PageShell width="full" scroll="locked">
        <div className="flex-1 flex items-center justify-center bg-card rounded-2xl border border-border text-muted-foreground gap-2">
          <Loader2 className="w-5 h-5 animate-spin text-primary" aria-hidden="true" />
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
        className="flex-1 min-h-0 flex flex-col gap-0 bg-card rounded-2xl border border-border overflow-hidden shadow-xs"
      >
        {/* Top Playground View Tabs */}
        <div className="px-3.5 py-2 border-b border-border bg-muted/30 flex flex-wrap items-center justify-between gap-2.5 shrink-0">
          <TabsList aria-label="Playground sections" className="p-1 rounded-xl">
            <TabsTrigger value="playground" className="px-3 py-1.5 text-xs rounded-lg">
              <MessageSquare className="w-3.5 h-3.5" aria-hidden="true" />
              Playground
            </TabsTrigger>
            <TabsTrigger value="history" className="px-3 py-1.5 text-xs rounded-lg">
              <HistoryIcon className="w-3.5 h-3.5" aria-hidden="true" />
              History
            </TabsTrigger>
          </TabsList>

          <div className="flex items-center gap-1.5 shrink-0">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => handleStartNewChat()}
              className="h-8 px-2.5 text-xs rounded-xl cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5 mr-1" aria-hidden="true" />
              New Chat
            </Button>

            {activeTab === "playground" && knowledgeBases.length > 0 && mode === "chat" && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setDrawerOpen((prev) => !prev)}
                className="h-8 px-2.5 text-xs rounded-xl cursor-pointer"
                title="Toggle Sources & Grounding Drawer"
              >
                {drawerOpen ? (
                  <PanelRightClose className="w-3.5 h-3.5 mr-1" aria-hidden="true" />
                ) : (
                  <PanelRightOpen className="w-3.5 h-3.5 mr-1" aria-hidden="true" />
                )}
                Sources
              </Button>
            )}
          </div>
        </div>

        <TabsContent
          value="playground"
          className="flex-1 min-h-0 flex flex-col overflow-hidden"
        >
          {knowledgeBases.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-3">
              <div className="w-12 h-12 rounded-2xl bg-primary/10 text-primary flex items-center justify-center">
                <Database className="w-6 h-6" aria-hidden="true" />
              </div>
              <div className="space-y-1 max-w-md">
                <h1 className="text-base font-semibold text-foreground">
                  Create a Knowledge Base First
                </h1>
                <p className="text-xs text-muted-foreground">
                  Upload your team documents into a Knowledge Base to test hybrid retrieval,
                  reranking, guardrails, and cited RAG responses here.
                </p>
              </div>
              <Link href="/knowledge-bases?create=1">
                <Button size="sm" className="rounded-xl h-9 px-4 cursor-pointer">
                  <Plus className="w-4 h-4 mr-1.5" aria-hidden="true" />
                  New Knowledge Base
                </Button>
              </Link>
            </div>
          ) : (
            <>
              {/* Playground Control Bar */}
              <div className="px-3.5 py-2 border-b border-border bg-muted/15 flex flex-wrap items-center justify-between gap-2.5 shrink-0">
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  {/* Knowledge Base Selector */}
                  <div className="flex items-center gap-1.5 min-w-0 max-w-[260px]">
                    <Database className="w-3.5 h-3.5 text-primary shrink-0" aria-hidden="true" />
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

                  {/* Mode Toggle: Full RAG Chat vs Retrieval-Only */}
                  <div className="inline-flex items-center rounded-xl border border-border bg-background p-0.5 h-8.5">
                    <button
                      type="button"
                      onClick={() => setMode("chat")}
                      className={`inline-flex items-center gap-1.5 px-2.5 h-7 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                        mode === "chat"
                          ? "bg-primary text-primary-foreground shadow-2xs"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      <MessageSquare className="w-3.5 h-3.5" aria-hidden="true" />
                      Full RAG
                    </button>
                    <button
                      type="button"
                      onClick={() => setMode("retrieve")}
                      className={`inline-flex items-center gap-1.5 px-2.5 h-7 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                        mode === "retrieve"
                          ? "bg-primary text-primary-foreground shadow-2xs"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      <FileSearch className="w-3.5 h-3.5" aria-hidden="true" />
                      Retrieval-Only
                    </button>
                  </div>

                  {/* LLM Connection Selector */}
                  {mode === "chat" && (
                    <div className="flex items-center gap-1.5 min-w-0 max-w-[240px]">
                      <Cpu className="w-3.5 h-3.5 text-muted-foreground shrink-0" aria-hidden="true" />
                      <SelectField
                        ariaLabel="Select LLM Connection"
                        size="sm"
                        value={selectedLlmId}
                        onValueChange={setSelectedLlmId}
                        options={[
                          { value: "", label: "KB / Workspace Default LLM" },
                          ...llmConnections.map((conn) => ({
                            value: conn.id,
                            label: `${conn.name} (${conn.model_id})`,
                          })),
                        ]}
                      />
                    </div>
                  )}
                </div>

                {/* Metadata Filter, Multi-KB & Cache Controls */}
                <div className="flex items-center gap-1.5 shrink-0">
                  {knowledgeBases.length > 1 && (
                    <Button
                      type="button"
                      variant={activeKbIds.length > 1 || multiKbOpen ? "secondary" : "outline"}
                      size="sm"
                      onClick={() => setMultiKbOpen((prev) => !prev)}
                      className="h-8.5 px-2.5 text-xs rounded-xl cursor-pointer"
                    >
                      <Database className="w-3.5 h-3.5 mr-1" aria-hidden="true" />
                      Multi-KB
                      {activeKbIds.length > 1 && (
                        <Badge variant="default" className="ml-1.5 text-[10px] px-1.5 py-0 h-4">
                          {activeKbIds.length}
                        </Badge>
                      )}
                    </Button>
                  )}

                  <Button
                    type="button"
                    variant={activeFilterCount > 0 ? "secondary" : "outline"}
                    size="sm"
                    onClick={() => setFilterOpen((prev) => !prev)}
                    className="h-8.5 px-2.5 text-xs rounded-xl cursor-pointer"
                  >
                    <Filter className="w-3.5 h-3.5 mr-1" aria-hidden="true" />
                    Filters
                    {activeFilterCount > 0 && (
                      <Badge variant="default" className="ml-1.5 text-[10px] px-1.5 py-0 h-4">
                        {activeFilterCount}
                      </Badge>
                    )}
                  </Button>
                </div>
              </div>

      {/* Collapsible Multi-KB Federated Picker */}
      {multiKbOpen && knowledgeBases.length > 1 && (
        <div className="px-4 py-2.5 border-b border-border bg-muted/15 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] font-medium text-foreground">
              Federated Multi-KB Search (primary KB plus up to 7 additional KBs)
            </p>
            {extraKbIds.length > 0 && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setExtraKbIds([])}
                className="h-6 px-2 text-[11px] cursor-pointer"
              >
                Reset to single KB
              </Button>
            )}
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
                  onClick={() => {
                    if (isPrimary) return;
                    setExtraKbIds((prev) => {
                      if (prev.includes(kb.id)) return prev.filter((id) => id !== kb.id);
                      if (activeKbIds.length >= 8) return prev;
                      return [...prev, kb.id];
                    });
                  }}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] border transition-colors ${
                    isSelected
                      ? "bg-primary/10 text-primary border-primary/40 font-medium"
                      : "bg-background text-muted-foreground border-border hover:text-foreground"
                  } ${isPrimary ? "opacity-85 cursor-default" : "cursor-pointer"}`}
                >
                  <span>{kb.name}</span>
                  <span className="font-mono text-[10px] opacity-75">({kb.embedding_dim}d)</span>
                  {isPrimary && <span className="text-[9px] uppercase">Primary</span>}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Collapsible Metadata Filter, ACL & Cache Bar */}
      {filterOpen && (
        <div className="px-4 py-2.5 border-b border-border bg-muted/15 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] font-medium text-foreground">
              Metadata Filter DSL, ACL Groups &amp; Cache Override
            </p>
            <div className="flex items-center gap-3">
              <label className="inline-flex items-center gap-2 text-[11px] text-foreground cursor-pointer">
                <Switch
                  checked={bypassCache}
                  onCheckedChange={setBypassCache}
                  size="sm"
                />
                <span>Bypass Semantic Cache</span>
              </label>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() =>
                  setMetadataFilters((prev) => [...prev, { key: "", op: "$eq", value: "" }])
                }
                className="h-6 px-2 text-[11px] cursor-pointer"
              >
                <Plus className="w-3 h-3 mr-1" />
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
              className="h-7.5 max-w-sm text-xs rounded-lg"
            />
          </div>

          {metadataFilters.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">
              No request filters set. Click &ldquo;Add Filter&rdquo; to narrow results with DSL operators.
            </p>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              {metadataFilters.map((pair, idx) => (
                <div key={idx} className="flex items-center gap-1">
                  <Input
                    value={pair.key}
                    onChange={(e) =>
                      setMetadataFilters((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, key: e.target.value } : item))
                      )
                    }
                    placeholder="key (e.g. department)"
                    className="h-7.5 w-32 text-xs rounded-lg"
                  />
                  <div className="w-32">
                    <SelectField
                      size="sm"
                      ariaLabel={`Filter operator ${idx + 1}`}
                      value={pair.op || "$eq"}
                      onValueChange={(val) =>
                        setMetadataFilters((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, op: val as MetadataFilterOperator } : item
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
                          i === idx ? { ...item, value: e.target.value } : item
                        )
                      )
                    }
                    placeholder="value"
                    className="h-7.5 w-32 text-xs rounded-lg"
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      setMetadataFilters((prev) => prev.filter((_, i) => i !== idx))
                    }
                    className="h-7.5 w-7.5 p-0 text-muted-foreground hover:text-destructive cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Error Alert Banner */}
      {error && (
        <div className="mx-4 mt-3 rounded-xl border border-destructive/40 bg-destructive/10 px-3.5 py-2 text-xs text-destructive flex items-center justify-between gap-2">
          <span className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span className="truncate">{error}</span>
          </span>
          <button
            type="button"
            onClick={clearError}
            className="p-0.5 rounded hover:bg-destructive/10 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Main Split Workspace */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Left / Primary Column */}
        <div className="flex-1 min-w-0 flex flex-col">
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
            <div className="flex-1 flex items-center justify-center gap-2 text-muted-foreground">
              <Loader2 className="w-5 h-5 animate-spin text-primary" />
              <span className="text-xs">Loading session transcript...</span>
            </div>
          ) : messages.length === 0 ? (
            <div className="flex-1 overflow-y-auto custom-scrollbar flex flex-col items-center justify-center p-6 text-center space-y-5">
              <div className="space-y-2 max-w-xl">
                <div className="w-11 h-11 rounded-2xl bg-primary/10 text-primary flex items-center justify-center mx-auto">
                  <Sparkles className="w-5 h-5" />
                </div>
                <h1 className="text-base sm:text-lg font-bold text-foreground">
                  {selectedKb?.prompt_config?.assistant_name || "VectraForge RAG Playground"}
                </h1>
                <p className="text-xs sm:text-sm text-muted-foreground leading-relaxed">
                  {getPlaygroundGreeting({
                    firstName,
                    kbName: selectedKb?.name,
                    assistantName: selectedKb?.prompt_config?.assistant_name,
                  })}
                </p>

                {selectedKb && (
                  <div className="flex flex-wrap items-center justify-center gap-1.5 pt-1">
                    <Badge variant="outline" className="text-[10px] font-mono">
                      {selectedKb.embedding_model_id} · {selectedKb.embedding_dim}d
                    </Badge>
                    <Badge variant="outline" className="text-[10px]">
                      Reranker: {selectedKb.retrieval_config?.reranker || "none"}
                    </Badge>
                    {selectedKb.guardrail_config?.strict_context_only && (
                      <Badge variant="outline" className="text-[10px]">
                        <ShieldCheck className="w-3 h-3 mr-1 text-green" aria-hidden="true" />
                        Strict Context
                      </Badge>
                    )}
                    {selectedKb.retrieval_config?.nli_grounding_enabled && (
                      <Badge variant="outline" className="text-[10px]">
                        NLI Grounding On
                      </Badge>
                    )}
                  </div>
                )}
              </div>

              <div className="w-full max-w-2xl grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {starterPrompts.slice(0, 6).map((promptText, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => void sendQuery(promptText)}
                    className="text-left rounded-xl border border-border/80 bg-muted/20 hover:bg-accent/50 hover:border-primary/40 p-3 text-xs text-foreground transition-colors cursor-pointer"
                  >
                    {promptText}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div
              ref={scrollContainerRef}
              onScroll={handleTranscriptScroll}
              className="flex-1 overflow-y-auto custom-scrollbar p-4 space-y-4"
            >
              {sessionTitle && (
                <div className="text-[11px] text-muted-foreground pb-1 border-b border-border/50 flex items-center justify-between">
                  <span className="truncate font-medium">{sessionTitle}</span>
                  {selectedKb && (
                    <span className="font-mono text-[10px] shrink-0">
                      v{selectedKb.active_index_version}
                    </span>
                  )}
                </div>
              )}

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
                    statusMessage={msg.isStreaming ? statusMessage : null}
                    onSelectTurn={setSelectedTurnId}
                    onOpenSources={handleOpenSources}
                    onSaveToEval={
                      selectedKbId && msg.role === "assistant" && !msg.error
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
          )}

          {/* Bottom Composer */}
          <form
            onSubmit={handleSubmit}
            className="p-3 border-t border-border bg-muted/15 space-y-1.5"
          >
            {isTyping && statusMessage && (
              <div className="flex items-center gap-1.5 text-[11px] text-primary px-1">
                <Loader2 className="w-3 h-3 animate-spin" />
                <span>{statusMessage}</span>
              </div>
            )}
            <div className="flex items-end gap-2">
              <Textarea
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
                placeholder={getPlaygroundInputPlaceholder(mode, selectedKb?.name)}
                className="flex-1 min-h-[40px] max-h-36 resize-none text-xs sm:text-sm"
              />
              {isTyping ? (
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  onClick={() => void stopGeneration()}
                  className="h-10 px-3.5 rounded-xl cursor-pointer shrink-0"
                >
                  <Square className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
                  Stop
                </Button>
              ) : (
                <Button
                  type="submit"
                  size="sm"
                  disabled={!inputText.trim() || !selectedKbId}
                  className="h-10 px-4 rounded-xl cursor-pointer shrink-0"
                >
                  <Send className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
                  {mode === "retrieve" ? "Search" : "Send"}
                </Button>
              )}
            </div>
          </form>
        </div>

        {/* Single responsive Sources & Grounding Drawer (mobile overlay + desktop side panel) */}
        {mode === "chat" && drawerOpen && (
          <aside className="fixed inset-0 z-40 flex justify-end bg-background/75 backdrop-blur-xs lg:static lg:inset-auto lg:z-auto lg:block lg:w-80 xl:w-96 lg:shrink-0 lg:bg-transparent lg:backdrop-blur-none min-h-0">
            <div className="w-[88vw] max-w-sm lg:w-full lg:max-w-none h-full shadow-xl lg:shadow-none">
              <SourcesGroundingDrawer
                citations={activeTurn?.citations ?? []}
                analytics={activeTurn?.rag_analytics ?? null}
                onPreviewDocument={setPreviewCitation}
                onClose={() => setDrawerOpen(false)}
              />
            </div>
          </aside>
        )}
      </div>

      {/* Authenticated Source Document Preview Modal */}
      <Dialog
        open={Boolean(previewCitation)}
        onOpenChange={(open) => !open && setPreviewCitation(null)}
      >
        <DialogContent className="sm:max-w-4xl h-[82vh] p-0 flex flex-col overflow-hidden bg-card border-border rounded-2xl">
          <DialogHeader className="p-5 pb-3 border-b border-border/60">
            <DialogTitle className="truncate pr-8">
              {previewCitation?.filename || "Source Document Preview"}
            </DialogTitle>
            <DialogDescription className="text-xs">
              Authorized private preview via short-lived HMAC token scoped to your active workspace.
            </DialogDescription>
          </DialogHeader>
          <div className="flex-1 min-h-0 p-4">
            {previewCitation && selectedKbId && activeWorkspaceId && (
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
            )}
          </div>
        </DialogContent>
      </Dialog>

      {selectedKbId && evalTargetTurn && (
        <SaveToEvalDialog
          open={Boolean(evalTargetTurn)}
          onOpenChange={(open) => !open && setEvalTargetTurn(null)}
          kbId={selectedKbId}
          kbName={selectedKb?.name}
          question={evalTargetTurn.question}
          answer={evalTargetTurn.msg.content}
          abstained={Boolean(evalTargetTurn.msg.rag_analytics?.abstained)}
          citations={evalTargetTurn.msg.citations}
        />
      )}
            </>
          )}
        </TabsContent>

        <TabsContent
          value="history"
          className="flex-1 min-h-0 flex flex-col overflow-hidden"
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
          <div className="flex-1 flex items-center justify-center bg-card rounded-2xl border border-border">
            <Loader2 className="w-6 h-6 animate-spin text-primary" aria-hidden="true" />
          </div>
        </PageShell>
      }
    >
      <PlaygroundContent />
    </Suspense>
  );
}
