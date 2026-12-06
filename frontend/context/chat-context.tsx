"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { usePathname } from "next/navigation";
import { useAuth } from "@/context/auth-context";
import { useWorkspace } from "@/context/workspace-context";
import { apiFetch, getActiveAccessToken } from "@/lib/api-client";
import { apiUrl } from "@/lib/config";
import { runResumableStream, type StreamEvent } from "@/lib/resumable-stream";
import { buildMetadataFilterFromRows, type MetadataFilterRowDraft } from "@/lib/retrieval-config";
import { supabase } from "@/lib/supabase";
import type {
  ChatMessageRecord,
  ChatSessionRecord,
  CitationItem,
  KnowledgeBase,
  LLMConnection,
  MetadataFilterOperator,
  RagAnalytics,
  RetrieveResponse,
  RetrievedChunk,
} from "@/types/rag-contracts";

export type PlaygroundMode = "chat" | "retrieve";

export interface MetadataFilterEntry {
  key: string;
  op?: MetadataFilterOperator;
  value: string;
}

export interface PlaygroundMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  citations?: CitationItem[];
  rag_analytics?: RagAnalytics | null;
  created_at?: string;
  isStreaming?: boolean;
  error?: string | null;
}

interface ChatContextValue {
  mode: PlaygroundMode;
  setMode: (mode: PlaygroundMode) => void;
  selectedKbId: string;
  setSelectedKbId: (kbId: string) => void;
  extraKbIds: string[];
  setExtraKbIds: React.Dispatch<React.SetStateAction<string[]>>;
  activeKbIds: string[];
  bypassCache: boolean;
  setBypassCache: (bypass: boolean) => void;
  aclGroupsInput: string;
  setAclGroupsInput: (val: string) => void;
  selectedKb: KnowledgeBase | null;
  selectedLlmId: string;
  setSelectedLlmId: (llmId: string) => void;
  llmConnections: LLMConnection[];
  loadingLlms: boolean;
  metadataFilters: MetadataFilterEntry[];
  setMetadataFilters: React.Dispatch<React.SetStateAction<MetadataFilterEntry[]>>;
  sessionId: string | null;
  sessionTitle: string;
  messages: PlaygroundMessage[];
  selectedTurnId: string | null;
  setSelectedTurnId: (id: string | null) => void;
  retrievalQuery: string;
  retrievalResults: RetrievedChunk[];
  retrievalLatencyMs: number | null;
  retrievalReranker: string | null;
  retrievalIndexVersion: number | null;
  retrievalAbstained: boolean;
  isTyping: boolean;
  isLoadingSession: boolean;
  statusStage: string | null;
  statusMessage: string | null;
  error: string | null;
  clearError: () => void;
  startNewChat: (overrideKbId?: string) => void;
  loadSession: (targetSessionId: string) => Promise<void>;
  sendQuery: (queryText: string) => Promise<void>;
  stopGeneration: () => Promise<void>;
}

const ChatContext = createContext<ChatContextValue | undefined>(undefined);
const ChatStatusContext = createContext<{ isTyping: boolean }>({ isTyping: false });

function parseMetadataFilterMap(entries: MetadataFilterEntry[]): Record<string, unknown> | null {
  const rows: MetadataFilterRowDraft[] = entries.map((item) => ({
    key: item.key,
    op: item.op || "$eq",
    value: item.value,
  }));
  return buildMetadataFilterFromRows(rows);
}

function parseAclGroups(raw: string): string[] | undefined {
  const parts = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts.slice(0, 64) : undefined;
}

function makeTempId(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export function ChatProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const isPlaygroundRoute =
    pathname === "/playground" ||
    pathname.startsWith("/playground/") ||
    pathname === "/chat";
  const { user } = useAuth();
  const { activeWorkspaceId, knowledgeBases } = useWorkspace();

  const [mode, setMode] = useState<PlaygroundMode>("chat");
  const [selectedKbIdState, setSelectedKbIdState] = useState<string>("");
  const [extraKbIds, setExtraKbIds] = useState<string[]>([]);
  const [bypassCache, setBypassCache] = useState<boolean>(false);
  const [aclGroupsInput, setAclGroupsInput] = useState<string>("");
  const [selectedLlmId, setSelectedLlmId] = useState<string>("");
  const [llmConnections, setLlmConnections] = useState<LLMConnection[]>([]);
  const [loadingLlms, setLoadingLlms] = useState(false);
  const [metadataFilters, setMetadataFilters] = useState<MetadataFilterEntry[]>([]);

  const [sessionId, setSessionId] = useState<string | null>(null);
  const [sessionTitle, setSessionTitle] = useState<string>("New Playground Chat");
  const [messages, setMessages] = useState<PlaygroundMessage[]>([]);
  const [selectedTurnId, setSelectedTurnId] = useState<string | null>(null);

  const [retrievalQuery, setRetrievalQuery] = useState<string>("");
  const [retrievalResults, setRetrievalResults] = useState<RetrievedChunk[]>([]);
  const [retrievalLatencyMs, setRetrievalLatencyMs] = useState<number | null>(null);
  const [retrievalReranker, setRetrievalReranker] = useState<string | null>(null);
  const [retrievalIndexVersion, setRetrievalIndexVersion] = useState<number | null>(null);
  const [retrievalAbstained, setRetrievalAbstained] = useState<boolean>(false);

  const [isTyping, setIsTyping] = useState<boolean>(false);
  const [isLoadingSession, setIsLoadingSession] = useState<boolean>(false);
  const [statusStage, setStatusStage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const abortControllerRef = useRef<AbortController | null>(null);
  const activeSessionRef = useRef<string | null>(null);
  const prevWorkspaceRef = useRef<string | null>(null);
  const messagesRef = useRef<PlaygroundMessage[]>(messages);
  const pendingDeltaRef = useRef<{ msgId: string; text: string } | null>(null);
  const rafIdRef = useRef<number | null>(null);

  useEffect(() => {
    activeSessionRef.current = sessionId;
  }, [sessionId]);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  const flushPendingDelta = useCallback(() => {
    if (rafIdRef.current !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    const pending = pendingDeltaRef.current;
    if (!pending || !pending.text) return;
    pendingDeltaRef.current = null;
    const { msgId, text } = pending;
    setMessages((prev) =>
      prev.map((m) => (m.id === msgId ? { ...m, content: `${m.content}${text}` } : m))
    );
  }, []);

  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      pendingDeltaRef.current = null;
    };
  }, []);

  const selectedKbId = useMemo(() => {
    if (knowledgeBases.length === 0) return "";
    if (selectedKbIdState && knowledgeBases.some((kb) => kb.id === selectedKbIdState)) {
      return selectedKbIdState;
    }
    const preferred =
      knowledgeBases.find((kb) => (kb.ready_document_count ?? 0) > 0) || knowledgeBases[0];
    return preferred?.id ?? "";
  }, [knowledgeBases, selectedKbIdState]);

  const activeKbIds = useMemo(() => {
    if (!selectedKbId) return [];
    const merged = [selectedKbId];
    for (const id of extraKbIds) {
      if (id !== selectedKbId && knowledgeBases.some((kb) => kb.id === id) && !merged.includes(id)) {
        merged.push(id);
      }
      if (merged.length >= 8) break;
    }
    return merged;
  }, [extraKbIds, knowledgeBases, selectedKbId]);

  const selectedKb = useMemo(
    () => knowledgeBases.find((kb) => kb.id === selectedKbId) ?? null,
    [knowledgeBases, selectedKbId]
  );

  // Reset playground state cleanly when switching workspaces
  useEffect(() => {
    if (prevWorkspaceRef.current && prevWorkspaceRef.current !== activeWorkspaceId) {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort("Workspace switched");
        abortControllerRef.current = null;
      }
      const resetOnSwitch = async () => {
        setSessionId(null);
        setSessionTitle("New Playground Chat");
        setMessages([]);
        setSelectedTurnId(null);
        setSelectedKbIdState("");
        setSelectedLlmId("");
        setMetadataFilters([]);
        setRetrievalQuery("");
        setRetrievalResults([]);
        setRetrievalLatencyMs(null);
        setRetrievalReranker(null);
        setRetrievalIndexVersion(null);
        setRetrievalAbstained(false);
        setIsTyping(false);
        setStatusStage(null);
        setStatusMessage(null);
        setError(null);
      };
      void resetOnSwitch();
    }
    prevWorkspaceRef.current = activeWorkspaceId;
  }, [activeWorkspaceId]);

  // Load workspace chat LLM connections lazily when Playground is active
  useEffect(() => {
    if (!activeWorkspaceId || !user || !isPlaygroundRoute) {
      return;
    }
    let cancelled = false;
    const loadConnections = async () => {
      setLoadingLlms(true);
      try {
        const res = await apiFetch<{ connections: LLMConnection[] }>(
          "/api/llm-connections?purpose=chat",
          { workspaceId: activeWorkspaceId }
        );
        if (!cancelled) {
          setLlmConnections(Array.isArray(res?.connections) ? res.connections : []);
        }
      } catch {
        if (!cancelled) setLlmConnections([]);
      } finally {
        if (!cancelled) setLoadingLlms(false);
      }
    };
    void loadConnections();
    return () => {
      cancelled = true;
    };
  }, [activeWorkspaceId, isPlaygroundRoute, user]);

  const visibleLlmConnections = useMemo(
    () => (activeWorkspaceId && user ? llmConnections : []),
    [activeWorkspaceId, llmConnections, user]
  );

  const setSelectedKbId = useCallback((nextKbId: string) => {
    setSelectedKbIdState(nextKbId);
    setError(null);
  }, []);

  const clearError = useCallback(() => setError(null), []);

  const getAccessToken = useCallback(async (): Promise<string> => {
    const cached = getActiveAccessToken();
    if (cached) return cached;
    const {
      data: { session },
    } = await supabase.auth.getSession();
    return session?.access_token || "";
  }, []);

  const stopGeneration = useCallback(async () => {
    flushPendingDelta();
    if (abortControllerRef.current) {
      abortControllerRef.current.abort("User cancelled");
      abortControllerRef.current = null;
    }
    setIsTyping(false);
    setStatusStage(null);
    setStatusMessage(null);

    const activeSid = activeSessionRef.current;
    if (activeSid && activeWorkspaceId) {
      apiFetch("/api/chat/cancel", {
        method: "POST",
        workspaceId: activeWorkspaceId,
        json: { session_id: activeSid },
      }).catch(() => {});
    }
  }, [activeWorkspaceId, flushPendingDelta]);

  const startNewChat = useCallback((overrideKbId?: string) => {
    flushPendingDelta();
    if (abortControllerRef.current) {
      abortControllerRef.current.abort("New chat started");
      abortControllerRef.current = null;
    }
    if (overrideKbId) {
      setSelectedKbIdState(overrideKbId);
    }
    setSessionId(null);
    setSessionTitle("New Playground Chat");
    setMessages([]);
    setSelectedTurnId(null);
    setRetrievalQuery("");
    setRetrievalResults([]);
    setRetrievalLatencyMs(null);
    setRetrievalReranker(null);
    setRetrievalIndexVersion(null);
    setRetrievalAbstained(false);
    setIsTyping(false);
    setStatusStage(null);
    setStatusMessage(null);
    setError(null);
  }, [flushPendingDelta]);

  const attachEventHandler = useCallback(
    (assistantMsgId: string) => (event: StreamEvent) => {
      if (event.type === "status") {
        setStatusStage(event.stage || null);
        setStatusMessage(event.message || null);
        return;
      }

      if (event.type === "citations") {
        flushPendingDelta();
        const items = Array.isArray(event.data) ? (event.data as CitationItem[]) : [];
        setMessages((prev) =>
          prev.map((m) => (m.id === assistantMsgId ? { ...m, citations: items } : m))
        );
        setSelectedTurnId(assistantMsgId);
        return;
      }

      if (event.type === "text" && typeof event.text === "string") {
        if (pendingDeltaRef.current && pendingDeltaRef.current.msgId === assistantMsgId) {
          pendingDeltaRef.current.text += event.text;
        } else {
          if (pendingDeltaRef.current) flushPendingDelta();
          pendingDeltaRef.current = { msgId: assistantMsgId, text: event.text };
        }
        if (rafIdRef.current === null) {
          if (typeof requestAnimationFrame === "function") {
            rafIdRef.current = requestAnimationFrame(() => {
              rafIdRef.current = null;
              flushPendingDelta();
            });
          } else {
            flushPendingDelta();
          }
        }
        return;
      }

      if (event.type === "rag_analytics" && event.data) {
        flushPendingDelta();
        const analytics = event.data as RagAnalytics;
        setMessages((prev) =>
          prev.map((m) => (m.id === assistantMsgId ? { ...m, rag_analytics: analytics } : m))
        );
        setSelectedTurnId(assistantMsgId);
        return;
      }

      if (event.type === "end") {
        flushPendingDelta();
        return;
      }

      if (event.type === "error") {
        flushPendingDelta();
        const errMsg = event.message || "RAG stream failed.";
        setError(errMsg);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantMsgId ? { ...m, error: errMsg, isStreaming: false } : m
          )
        );
      }
    },
    [flushPendingDelta]
  );

  const loadSession = useCallback(
    async (targetSessionId: string) => {
      if (!activeWorkspaceId || !targetSessionId) return;
      if (abortControllerRef.current) {
        abortControllerRef.current.abort("Switching session");
        abortControllerRef.current = null;
      }

      setIsLoadingSession(true);
      setError(null);
      setMode("chat");

      try {
        const [sessionData, msgRows] = await Promise.all([
          apiFetch<ChatSessionRecord>(`/api/sessions/${encodeURIComponent(targetSessionId)}`, {
            workspaceId: activeWorkspaceId,
          }),
          apiFetch<ChatMessageRecord[]>(
            `/api/sessions/${encodeURIComponent(targetSessionId)}/messages`,
            { workspaceId: activeWorkspaceId }
          ),
        ]);

        setSessionId(sessionData.id);
        setSessionTitle(sessionData.title || "Playground Chat");
        if (sessionData.kb_id) {
          setSelectedKbIdState(sessionData.kb_id);
        }
        setSelectedLlmId(sessionData.llm_connection_id || "");

        const hydrated: PlaygroundMessage[] = (Array.isArray(msgRows) ? msgRows : []).map((row) => ({
          id: row.id,
          role: row.role,
          content: row.content,
          citations: Array.isArray(row.citations) ? row.citations : [],
          rag_analytics: row.rag_analytics ?? null,
          created_at: row.created_at,
        }));
        setMessages(hydrated);

        const lastAssistant = [...hydrated].reverse().find((m) => m.role === "assistant");
        setSelectedTurnId(lastAssistant?.id ?? null);

        // Check if an in-flight resumable stream is still active for this session
        try {
          const activeRes = await apiFetch<{ job_id: string | null }>(
            `/api/chat/stream/active?session_id=${encodeURIComponent(sessionData.id)}`,
            { workspaceId: activeWorkspaceId }
          );
          if (activeRes?.job_id) {
            const assistantMsgId = makeTempId("asst");
            setMessages((prev) => [
              ...prev,
              { id: assistantMsgId, role: "assistant", content: "", citations: [], isStreaming: true },
            ]);
            setSelectedTurnId(assistantMsgId);
            setIsTyping(true);
            setStatusStage("streaming");
            setStatusMessage("Resuming active stream...");

            const controller = new AbortController();
            abortControllerRef.current = controller;

            await runResumableStream({
              backendUrl: apiUrl("").replace(/\/$/, ""),
              workspaceId: activeWorkspaceId,
              lockName: `vf_stream_${sessionData.id}`,
              resume: { jobId: activeRes.job_id, after: -1 },
              getToken: getAccessToken,
              onEvent: attachEventHandler(assistantMsgId),
              signal: controller.signal,
            });

            flushPendingDelta();
            setMessages((prev) =>
              prev.map((m) => (m.id === assistantMsgId ? { ...m, isStreaming: false } : m))
            );
            setIsTyping(false);
            setStatusStage(null);
            setStatusMessage(null);
          }
        } catch {
          // Active stream lookup is best-effort
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load session.");
      } finally {
        setIsLoadingSession(false);
      }
    },
    [activeWorkspaceId, attachEventHandler, flushPendingDelta, getAccessToken]
  );

  const sendQuery = useCallback(
    async (rawQuery: string) => {
      const queryText = rawQuery.trim();
      if (!queryText) return;
      if (!activeWorkspaceId) {
        setError("Select an active workspace before running a query.");
        return;
      }
      if (!selectedKbId) {
        setError("Select or create a Knowledge Base before running a query.");
        return;
      }

      setError(null);
      const filterObj = parseMetadataFilterMap(metadataFilters);
      const aclGroups = parseAclGroups(aclGroupsInput);
      const isMultiKb = activeKbIds.length > 1;

      if (mode === "retrieve") {
        setIsTyping(true);
        setStatusStage("retrieving");
        setStatusMessage("Running hybrid vector + FTS search...");
        setRetrievalQuery(queryText);
        try {
          const res = await apiFetch<RetrieveResponse>("/api/retrieve", {
            method: "POST",
            workspaceId: activeWorkspaceId,
            json: {
              ...(isMultiKb ? { kb_ids: activeKbIds } : { kb_id: selectedKbId }),
              query: queryText,
              metadata_filter: filterObj,
              ...(aclGroups ? { acl_groups: aclGroups } : {}),
              bypass_cache: bypassCache,
            },
          });
          setRetrievalResults(Array.isArray(res.chunks) ? res.chunks : []);
          setRetrievalLatencyMs(res.latency_ms);
          setRetrievalReranker(res.reranker);
          setRetrievalIndexVersion(res.index_version);
          setRetrievalAbstained(Boolean(res.abstained));
        } catch (err) {
          setError(err instanceof Error ? err.message : "Retrieval request failed.");
          setRetrievalResults([]);
        } finally {
          setIsTyping(false);
          setStatusStage(null);
          setStatusMessage(null);
        }
        return;
      }

      // Full RAG Chat mode (resumable SSE)
      if (abortControllerRef.current) {
        abortControllerRef.current.abort("Superseding stream");
      }

      let activeSid = sessionId;
      if (!activeSid) {
        try {
          const created = await apiFetch<ChatSessionRecord>("/api/sessions", {
            method: "POST",
            workspaceId: activeWorkspaceId,
            json: {
              title: queryText.slice(0, 72),
              kb_id: selectedKbId,
              llm_connection_id: selectedLlmId || null,
            },
          });
          activeSid = created.id;
          setSessionId(created.id);
          setSessionTitle(created.title);
        } catch (err) {
          setError(err instanceof Error ? err.message : "Failed to initialize chat session.");
          return;
        }
      }

      const userMsgId = makeTempId("user");
      const assistantMsgId = makeTempId("asst");
      const historyPayload = messagesRef.current
        .filter((m) => !m.isStreaming && m.content.trim())
        .slice(-16)
        .map((m) => ({ role: m.role, content: m.content }));

      setMessages((prev) => [
        ...prev,
        {
          id: userMsgId,
          role: "user",
          content: queryText,
          created_at: new Date().toISOString(),
        },
        {
          id: assistantMsgId,
          role: "assistant",
          content: "",
          citations: [],
          rag_analytics: null,
          isStreaming: true,
        },
      ]);
      setSelectedTurnId(assistantMsgId);
      setIsTyping(true);
      setStatusStage("embedding");
      setStatusMessage("Connecting to RAG pipeline...");

      const controller = new AbortController();
      abortControllerRef.current = controller;

      try {
        const outcome = await runResumableStream({
          backendUrl: apiUrl("").replace(/\/$/, ""),
          workspaceId: activeWorkspaceId,
          lockName: activeSid ? `vf_stream_${activeSid}` : undefined,
          getToken: getAccessToken,
          signal: controller.signal,
          onEvent: attachEventHandler(assistantMsgId),
          start: async (signal) => {
            const token = await getAccessToken();
            return fetch(apiUrl("/api/chat"), {
              method: "POST",
              signal,
              headers: {
                "Content-Type": "application/json",
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
                "x-workspace-id": activeWorkspaceId,
                "x-kb-id": selectedKbId,
                ...(selectedLlmId ? { "x-llm-connection-id": selectedLlmId } : {}),
              },
              body: JSON.stringify({
                ...(isMultiKb ? { kb_ids: activeKbIds } : { kb_id: selectedKbId }),
                llm_connection_id: selectedLlmId || null,
                session_id: activeSid,
                query: queryText,
                stream: true,
                include_citations: true,
                metadata_filter: filterObj,
                ...(aclGroups ? { acl_groups: aclGroups } : {}),
                bypass_cache: bypassCache,
                history: historyPayload,
              }),
            });
          },
        });

        if (outcome === "expired") {
          setError("Stream expired before completion. Refresh or resend your query.");
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Failed to stream RAG response.";
        setError(msg);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantMsgId ? { ...m, error: msg, isStreaming: false } : m
          )
        );
      } finally {
        flushPendingDelta();
        setMessages((prev) =>
          prev.map((m) => (m.id === assistantMsgId ? { ...m, isStreaming: false } : m))
        );
        setIsTyping(false);
        setStatusStage(null);
        setStatusMessage(null);
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
      }
    },
    [
      aclGroupsInput,
      activeKbIds,
      activeWorkspaceId,
      attachEventHandler,
      bypassCache,
      flushPendingDelta,
      getAccessToken,
      metadataFilters,
      mode,
      selectedKbId,
      selectedLlmId,
      sessionId,
    ]
  );

  const value = useMemo<ChatContextValue>(
    () => ({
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
      llmConnections: visibleLlmConnections,
      loadingLlms,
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
      statusStage,
      statusMessage,
      error,
      clearError,
      startNewChat,
      loadSession,
      sendQuery,
      stopGeneration,
    }),
    [
      aclGroupsInput,
      activeKbIds,
      bypassCache,
      clearError,
      error,
      extraKbIds,
      isLoadingSession,
      isTyping,
      loadSession,
      loadingLlms,
      messages,
      metadataFilters,
      mode,
      retrievalAbstained,
      retrievalIndexVersion,
      retrievalLatencyMs,
      retrievalQuery,
      retrievalReranker,
      retrievalResults,
      selectedKb,
      selectedKbId,
      selectedLlmId,
      selectedTurnId,
      sendQuery,
      sessionId,
      sessionTitle,
      setSelectedKbId,
      startNewChat,
      statusMessage,
      statusStage,
      stopGeneration,
      visibleLlmConnections,
    ]
  );

  const statusValue = useMemo(() => ({ isTyping }), [isTyping]);

  return (
    <ChatStatusContext.Provider value={statusValue}>
      <ChatContext.Provider value={value}>{children}</ChatContext.Provider>
    </ChatStatusContext.Provider>
  );
}

export function useChat(): ChatContextValue {
  const ctx = useContext(ChatContext);
  if (!ctx) {
    throw new Error("useChat must be used within a ChatProvider");
  }
  return ctx;
}

export function useChatStatus(): { isTyping: boolean } {
  return useContext(ChatStatusContext);
}
