"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useWorkspace } from "@/context/workspace-context";
import { apiFetch } from "@/lib/api-client";
import {
  DEFAULT_UPLOAD_BATCH_SIZE,
  partitionFilesIntoBatches,
  summarizeBatchResults,
  type UploadProgressState,
} from "@/lib/upload-batch";
import type {
  ChunkSizeWarning,
  ChunkingStrategy,
  DocumentChunk,
  EmbeddingModel,
  GuardrailConfig,
  KBDocument,
  KnowledgeBase,
  LLMConnection,
  PlatformGuardrailLimits,
  PromptConfig,
  ReparseMode,
  RerankerType,
  RetrieveResponse,
  RetrievedChunk,
  SupportedEmbeddingDim,
} from "@/types/rag-contracts";

const DEFAULT_PLATFORM_GUARDRAIL_LIMITS: PlatformGuardrailLimits = {
  default_max_chunks_per_document: 2000,
  max_chunks_per_document_ceiling: 100000,
  default_max_ocr_pages: 50,
  max_ocr_pages_ceiling: 500,
};

const DEFAULT_PROMPT_CONFIG_STATE: PromptConfig = {
  assistant_name: "Knowledge Assistant",
  company_name: "",
  tone: "professional",
  output_format: "markdown",
  response_language: "match_user",
  citation_style: "inline_brackets",
  disclaimer_text: "",
  starter_prompts: [],
};

const DEFAULT_GUARDRAIL_CONFIG_STATE: GuardrailConfig = {
  strict_context_only: true,
  abstention_min_similarity: 0.28,
  fallback_message:
    "I could not find sufficient information in the knowledge base to answer that question.",
  blocked_topics: [],
  blocked_keywords: [],
  blocked_topic_response: "I cannot assist with that topic based on this workspace's policy.",
  prompt_injection_defense: true,
  pii_redaction: {
    enabled: false,
    redact_input: true,
    redact_output: false,
    entities: ["email", "phone", "credit_card", "ssn_id"],
  },
  nli_min_score_threshold: 0.8,
  nli_on_fail_action: "warn",
  max_query_chars: 4000,
};

const IN_PROGRESS_STATUSES = new Set(["queued", "extracting", "chunking", "embedding"]);

/**
 * State container and data orchestrator for Knowledge Base Studio.
 */
export function useKbStudio(kbId: string) {
  const router = useRouter();
  const { activeWorkspace, activeWorkspaceId, activeRole, canEdit, canAdmin, refreshKbs } =
    useWorkspace();

  const [activeTab, setActiveTab] = useState<string>("documents");
  const [kb, setKb] = useState<KnowledgeBase | null>(null);
  const [kbWarnings, setKbWarnings] = useState<ChunkSizeWarning[]>([]);
  const [platformGuardrailLimits, setPlatformGuardrailLimits] = useState<PlatformGuardrailLimits>(
    DEFAULT_PLATFORM_GUARDRAIL_LIMITS
  );
  const [loadingKb, setLoadingKb] = useState(true);
  const [kbError, setKbError] = useState<string | null>(null);

  const [documents, setDocuments] = useState<KBDocument[]>([]);
  const [loadingDocs, setLoadingDocs] = useState(false);
  const [docSearch, setDocSearch] = useState("");
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<UploadProgressState | null>(null);
  const [uploadFeedback, setUploadFeedback] = useState<{
    type: "success" | "error" | "info";
    message: string;
  } | null>(null);
  const [isDragActive, setIsDragActive] = useState(false);
  const [replaceDuplicates, setReplaceDuplicates] = useState(false);
  const [metadataTags, setMetadataTags] = useState<Array<{ key: string; value: string }>>([]);
  const [expandedWarningDocId, setExpandedWarningDocId] = useState<string | null>(null);
  const [previewDoc, setPreviewDoc] = useState<KBDocument | null>(null);
  const [deletingDoc, setDeletingDoc] = useState<KBDocument | null>(null);
  const [deletingDocBusy, setDeletingDocBusy] = useState(false);

  const [inspectDocId, setInspectDocId] = useState<string>("");
  const [chunkSearch, setChunkSearch] = useState("");
  const [debouncedChunkSearch, setDebouncedChunkSearch] = useState("");
  const [chunkPage, setChunkPage] = useState(1);
  const [chunkTotal, setChunkTotal] = useState(0);
  const [chunks, setChunks] = useState<DocumentChunk[]>([]);
  const [loadingChunks, setLoadingChunks] = useState(false);
  const [copiedChunkId, setCopiedChunkId] = useState<string | null>(null);
  const [testRetrievalQuery, setTestRetrievalQuery] = useState("");
  const [testRetrievalBusy, setTestRetrievalBusy] = useState(false);
  const [testRetrievalResults, setTestRetrievalResults] = useState<RetrievedChunk[] | null>(null);
  const [testRetrievalMeta, setTestRetrievalMeta] = useState<{
    latency_ms: number;
    reranker: string;
    index_version: number;
  } | null>(null);
  const [testRetrievalError, setTestRetrievalError] = useState<string | null>(null);

  const [chatConnections, setChatConnections] = useState<LLMConnection[]>([]);
  const [editName, setEditName] = useState("");
  const [editDesc, setEditDesc] = useState("");
  const [defaultLlmId, setDefaultLlmId] = useState<string>("");
  const [fallbackLlmId, setFallbackLlmId] = useState<string>("");
  const [topK, setTopK] = useState(8);
  const [vectorWeight, setVectorWeight] = useState(1.0);
  const [ftsWeight, setFtsWeight] = useState(0.7);
  const [rrfK, setRrfK] = useState(60);
  const [minSimilarity, setMinSimilarity] = useState(0.25);
  const [reranker, setReranker] = useState<RerankerType>("none");
  const [nliEnabled, setNliEnabled] = useState(false);
  const [defaultFilterPairs, setDefaultFilterPairs] = useState<
    Array<{ key: string; value: string }>
  >([]);
  const [temperature, setTemperature] = useState(0.2);
  const [maxOutputTokens, setMaxOutputTokens] = useState(2048);
  const [topP, setTopP] = useState(1.0);
  const [memoryEnabled, setMemoryEnabled] = useState(true);
  const [memoryMaxTurns, setMemoryMaxTurns] = useState(10);
  const [chunkStrategy, setChunkStrategy] = useState<ChunkingStrategy>("recursive");
  const [chunkSize, setChunkSize] = useState(512);
  const [chunkOverlap, setChunkOverlap] = useState(64);
  const [systemPrompt, setSystemPrompt] = useState("");
  const [promptConfig, setPromptConfig] = useState<PromptConfig>(DEFAULT_PROMPT_CONFIG_STATE);
  const [guardrailConfig, setGuardrailConfig] = useState<GuardrailConfig>(
    DEFAULT_GUARDRAIL_CONFIG_STATE
  );
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsFeedback, setSettingsFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  const [isReindexOpen, setIsReindexOpen] = useState(false);
  const [embeddingModels, setEmbeddingModels] = useState<EmbeddingModel[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [reindexModelId, setReindexModelId] = useState("");
  const [reindexDim, setReindexDim] = useState<SupportedEmbeddingDim>(768);
  const [reindexConnId, setReindexConnId] = useState<string | null>(null);
  const [reindexStrategy, setReindexStrategy] = useState<ChunkingStrategy>("recursive");
  const [reindexChunkSize, setReindexChunkSize] = useState(512);
  const [reindexChunkOverlap, setReindexChunkOverlap] = useState(64);
  const [reindexReparseMode, setReindexReparseMode] = useState<ReparseMode>("none");
  const [reindexingBusy, setReindexingBusy] = useState(false);
  const [reindexError, setReindexError] = useState<string | null>(null);

  const [isDeleteKbOpen, setIsDeleteKbOpen] = useState(false);
  const [deleteKbConfirm, setDeleteKbConfirm] = useState("");
  const [deletingKb, setDeletingKb] = useState(false);

  const hydrateFormsFromKb = useCallback((loaded: KnowledgeBase) => {
    setEditName(loaded.name || "");
    setEditDesc(loaded.description || "");
    setDefaultLlmId(loaded.default_llm_connection_id || "");
    setFallbackLlmId(loaded.fallback_llm_connection_id || "");
    setTopK(loaded.retrieval_config?.top_k ?? 8);
    setVectorWeight(loaded.retrieval_config?.vector_weight ?? 1.0);
    setFtsWeight(loaded.retrieval_config?.fts_weight ?? 0.7);
    setRrfK(loaded.retrieval_config?.rrf_k ?? 60);
    setMinSimilarity(loaded.retrieval_config?.min_similarity ?? 0.25);
    setReranker((loaded.retrieval_config?.reranker as RerankerType) || "none");
    setNliEnabled(Boolean(loaded.retrieval_config?.nli_grounding_enabled));
    const rawFilter = loaded.retrieval_config?.default_metadata_filter;
    if (rawFilter && typeof rawFilter === "object" && !Array.isArray(rawFilter)) {
      setDefaultFilterPairs(
        Object.entries(rawFilter).map(([key, value]) => ({
          key,
          value: String(value ?? ""),
        }))
      );
    } else {
      setDefaultFilterPairs([]);
    }
    setTemperature(loaded.generation_config?.temperature ?? 0.2);
    setMaxOutputTokens(loaded.generation_config?.max_tokens ?? 2048);
    setTopP(loaded.generation_config?.top_p ?? 1.0);
    setMemoryEnabled(loaded.generation_config?.memory_enabled ?? true);
    setMemoryMaxTurns(loaded.generation_config?.memory_max_turns ?? 10);
    setChunkStrategy(loaded.chunking_strategy || "recursive");
    setChunkSize(loaded.chunk_size || 512);
    setChunkOverlap(loaded.chunk_overlap ?? 64);
    setSystemPrompt(loaded.system_prompt || "");
    setPromptConfig({
      ...DEFAULT_PROMPT_CONFIG_STATE,
      ...(loaded.prompt_config || {}),
      starter_prompts: Array.isArray(loaded.prompt_config?.starter_prompts)
        ? [...loaded.prompt_config.starter_prompts]
        : [],
    });
    setGuardrailConfig({
      ...DEFAULT_GUARDRAIL_CONFIG_STATE,
      ...(loaded.guardrail_config || {}),
      blocked_topics: Array.isArray(loaded.guardrail_config?.blocked_topics)
        ? [...loaded.guardrail_config.blocked_topics]
        : [],
      blocked_keywords: Array.isArray(loaded.guardrail_config?.blocked_keywords)
        ? [...loaded.guardrail_config.blocked_keywords]
        : [],
      pii_redaction: {
        ...DEFAULT_GUARDRAIL_CONFIG_STATE.pii_redaction,
        ...(loaded.guardrail_config?.pii_redaction || {}),
        entities: Array.isArray(loaded.guardrail_config?.pii_redaction?.entities)
          ? [...loaded.guardrail_config.pii_redaction.entities]
          : [...DEFAULT_GUARDRAIL_CONFIG_STATE.pii_redaction.entities],
      },
    });
    setReindexModelId(loaded.embedding_model_id);
    setReindexDim(loaded.embedding_dim);
    setReindexConnId(loaded.embedding_connection_id || null);
    setReindexStrategy(loaded.chunking_strategy || "recursive");
    setReindexChunkSize(loaded.chunk_size || 512);
    setReindexChunkOverlap(loaded.chunk_overlap ?? 64);
  }, []);

  const loadKb = useCallback(
    async (silent = false) => {
      if (!activeWorkspaceId || !kbId) return;
      if (!silent) setLoadingKb(true);
      setKbError(null);
      try {
        const res = await apiFetch<{
          knowledge_base: KnowledgeBase;
          warnings: ChunkSizeWarning[];
          platform_guardrail_limits?: PlatformGuardrailLimits;
        }>(`/api/kbs/${encodeURIComponent(kbId)}`, { workspaceId: activeWorkspaceId });
        setKb(res.knowledge_base);
        setKbWarnings(res.warnings || []);
        if (res.platform_guardrail_limits) {
          setPlatformGuardrailLimits(res.platform_guardrail_limits);
        }
        if (!silent) {
          hydrateFormsFromKb(res.knowledge_base);
        }
      } catch (err) {
        setKbError(err instanceof Error ? err.message : "Failed to load Knowledge Base.");
      } finally {
        if (!silent) setLoadingKb(false);
      }
    },
    [activeWorkspaceId, kbId, hydrateFormsFromKb]
  );

  const loadDocuments = useCallback(
    async (silent = false) => {
      if (!activeWorkspaceId || !kbId) return;
      if (!silent) setLoadingDocs(true);
      try {
        const res = await apiFetch<{ documents: KBDocument[] }>(
          `/api/kbs/${encodeURIComponent(kbId)}/documents`,
          { workspaceId: activeWorkspaceId }
        );
        const list = Array.isArray(res?.documents) ? res.documents : [];
        setDocuments(list);
        setInspectDocId((prev) => {
          if (prev && list.some((d) => d.id === prev)) return prev;
          const firstReady = list.find((d) => d.status === "ready");
          return firstReady?.id || list[0]?.id || "";
        });
      } catch {
        if (!silent) setDocuments([]);
      } finally {
        if (!silent) setLoadingDocs(false);
      }
    },
    [activeWorkspaceId, kbId]
  );

  const loadedWorkspaceIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!activeWorkspaceId || !kbId) return;
    if (loadedWorkspaceIdRef.current && loadedWorkspaceIdRef.current !== activeWorkspaceId) {
      router.replace("/knowledge-bases");
      return;
    }
    let cancelled = false;
    const init = async () => {
      try {
        const [kbRes, docRes, llmRes] = await Promise.all([
          apiFetch<{
            knowledge_base: KnowledgeBase;
            warnings: ChunkSizeWarning[];
            platform_guardrail_limits?: PlatformGuardrailLimits;
          }>(`/api/kbs/${encodeURIComponent(kbId)}`, { workspaceId: activeWorkspaceId }),
          apiFetch<{ documents: KBDocument[] }>(
            `/api/kbs/${encodeURIComponent(kbId)}/documents`,
            { workspaceId: activeWorkspaceId }
          ),
          apiFetch<{ connections: LLMConnection[] }>("/api/llm-connections?purpose=chat", {
            workspaceId: activeWorkspaceId,
          }).catch(() => ({ connections: [] })),
        ]);
        if (cancelled) return;
        loadedWorkspaceIdRef.current = kbRes.knowledge_base.workspace_id || activeWorkspaceId;
        setKb(kbRes.knowledge_base);
        setKbWarnings(kbRes.warnings || []);
        if (kbRes.platform_guardrail_limits) {
          setPlatformGuardrailLimits(kbRes.platform_guardrail_limits);
        }
        setKbError(null);
        hydrateFormsFromKb(kbRes.knowledge_base);
        setChatConnections(Array.isArray(llmRes?.connections) ? llmRes.connections : []);

        const list = Array.isArray(docRes?.documents) ? docRes.documents : [];
        setDocuments(list);
        setInspectDocId((prev) => {
          if (prev && list.some((d) => d.id === prev)) return prev;
          const firstReady = list.find((d) => d.status === "ready");
          return firstReady?.id || list[0]?.id || "";
        });
      } catch (err) {
        if (!cancelled) {
          setKbError(err instanceof Error ? err.message : "Failed to load Knowledge Base.");
        }
      } finally {
        if (!cancelled) {
          setLoadingKb(false);
          setLoadingDocs(false);
        }
      }
    };
    void init();
    return () => {
      cancelled = true;
    };
  }, [activeWorkspaceId, kbId, hydrateFormsFromKb, router]);

  const hasActiveIngestion = useMemo(
    () =>
      kb?.status === "reindexing" ||
      documents.some((d) => IN_PROGRESS_STATUSES.has(d.status)),
    [kb?.status, documents]
  );

  useEffect(() => {
    if (!hasActiveIngestion) return;
    let cancelled = false;
    let inFlight = false;
    let delayMs = 2500;
    let timerId: ReturnType<typeof setTimeout> | null = null;

    const schedule = (ms: number) => {
      if (cancelled) return;
      if (timerId) clearTimeout(timerId);
      timerId = setTimeout(pollOnce, ms);
    };

    const pollOnce = async () => {
      if (cancelled) return;
      if (document.visibilityState !== "visible") {
        schedule(2500);
        return;
      }
      if (inFlight) {
        schedule(delayMs);
        return;
      }
      inFlight = true;
      try {
        await Promise.all([loadDocuments(true), loadKb(true)]);
        delayMs = 2500;
      } catch {
        delayMs = Math.min(20000, delayMs * 2);
      } finally {
        inFlight = false;
        schedule(delayMs);
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === "visible" && !inFlight) {
        delayMs = 2500;
        schedule(0);
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);
    schedule(2500);

    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", handleVisibility);
      if (timerId) clearTimeout(timerId);
    };
  }, [hasActiveIngestion, loadDocuments, loadKb]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedChunkSearch(chunkSearch.trim());
    }, 300);
    return () => clearTimeout(timer);
  }, [chunkSearch]);

  useEffect(() => {
    if (activeTab !== "chunks" || !activeWorkspaceId || !kbId || !inspectDocId) {
      return;
    }
    let cancelled = false;
    const run = async () => {
      try {
        const qs = new URLSearchParams({
          page: String(chunkPage),
          limit: "20",
        });
        if (debouncedChunkSearch) {
          qs.set("search", debouncedChunkSearch);
        }
        const res = await apiFetch<{ chunks: DocumentChunk[]; total: number }>(
          `/api/kbs/${encodeURIComponent(kbId)}/documents/${encodeURIComponent(
            inspectDocId
          )}/chunks?${qs.toString()}`,
          { workspaceId: activeWorkspaceId }
        );
        if (!cancelled) {
          setChunks(Array.isArray(res?.chunks) ? res.chunks : []);
          setChunkTotal(Number(res?.total || 0));
        }
      } catch {
        if (!cancelled) {
          setChunks([]);
          setChunkTotal(0);
        }
      } finally {
        if (!cancelled) setLoadingChunks(false);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [activeTab, activeWorkspaceId, kbId, inspectDocId, chunkPage, debouncedChunkSearch]);

  const loadEmbeddingCatalog = useCallback(async () => {
    if (!activeWorkspaceId) return;
    setLoadingModels(true);
    try {
      const res = await apiFetch<{ models: EmbeddingModel[] }>("/api/models/embeddings", {
        workspaceId: activeWorkspaceId,
      });
      setEmbeddingModels(Array.isArray(res?.models) ? res.models : []);
    } catch {
      setEmbeddingModels([]);
    } finally {
      setLoadingModels(false);
    }
  }, [activeWorkspaceId]);

  const handleUploadFiles = async (fileList: FileList | File[]) => {
    if (!activeWorkspaceId || !kbId || !canEdit) return;
    const files = Array.from(fileList);
    if (files.length === 0) return;

    const legacyDoc = files.find((f) => /\.doc$/i.test(f.name));
    if (legacyDoc) {
      setUploadFeedback({
        type: "error",
        message: `Legacy .doc file "${legacyDoc.name}" is not supported in v1. Please save as .docx or .pdf.`,
      });
      return;
    }

    const cleanTags: Record<string, string> = {};
    for (const pair of metadataTags) {
      if (pair.key.trim() && pair.value.trim()) {
        cleanTags[pair.key.trim()] = pair.value.trim();
      }
    }
    const serializedMetadata =
      Object.keys(cleanTags).length > 0 ? JSON.stringify(cleanTags) : null;

    const batches = partitionFilesIntoBatches(files, DEFAULT_UPLOAD_BATCH_SIZE);
    const qs = replaceDuplicates ? "?replace=true" : "";
    const endpoint = `/api/kbs/${encodeURIComponent(kbId)}/documents${qs}`;

    setUploading(true);
    setUploadFeedback(null);
    setUploadProgress({
      completedFiles: 0,
      totalFiles: files.length,
      currentBatch: 1,
      totalBatches: batches.length,
    });

    let totalQueued = 0;
    let totalDeduplicated = 0;
    let failedBatches = 0;
    let firstError: string | null = null;
    let completedFiles = 0;

    try {
      for (let batchIdx = 0; batchIdx < batches.length; batchIdx += 1) {
        const batch = batches[batchIdx];
        setUploadProgress({
          completedFiles,
          totalFiles: files.length,
          currentBatch: batchIdx + 1,
          totalBatches: batches.length,
        });

        const form = new FormData();
        for (const file of batch) {
          form.append("files", file, file.name);
        }
        if (serializedMetadata) {
          form.append("metadata", serializedMetadata);
        }

        try {
          const res = await apiFetch<{
            deduplicated?: boolean;
            summary?: { queued: number; deduplicated: number; total: number };
          }>(endpoint, {
            method: "POST",
            workspaceId: activeWorkspaceId,
            body: form,
          });

          if (res?.summary) {
            totalQueued += res.summary.queued;
            totalDeduplicated += res.summary.deduplicated;
          } else if (res?.deduplicated) {
            totalDeduplicated += batch.length;
          } else {
            totalQueued += batch.length;
          }
        } catch (batchErr) {
          failedBatches += 1;
          if (!firstError) {
            firstError = batchErr instanceof Error ? batchErr.message : "Upload failed.";
          }
        } finally {
          completedFiles += batch.length;
        }
      }

      setUploadFeedback(
        summarizeBatchResults({
          queued: totalQueued,
          deduplicated: totalDeduplicated,
          failedBatches,
          firstError,
        })
      );

      await Promise.all([loadDocuments(false), loadKb(true), refreshKbs()]);
    } finally {
      setUploading(false);
      setUploadProgress(null);
    }
  };

  const handleDeleteDocument = async () => {
    if (!deletingDoc || !activeWorkspaceId) return;
    setDeletingDocBusy(true);
    try {
      await apiFetch(
        `/api/kbs/${encodeURIComponent(kbId)}/documents/${encodeURIComponent(deletingDoc.id)}`,
        { method: "DELETE", workspaceId: activeWorkspaceId }
      );
      setDeletingDoc(null);
      await Promise.all([loadDocuments(false), loadKb(true), refreshKbs()]);
    } catch (err) {
      setUploadFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to delete document.",
      });
    } finally {
      setDeletingDocBusy(false);
    }
  };

  const handleRunTestRetrieval = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeWorkspaceId || !kbId || !testRetrievalQuery.trim()) return;
    setTestRetrievalBusy(true);
    setTestRetrievalError(null);
    try {
      const res = await apiFetch<RetrieveResponse>("/api/retrieve", {
        method: "POST",
        workspaceId: activeWorkspaceId,
        json: {
          kb_id: kbId,
          query: testRetrievalQuery.trim(),
        },
      });
      setTestRetrievalResults(Array.isArray(res.chunks) ? res.chunks : []);
      setTestRetrievalMeta({
        latency_ms: res.latency_ms,
        reranker: res.reranker,
        index_version: res.index_version,
      });
    } catch (err) {
      setTestRetrievalError(err instanceof Error ? err.message : "Test retrieval failed.");
      setTestRetrievalResults([]);
    } finally {
      setTestRetrievalBusy(false);
    }
  };

  const handleSaveSettings = async (): Promise<boolean> => {
    if (!activeWorkspaceId || !kb || !canEdit) return false;
    setSavingSettings(true);
    setSettingsFeedback(null);
    try {
      const cleanedFilter: Record<string, string> = {};
      for (const pair of defaultFilterPairs) {
        if (pair.key.trim() && pair.value.trim()) {
          cleanedFilter[pair.key.trim()] = pair.value.trim();
        }
      }

      const payload: Record<string, unknown> = {
        name: editName.trim(),
        description: editDesc.trim(),
        default_llm_connection_id: defaultLlmId || null,
        fallback_llm_connection_id: fallbackLlmId || null,
        system_prompt: systemPrompt.trim(),
        prompt_config: {
          ...promptConfig,
          assistant_name: promptConfig.assistant_name.trim() || "Knowledge Assistant",
          company_name: promptConfig.company_name.trim(),
          disclaimer_text: promptConfig.disclaimer_text.trim(),
        },
        retrieval_config: {
          top_k: topK,
          vector_weight: vectorWeight,
          fts_weight: ftsWeight,
          rrf_k: rrfK,
          min_similarity: minSimilarity,
          reranker,
          nli_grounding_enabled: nliEnabled,
          default_metadata_filter: Object.keys(cleanedFilter).length > 0 ? cleanedFilter : null,
        },
        generation_config: {
          temperature,
          max_tokens: maxOutputTokens,
          top_p: topP,
          memory_enabled: memoryEnabled,
          memory_max_turns: memoryMaxTurns,
        },
        guardrail_config: {
          ...guardrailConfig,
          fallback_message:
            guardrailConfig.fallback_message.trim() ||
            DEFAULT_GUARDRAIL_CONFIG_STATE.fallback_message,
          blocked_topic_response:
            guardrailConfig.blocked_topic_response.trim() ||
            DEFAULT_GUARDRAIL_CONFIG_STATE.blocked_topic_response,
        },
      };

      if (kb.status !== "reindexing") {
        payload.chunking_strategy = chunkStrategy;
        payload.chunk_size = chunkSize;
        payload.chunk_overlap = chunkOverlap;
      }

      const res = await apiFetch<{
        knowledge_base: KnowledgeBase;
        warnings: ChunkSizeWarning[];
      }>(`/api/kbs/${encodeURIComponent(kbId)}`, {
        method: "PATCH",
        workspaceId: activeWorkspaceId,
        json: payload,
      });

      setKb(res.knowledge_base);
      setKbWarnings(res.warnings || []);
      hydrateFormsFromKb(res.knowledge_base);
      setSettingsFeedback({
        type: "success",
        message: "Knowledge Base configuration saved.",
      });
      await refreshKbs();
      return true;
    } catch (err) {
      setSettingsFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to save settings.",
      });
      return false;
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSaveAndTestInPlayground = async () => {
    const saved = await handleSaveSettings();
    if (saved && kb) {
      router.push(`/playground?kb=${encodeURIComponent(kb.id)}`);
    }
  };

  const handleTriggerReindex = async () => {
    if (!activeWorkspaceId || !kb || !canEdit) return;
    setReindexingBusy(true);
    setReindexError(null);
    try {
      await apiFetch(`/api/kbs/${encodeURIComponent(kbId)}/reindex`, {
        method: "POST",
        workspaceId: activeWorkspaceId,
        json: {
          embedding_model_id: reindexModelId,
          embedding_dim: reindexDim,
          embedding_connection_id: reindexConnId,
          chunking_strategy: reindexStrategy,
          chunk_size: reindexChunkSize,
          chunk_overlap: reindexChunkOverlap,
          reparse: reindexReparseMode,
        },
      });
      setIsReindexOpen(false);
      await Promise.all([loadKb(true), refreshKbs()]);
    } catch (err) {
      setReindexError(
        err instanceof Error ? err.message : "Failed to start zero-downtime re-index."
      );
    } finally {
      setReindexingBusy(false);
    }
  };

  const handleDeleteKb = async () => {
    if (!activeWorkspaceId || !kb || deleteKbConfirm !== kb.name) return;
    setDeletingKb(true);
    try {
      await apiFetch(`/api/kbs/${encodeURIComponent(kb.id)}`, {
        method: "DELETE",
        workspaceId: activeWorkspaceId,
      });
      await refreshKbs();
      router.push("/knowledge-bases");
    } catch (err) {
      setKbError(err instanceof Error ? err.message : "Failed to delete Knowledge Base.");
      setIsDeleteKbOpen(false);
    } finally {
      setDeletingKb(false);
    }
  };

  const filteredDocuments = useMemo(() => {
    const q = docSearch.trim().toLowerCase();
    if (!q) return documents;
    return documents.filter((d) => d.filename.toLowerCase().includes(q));
  }, [documents, docSearch]);

  const totalChunkPages = Math.max(1, Math.ceil(chunkTotal / 20));

  const hasUnsavedChanges = useMemo(() => {
    if (!kb) return false;
    const savedFilter = kb.retrieval_config?.default_metadata_filter || null;
    const currentFilterObj: Record<string, string> = {};
    for (const pair of defaultFilterPairs) {
      if (pair.key.trim() && pair.value.trim()) {
        currentFilterObj[pair.key.trim()] = pair.value.trim();
      }
    }
    const normalizedCurrentFilter =
      Object.keys(currentFilterObj).length > 0 ? currentFilterObj : null;

    return (
      editName !== (kb.name || "") ||
      editDesc !== (kb.description || "") ||
      defaultLlmId !== (kb.default_llm_connection_id || "") ||
      fallbackLlmId !== (kb.fallback_llm_connection_id || "") ||
      systemPrompt !== (kb.system_prompt || "") ||
      topK !== (kb.retrieval_config?.top_k ?? 8) ||
      vectorWeight !== (kb.retrieval_config?.vector_weight ?? 1.0) ||
      ftsWeight !== (kb.retrieval_config?.fts_weight ?? 0.7) ||
      rrfK !== (kb.retrieval_config?.rrf_k ?? 60) ||
      minSimilarity !== (kb.retrieval_config?.min_similarity ?? 0.25) ||
      reranker !== ((kb.retrieval_config?.reranker as RerankerType) || "none") ||
      nliEnabled !== Boolean(kb.retrieval_config?.nli_grounding_enabled) ||
      JSON.stringify(normalizedCurrentFilter) !== JSON.stringify(savedFilter) ||
      temperature !== (kb.generation_config?.temperature ?? 0.2) ||
      maxOutputTokens !== (kb.generation_config?.max_tokens ?? 2048) ||
      topP !== (kb.generation_config?.top_p ?? 1.0) ||
      memoryEnabled !== (kb.generation_config?.memory_enabled ?? true) ||
      memoryMaxTurns !== (kb.generation_config?.memory_max_turns ?? 10) ||
      chunkStrategy !== (kb.chunking_strategy || "recursive") ||
      chunkSize !== (kb.chunk_size || 512) ||
      chunkOverlap !== (kb.chunk_overlap ?? 64) ||
      JSON.stringify(promptConfig) !==
        JSON.stringify({
          ...DEFAULT_PROMPT_CONFIG_STATE,
          ...(kb.prompt_config || {}),
          starter_prompts: Array.isArray(kb.prompt_config?.starter_prompts)
            ? kb.prompt_config.starter_prompts
            : [],
        }) ||
      JSON.stringify(guardrailConfig) !==
        JSON.stringify({
          ...DEFAULT_GUARDRAIL_CONFIG_STATE,
          ...(kb.guardrail_config || {}),
          blocked_topics: Array.isArray(kb.guardrail_config?.blocked_topics)
            ? kb.guardrail_config.blocked_topics
            : [],
          blocked_keywords: Array.isArray(kb.guardrail_config?.blocked_keywords)
            ? kb.guardrail_config.blocked_keywords
            : [],
          pii_redaction: {
            ...DEFAULT_GUARDRAIL_CONFIG_STATE.pii_redaction,
            ...(kb.guardrail_config?.pii_redaction || {}),
            entities: Array.isArray(kb.guardrail_config?.pii_redaction?.entities)
              ? kb.guardrail_config.pii_redaction.entities
              : DEFAULT_GUARDRAIL_CONFIG_STATE.pii_redaction.entities,
          },
        })
    );
  }, [
    kb,
    editName,
    editDesc,
    defaultLlmId,
    fallbackLlmId,
    systemPrompt,
    topK,
    vectorWeight,
    ftsWeight,
    rrfK,
    minSimilarity,
    reranker,
    nliEnabled,
    defaultFilterPairs,
    temperature,
    maxOutputTokens,
    topP,
    memoryEnabled,
    memoryMaxTurns,
    chunkStrategy,
    chunkSize,
    chunkOverlap,
    promptConfig,
    guardrailConfig,
  ]);

  useEffect(() => {
    if (!hasUnsavedChanges) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [hasUnsavedChanges]);

  return {
    activeWorkspace,
    activeWorkspaceId,
    activeRole,
    canEdit,
    canAdmin,
    activeTab,
    setActiveTab,
    kb,
    setKb,
    kbWarnings,
    setKbWarnings,
    platformGuardrailLimits,
    loadingKb,
    kbError,
    documents,
    filteredDocuments,
    loadingDocs,
    docSearch,
    setDocSearch,
    uploading,
    uploadProgress,
    uploadFeedback,
    isDragActive,
    setIsDragActive,
    replaceDuplicates,
    setReplaceDuplicates,
    metadataTags,
    setMetadataTags,
    expandedWarningDocId,
    setExpandedWarningDocId,
    previewDoc,
    setPreviewDoc,
    deletingDoc,
    setDeletingDoc,
    deletingDocBusy,
    inspectDocId,
    setInspectDocId,
    chunkSearch,
    setChunkSearch,
    chunkPage,
    setChunkPage,
    chunkTotal,
    totalChunkPages,
    chunks,
    loadingChunks,
    copiedChunkId,
    setCopiedChunkId,
    testRetrievalQuery,
    setTestRetrievalQuery,
    testRetrievalBusy,
    testRetrievalResults,
    setTestRetrievalResults,
    testRetrievalMeta,
    setTestRetrievalMeta,
    testRetrievalError,
    setTestRetrievalError,
    chatConnections,
    editName,
    setEditName,
    editDesc,
    setEditDesc,
    defaultLlmId,
    setDefaultLlmId,
    fallbackLlmId,
    setFallbackLlmId,
    topK,
    setTopK,
    vectorWeight,
    setVectorWeight,
    ftsWeight,
    setFtsWeight,
    rrfK,
    setRrfK,
    minSimilarity,
    setMinSimilarity,
    reranker,
    setReranker,
    nliEnabled,
    setNliEnabled,
    defaultFilterPairs,
    setDefaultFilterPairs,
    temperature,
    setTemperature,
    maxOutputTokens,
    setMaxOutputTokens,
    topP,
    setTopP,
    memoryEnabled,
    setMemoryEnabled,
    memoryMaxTurns,
    setMemoryMaxTurns,
    chunkStrategy,
    setChunkStrategy,
    chunkSize,
    setChunkSize,
    chunkOverlap,
    setChunkOverlap,
    systemPrompt,
    setSystemPrompt,
    promptConfig,
    setPromptConfig,
    guardrailConfig,
    setGuardrailConfig,
    savingSettings,
    settingsFeedback,
    hasUnsavedChanges,
    isReindexOpen,
    setIsReindexOpen,
    embeddingModels,
    loadingModels,
    reindexModelId,
    setReindexModelId,
    reindexDim,
    setReindexDim,
    reindexConnId,
    setReindexConnId,
    reindexStrategy,
    setReindexStrategy,
    reindexChunkSize,
    setReindexChunkSize,
    reindexChunkOverlap,
    setReindexChunkOverlap,
    reindexReparseMode,
    setReindexReparseMode,
    reindexingBusy,
    reindexError,
    setReindexError,
    isDeleteKbOpen,
    setIsDeleteKbOpen,
    deleteKbConfirm,
    setDeleteKbConfirm,
    deletingKb,
    loadDocuments,
    loadEmbeddingCatalog,
    handleUploadFiles,
    handleDeleteDocument,
    handleRunTestRetrieval,
    handleSaveSettings,
    handleSaveAndTestInPlayground,
    handleTriggerReindex,
    handleDeleteKb,
  };
}
