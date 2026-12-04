"use client";

import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  AlertTriangle,
  BookOpen,
  Bot,
  Check,
  Copy,
  Cpu,
  Database,
  FileSearch,
  Filter,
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
  User,
  X,
} from "lucide-react";
import { useAuth } from "@/context/auth-context";
import { useChat, type PlaygroundMessage } from "@/context/chat-context";
import { useWorkspace } from "@/context/workspace-context";
import { DocumentPreview } from "@/components/document-preview";
import { RetrievalResultsView } from "@/components/playground/retrieval-results-view";
import { SourcesGroundingDrawer } from "@/components/playground/sources-grounding-drawer";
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
  const searchParams = useSearchParams();
  const { user } = useAuth();
  const { activeWorkspaceId, knowledgeBases, isLoading: loadingWorkspace } = useWorkspace();
  const {
    mode,
    setMode,
    selectedKbId,
    setSelectedKbId,
    selectedKb,
    selectedLlmId,
    setSelectedLlmId,
    llmConnections,
    metadataFilters,
    setMetadataFilters,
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
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [previewCitation, setPreviewCitation] = useState<CitationItem | null>(null);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const loadedParamRef = useRef<string>("");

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

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, isTyping]);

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

  if (loadingWorkspace && knowledgeBases.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center bg-card rounded-2xl border border-border text-muted-foreground gap-2">
        <Loader2 className="w-5 h-5 animate-spin text-primary" />
        <span className="text-xs font-medium">Loading RAG Playground...</span>
      </div>
    );
  }

  if (knowledgeBases.length === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center bg-card rounded-2xl border border-border p-8 text-center space-y-3">
        <div className="w-12 h-12 rounded-2xl bg-primary/10 text-primary flex items-center justify-center">
          <Database className="w-6 h-6" />
        </div>
        <div className="space-y-1 max-w-md">
          <h1 className="text-base font-semibold text-foreground">Create a Knowledge Base First</h1>
          <p className="text-xs text-muted-foreground">
            Upload your team documents into a Knowledge Base to test hybrid retrieval, reranking,
            guardrails, and cited RAG responses here.
          </p>
        </div>
        <Link href="/knowledge-bases?create=1">
          <Button size="sm" className="rounded-xl h-9 px-4 cursor-pointer">
            <Plus className="w-4 h-4 mr-1.5" />
            New Knowledge Base
          </Button>
        </Link>
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-card rounded-2xl border border-border overflow-hidden shadow-xs">
      {/* Top Playground Control Bar */}
      <div className="px-3.5 py-2.5 border-b border-border bg-muted/20 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          {/* Knowledge Base Selector */}
          <div className="flex items-center gap-1.5 bg-background border border-border rounded-xl px-2.5 h-8.5">
            <Database className="w-3.5 h-3.5 text-primary shrink-0" />
            <select
              aria-label="Select Knowledge Base"
              value={selectedKbId}
              onChange={(e) => {
                setSelectedKbId(e.target.value);
                if (messages.length > 0) {
                  startNewChat(e.target.value);
                }
              }}
              className="bg-transparent text-xs font-medium text-foreground focus:outline-none max-w-[200px] sm:max-w-[240px]"
            >
              {knowledgeBases.map((kb) => (
                <option key={kb.id} value={kb.id}>
                  {kb.name} ({kb.embedding_dim}d · {kb.ready_document_count ?? 0} docs)
                </option>
              ))}
            </select>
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
              <MessageSquare className="w-3.5 h-3.5" />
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
              <FileSearch className="w-3.5 h-3.5" />
              Retrieval-Only
            </button>
          </div>

          {/* LLM Connection Selector */}
          {mode === "chat" && (
            <div className="flex items-center gap-1.5 bg-background border border-border rounded-xl px-2.5 h-8.5">
              <Cpu className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
              <select
                aria-label="Select LLM Connection"
                value={selectedLlmId}
                onChange={(e) => setSelectedLlmId(e.target.value)}
                className="bg-transparent text-xs text-foreground focus:outline-none max-w-[180px] sm:max-w-[220px]"
              >
                <option value="">KB / Workspace Default LLM</option>
                {llmConnections.map((conn) => (
                  <option key={conn.id} value={conn.id}>
                    {conn.name} ({conn.model_id})
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        {/* Right Controls: Metadata Filter, New Chat, Sources Drawer Toggle */}
        <div className="flex items-center gap-1.5 shrink-0">
          <Button
            type="button"
            variant={activeFilterCount > 0 ? "secondary" : "outline"}
            size="sm"
            onClick={() => setFilterOpen((prev) => !prev)}
            className="h-8.5 px-2.5 text-xs rounded-xl cursor-pointer"
          >
            <Filter className="w-3.5 h-3.5 mr-1" />
            Filters
            {activeFilterCount > 0 && (
              <Badge variant="default" className="ml-1.5 text-[10px] px-1.5 py-0 h-4">
                {activeFilterCount}
              </Badge>
            )}
          </Button>

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => startNewChat()}
            className="h-8.5 px-2.5 text-xs rounded-xl cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 mr-1" />
            New Chat
          </Button>

          {mode === "chat" && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setDrawerOpen((prev) => !prev)}
              className="h-8.5 px-2.5 text-xs rounded-xl cursor-pointer"
              title="Toggle Sources & Grounding Drawer"
            >
              {drawerOpen ? (
                <PanelRightClose className="w-3.5 h-3.5 mr-1" />
              ) : (
                <PanelRightOpen className="w-3.5 h-3.5 mr-1" />
              )}
              Sources
            </Button>
          )}
        </div>
      </div>

      {/* Collapsible Metadata Filter Bar */}
      {filterOpen && (
        <div className="px-4 py-2.5 border-b border-border bg-muted/15 space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-[11px] font-medium text-foreground">
              JSONB Metadata Filter (exact key/value match merged with KB default filter)
            </p>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setMetadataFilters((prev) => [...prev, { key: "", value: "" }])}
              className="h-6 px-2 text-[11px] cursor-pointer"
            >
              <Plus className="w-3 h-3 mr-1" />
              Add Filter
            </Button>
          </div>
          {metadataFilters.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">
              No request filters set. Click &ldquo;Add Filter&rdquo; to scope retrieval (e.g.
              department = HR).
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
                  <Input
                    value={pair.value}
                    onChange={(e) =>
                      setMetadataFilters((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, value: e.target.value } : item
                        )
                      )
                    }
                    placeholder="value (e.g. HR)"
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
                        <ShieldCheck className="w-3 h-3 mr-1 text-emerald-500" />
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
                    className="text-left rounded-xl border border-border/80 bg-muted/20 hover:bg-accent/50 hover:border-primary/40 p-3 text-xs text-foreground transition-all cursor-pointer"
                  >
                    {promptText}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="flex-1 overflow-y-auto custom-scrollbar p-4 space-y-4">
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

              {messages.map((msg) => {
                const isUser = msg.role === "user";
                const isSelected = activeTurn?.id === msg.id;
                const citationsCount = msg.citations?.length ?? 0;

                return (
                  <div
                    key={msg.id}
                    className={`flex gap-3 ${isUser ? "justify-end" : "justify-start"}`}
                  >
                    {!isUser && (
                      <div className="w-7 h-7 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0 mt-0.5">
                        <Bot className="w-4 h-4" />
                      </div>
                    )}

                    <div
                      onClick={() => {
                        if (!isUser) setSelectedTurnId(msg.id);
                      }}
                      className={`max-w-[85%] rounded-2xl px-4 py-3 space-y-2 transition-colors ${
                        isUser
                          ? "bg-primary text-primary-foreground"
                          : `bg-muted/30 border ${
                              isSelected ? "border-primary/50" : "border-border/70"
                            } cursor-pointer`
                      }`}
                    >
                      {isUser ? (
                        <p className="text-xs sm:text-sm whitespace-pre-wrap leading-relaxed">
                          {msg.content}
                        </p>
                      ) : (
                        <>
                          {msg.isStreaming && !msg.content && (
                            <div className="flex items-center gap-2 text-xs text-muted-foreground">
                              <Loader2 className="w-3.5 h-3.5 animate-spin text-primary" />
                              <span>{statusMessage || "Running RAG pipeline..."}</span>
                            </div>
                          )}

                          {msg.content && (
                            <div className="prose prose-sm dark:prose-invert max-w-none text-xs sm:text-[13.5px] leading-relaxed">
                              <ReactMarkdown remarkPlugins={[remarkGfm]}>
                                {msg.content}
                              </ReactMarkdown>
                            </div>
                          )}

                          {msg.error && (
                            <p className="text-xs text-destructive flex items-center gap-1.5">
                              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                              {msg.error}
                            </p>
                          )}

                          {/* Assistant Turn Footer Telemetry */}
                          {!msg.isStreaming && (
                            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border/50 text-[10px] text-muted-foreground">
                              <div className="flex flex-wrap items-center gap-1.5">
                                {citationsCount > 0 && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setSelectedTurnId(msg.id);
                                      setDrawerOpen(true);
                                    }}
                                    className="inline-flex items-center gap-1 rounded-md bg-primary/10 text-primary px-2 py-0.5 font-medium hover:bg-primary/20 cursor-pointer"
                                  >
                                    <BookOpen className="w-3 h-3" />
                                    {citationsCount} {citationsCount === 1 ? "Source" : "Sources"}
                                  </button>
                                )}

                                {msg.rag_analytics?.grounding_score !== null &&
                                  msg.rag_analytics?.grounding_score !== undefined && (
                                    <Badge
                                      variant="outline"
                                      className={
                                        msg.rag_analytics.grounding_status === "grounded"
                                          ? "text-[10px] bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
                                          : "text-[10px] bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30"
                                      }
                                    >
                                      Grounding {msg.rag_analytics.grounding_score.toFixed(0)}%
                                    </Badge>
                                  )}

                                {msg.rag_analytics?.abstained && (
                                  <Badge
                                    variant="outline"
                                    className="text-[10px] bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30"
                                  >
                                    Abstained
                                  </Badge>
                                )}

                                {msg.rag_analytics?.failover_used && (
                                  <Badge variant="outline" className="text-[10px]">
                                    Fallback LLM
                                  </Badge>
                                )}

                                {msg.rag_analytics?.pii_redacted && (
                                  <Badge variant="outline" className="text-[10px]">
                                    PII Redacted
                                  </Badge>
                                )}

                                {msg.rag_analytics && (
                                  <span className="font-mono">
                                    {msg.rag_analytics.latency_ms}ms ·{" "}
                                    {msg.rag_analytics.input_tokens +
                                      msg.rag_analytics.output_tokens}{" "}
                                    tok
                                  </span>
                                )}
                              </div>

                              <button
                                type="button"
                                onClick={async (e) => {
                                  e.stopPropagation();
                                  try {
                                    await navigator.clipboard.writeText(msg.content);
                                    setCopiedMsgId(msg.id);
                                    setTimeout(() => setCopiedMsgId(null), 1500);
                                  } catch {}
                                }}
                                className="inline-flex items-center gap-1 hover:text-foreground cursor-pointer"
                              >
                                {copiedMsgId === msg.id ? (
                                  <>
                                    <Check className="w-3 h-3 text-emerald-500" />
                                    Copied
                                  </>
                                ) : (
                                  <>
                                    <Copy className="w-3 h-3" />
                                    Copy
                                  </>
                                )}
                              </button>
                            </div>
                          )}
                        </>
                      )}
                    </div>

                    {isUser && (
                      <div className="w-7 h-7 rounded-xl bg-muted text-foreground flex items-center justify-center shrink-0 mt-0.5">
                        <User className="w-4 h-4" />
                      </div>
                    )}
                  </div>
                );
              })}

              <div ref={messagesEndRef} />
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
              <textarea
                rows={1}
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void handleSubmit();
                  }
                }}
                placeholder={getPlaygroundInputPlaceholder(mode, selectedKb?.name)}
                className="flex-1 resize-none rounded-xl border border-border bg-background px-3.5 py-2.5 text-xs sm:text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/25 max-h-36"
              />
              {isTyping ? (
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  onClick={() => void stopGeneration()}
                  className="h-10 px-3.5 rounded-xl cursor-pointer shrink-0"
                >
                  <Square className="w-3.5 h-3.5 mr-1.5" />
                  Stop
                </Button>
              ) : (
                <Button
                  type="submit"
                  size="sm"
                  disabled={!inputText.trim() || !selectedKbId}
                  className="h-10 px-4 rounded-xl cursor-pointer shrink-0"
                >
                  <Send className="w-3.5 h-3.5 mr-1.5" />
                  {mode === "retrieve" ? "Search" : "Send"}
                </Button>
              )}
            </div>
          </form>
        </div>

        {/* Right Collapsible Sources & Grounding Drawer (Desktop side panel + Mobile overlay) */}
        {mode === "chat" && drawerOpen && (
          <>
            <aside className="hidden lg:block w-80 xl:w-96 shrink-0 min-h-0">
              <SourcesGroundingDrawer
                citations={activeTurn?.citations ?? []}
                analytics={activeTurn?.rag_analytics ?? null}
                onPreviewDocument={setPreviewCitation}
                onClose={() => setDrawerOpen(false)}
              />
            </aside>
            <div className="lg:hidden fixed inset-0 z-40 flex justify-end bg-black/40 backdrop-blur-[1px]">
              <div className="w-[88vw] max-w-sm h-full shadow-xl">
                <SourcesGroundingDrawer
                  citations={activeTurn?.citations ?? []}
                  analytics={activeTurn?.rag_analytics ?? null}
                  onPreviewDocument={setPreviewCitation}
                  onClose={() => setDrawerOpen(false)}
                />
              </div>
            </div>
          </>
        )}
      </div>

      {/* Authenticated Source Document Preview Modal */}
      <Dialog
        open={Boolean(previewCitation)}
        onOpenChange={(open) => !open && setPreviewCitation(null)}
      >
        <DialogContent className="sm:max-w-4xl h-[82vh] flex flex-col rounded-2xl">
          <DialogHeader>
            <DialogTitle className="truncate pr-8">
              {previewCitation?.filename || "Source Document Preview"}
            </DialogTitle>
            <DialogDescription className="text-xs">
              Authorized private preview via short-lived HMAC token scoped to your active workspace.
            </DialogDescription>
          </DialogHeader>
          <div className="flex-1 min-h-0">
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
    </div>
  );
}

export default function PlaygroundPage() {
  return (
    <Suspense
      fallback={
        <div className="flex-1 flex items-center justify-center bg-card rounded-2xl border border-border">
          <Loader2 className="w-6 h-6 animate-spin text-primary" />
        </div>
      }
    >
      <PlaygroundContent />
    </Suspense>
  );
}
