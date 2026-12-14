"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useWorkspace } from "@/context/workspace-context";
import { apiFetch } from "@/lib/api-client";
import {
  DEFAULT_UPLOAD_BATCH_SIZE,
  partitionFilesIntoBatches,
  summarizeBatchResults,
  type UploadProgressState,
} from "@/lib/upload-batch";
import {
  DEFAULT_CHUNKING_CONFIG,
  normalizeChunkingConfig,
} from "@/lib/chunking-config";
import {
  MAX_SYSTEM_PROMPT_CHARS,
  MIN_SYSTEM_PROMPT_CHARS,
} from "@/lib/kb-prompt-templates";
import {
  DEFAULT_PROCESSING_CONFIG,
  normalizeProcessingConfig,
} from "@/lib/processing-config";
import {
  DEFAULT_COMPANION_GRAPH_CONFIG,
  DEFAULT_EXACT_MATCH_CONFIG,
  DEFAULT_QUERY_REWRITE_CONFIG,
  DEFAULT_SEMANTIC_CACHE_CONFIG,
  normalizeCompanionGraphConfig,
  normalizeExactMatchConfig,
  normalizeLexicalQueryMode,
  normalizeNeighborWindow,
  normalizeQueryRewriteConfig,
  normalizeSemanticCacheConfig,
  parseCompanionEdgesForSave,
  parseMetadataFilterToUiState,
  resolveMetadataFilterForSave,
  type MetadataFilterRowDraft,
} from "@/lib/retrieval-config";
import type {
  BulkDocumentActionResponse,
  BulkDocumentActionType,
  ChunkPatchRequest,
  ChunkRole,
  ChunkSizeWarning,
  ChunkingStrategy,
  CompanionGraphConfig,
  ConfigInheritanceMode,
  ConfigInheritanceSection,
  DocumentChunk,
  DocumentMetadataPatch,
  EmbeddingModel,
  ExactMatchConfig,
  FreshnessStatus,
  GuardrailConfig,
  KBDocument,
  KbChunkingConfig,
  KbConfigInheritance,
  KbContentProfile,
  KbProcessingConfig,
  KnowledgeBase,
  LexicalQueryMode,
  LLMConnection,
  PlatformGuardrailLimits,
  PromptConfig,
  QueryRewriteConfig,
  ReparseMode,
  RerankerType,
  RetrieveResponse,
  RetrievedChunk,
  SemanticCacheConfig,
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
const VALID_STUDIO_TABS = new Set([
  "documents",
  "profiles",
  "chunks",
  "prompt",
  "guardrails",
  "retrieval",
  "indexing",
  "eval",
]);

const DEFAULT_CONFIG_INHERITANCE: KbConfigInheritance = {
  llm: "override",
  prompt: "override",
  retrieval: "override",
  generation: "override",
  guardrails: "override",
  processing: "override",
};

/**
 * State container and data orchestrator for Knowledge Base Studio.
 */
export function useKbStudio(kbId: string) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { activeWorkspace, activeWorkspaceId, activeRole, canEdit, canAdmin, refreshKbs } =
    useWorkspace();

  const urlTabParam = searchParams.get("tab")?.trim() || "";
  const [tabState, setTabState] = useState<{ urlParam: string; tab: string }>(() => ({
    urlParam: urlTabParam,
    tab: VALID_STUDIO_TABS.has(urlTabParam) ? urlTabParam : "documents",
  }));
  const activeTab =
    tabState.urlParam === urlTabParam
      ? tabState.tab
      : VALID_STUDIO_TABS.has(urlTabParam)
        ? urlTabParam
        : tabState.tab;
  const setActiveTab = useCallback(
    (nextTab: string) => {
      setTabState({ urlParam: urlTabParam, tab: nextTab });
    },
    [urlTabParam]
  );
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
  const [freshnessFilter, setFreshnessFilter] = useState<"all" | FreshnessStatus>("all");
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>([]);
  const [editingMetaDoc, setEditingMetaDoc] = useState<KBDocument | null>(null);
  const [savingDocMeta, setSavingDocMeta] = useState(false);
  const [bulkActionBusy, setBulkActionBusy] = useState(false);
  const [patchingChunkId, setPatchingChunkId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<UploadProgressState | null>(null);
  const [uploadFeedback, setUploadFeedback] = useState<{
    type: "success" | "error" | "info";
    message: string;
  } | null>(null);
  const [isDragActive, setIsDragActive] = useState(false);
  const [replaceDuplicates, setReplaceDuplicates] = useState(false);
  const [uploadProfileRef, setUploadProfileRef] = useState<string>("");
  const [profiles, setProfiles] = useState<KbContentProfile[]>([]);
  const [loadingProfiles, setLoadingProfiles] = useState(false);
  const [metadataTags, setMetadataTags] = useState<Array<{ key: string; value: string }>>([]);
  const [expandedWarningDocId, setExpandedWarningDocId] = useState<string | null>(null);
  const [previewDoc, setPreviewDoc] = useState<KBDocument | null>(null);
  const [deletingDoc, setDeletingDoc] = useState<KBDocument | null>(null);
  const [deletingDocBusy, setDeletingDocBusy] = useState(false);

  const [inspectDocId, setInspectDocId] = useState<string>("");
  const [chunkSearch, setChunkSearch] = useState("");
  const [debouncedChunkSearch, setDebouncedChunkSearch] = useState("");
  const [chunkRoleFilter, setChunkRoleFilter] = useState<"" | ChunkRole>("");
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
  const [queryRewriteConfig, setQueryRewriteConfig] = useState<QueryRewriteConfig>(
    DEFAULT_QUERY_REWRITE_CONFIG
  );
  const [semanticCacheConfig, setSemanticCacheConfig] = useState<SemanticCacheConfig>(
    DEFAULT_SEMANTIC_CACHE_CONFIG
  );
  const [neighborWindow, setNeighborWindow] = useState<0 | 1 | 2>(0);
  const [mmrEnabled, setMmrEnabled] = useState(false);
  const [mmrLambda, setMmrLambda] = useState(0.7);
  const [excludeExpiredDocuments, setExcludeExpiredDocuments] = useState(true);
  const [defaultFilterMode, setDefaultFilterMode] = useState<"builder" | "json">("builder");
  const [defaultFilterPairs, setDefaultFilterPairs] = useState<MetadataFilterRowDraft[]>([]);
  const [defaultFilterJson, setDefaultFilterJson] = useState("");
  const [lexicalQueryMode, setLexicalQueryMode] = useState<LexicalQueryMode>("websearch");
  const [exactMatchConfig, setExactMatchConfig] = useState<ExactMatchConfig>(
    DEFAULT_EXACT_MATCH_CONFIG
  );
  const [companionGraphConfig, setCompanionGraphConfig] = useState<CompanionGraphConfig>(
    DEFAULT_COMPANION_GRAPH_CONFIG
  );
  const [companionEdgesJson, setCompanionEdgesJson] = useState("");
  const [temperature, setTemperature] = useState(0.2);
  const [maxOutputTokens, setMaxOutputTokens] = useState(2048);
  const [topP, setTopP] = useState(1.0);
  const [memoryEnabled, setMemoryEnabled] = useState(true);
  const [memoryMaxTurns, setMemoryMaxTurns] = useState(10);
  const [chunkStrategy, setChunkStrategy] = useState<ChunkingStrategy>("recursive");
  const [chunkSize, setChunkSize] = useState(512);
  const [chunkOverlap, setChunkOverlap] = useState(64);
  const [chunkingConfig, setChunkingConfig] = useState<KbChunkingConfig>(DEFAULT_CHUNKING_CONFIG);
  const [systemPrompt, setSystemPrompt] = useState("");
  const [promptConfig, setPromptConfig] = useState<PromptConfig>(DEFAULT_PROMPT_CONFIG_STATE);
  const [guardrailConfig, setGuardrailConfig] = useState<GuardrailConfig>(
    DEFAULT_GUARDRAIL_CONFIG_STATE
  );
  const [processingConfig, setProcessingConfig] = useState<KbProcessingConfig>(
    DEFAULT_PROCESSING_CONFIG
  );
  const [configInheritance, setConfigInheritance] = useState<KbConfigInheritance>(
    DEFAULT_CONFIG_INHERITANCE
  );
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsFeedback, setSettingsFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);
  const [savingProcessing, setSavingProcessing] = useState(false);
  const [processingFeedback, setProcessingFeedback] = useState<{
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
    setQueryRewriteConfig(normalizeQueryRewriteConfig(loaded.retrieval_config?.query_rewrite));
    setSemanticCacheConfig(normalizeSemanticCacheConfig(loaded.retrieval_config?.semantic_cache));
    setNeighborWindow(normalizeNeighborWindow(loaded.retrieval_config?.neighbor_window));
    setMmrEnabled(Boolean(loaded.retrieval_config?.mmr_enabled ?? false));
    setMmrLambda(Number(loaded.retrieval_config?.mmr_lambda ?? 0.7));
    setExcludeExpiredDocuments(
      loaded.retrieval_config?.exclude_expired_documents !== false
    );
    const parsedFilter = parseMetadataFilterToUiState(
      loaded.retrieval_config?.default_metadata_filter
    );
    setDefaultFilterMode(parsedFilter.mode);
    setDefaultFilterPairs(parsedFilter.rows);
    setDefaultFilterJson(parsedFilter.jsonText);
    setLexicalQueryMode(normalizeLexicalQueryMode(loaded.retrieval_config?.lexical_query_mode));
    const normExact = normalizeExactMatchConfig(loaded.retrieval_config?.exact_match);
    setExactMatchConfig(normExact);
    const normCompanion = normalizeCompanionGraphConfig(
      loaded.retrieval_config?.companion_graph
    );
    setCompanionGraphConfig(normCompanion);
    setCompanionEdgesJson(
      Object.keys(normCompanion.edges).length > 0
        ? JSON.stringify(normCompanion.edges, null, 2)
        : ""
    );
    setTemperature(loaded.generation_config?.temperature ?? 0.2);
    setMaxOutputTokens(loaded.generation_config?.max_tokens ?? 2048);
    setTopP(loaded.generation_config?.top_p ?? 1.0);
    setMemoryEnabled(loaded.generation_config?.memory_enabled ?? true);
    setMemoryMaxTurns(loaded.generation_config?.memory_max_turns ?? 10);
    setChunkStrategy(loaded.chunking_strategy || "recursive");
    setChunkSize(loaded.chunk_size || 512);
    setChunkOverlap(loaded.chunk_overlap ?? 64);
    setChunkingConfig(normalizeChunkingConfig(loaded.chunking_config));
    setSystemPrompt(loaded.system_prompt || "");
    setProcessingConfig(normalizeProcessingConfig(loaded.processing_config));
    setConfigInheritance({
      ...DEFAULT_CONFIG_INHERITANCE,
      ...(loaded.config_inheritance || {}),
    });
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

  const loadProfiles = useCallback(async () => {
    if (!activeWorkspaceId || !kbId) return;
    setLoadingProfiles(true);
    try {
      const res = await apiFetch<{ profiles: KbContentProfile[] }>(
        `/api/kbs/${encodeURIComponent(kbId)}/profiles`,
        { workspaceId: activeWorkspaceId }
      );
      setProfiles(Array.isArray(res?.profiles) ? res.profiles : []);
    } catch {
      setProfiles([]);
    } finally {
      setLoadingProfiles(false);
    }
  }, [activeWorkspaceId, kbId]);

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
        const [kbRes, docRes, llmRes, profRes] = await Promise.all([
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
          apiFetch<{ profiles: KbContentProfile[] }>(
            `/api/kbs/${encodeURIComponent(kbId)}/profiles`,
            { workspaceId: activeWorkspaceId }
          ).catch(() => ({ profiles: [] })),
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
        setProfiles(Array.isArray(profRes?.profiles) ? profRes.profiles : []);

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

  const inProgressDocCount = useMemo(
    () => documents.filter((d) => IN_PROGRESS_STATUSES.has(d.status)).length,
    [documents]
  );

  const hasActiveIngestion = useMemo(
    () =>
      kb?.status === "reindexing" ||
      (kb?.processing_document_count ?? 0) > 0 ||
      inProgressDocCount > 0,
    [kb?.status, kb?.processing_document_count, inProgressDocCount]
  );

  const prevHasActiveIngestionRef = useRef(false);
  useEffect(() => {
    if (prevHasActiveIngestionRef.current && !hasActiveIngestion) {
      void refreshKbs();
    }
    prevHasActiveIngestionRef.current = hasActiveIngestion;
  }, [hasActiveIngestion, refreshKbs]);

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
        if (chunkRoleFilter) {
          qs.set("chunk_role", chunkRoleFilter);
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
  }, [activeTab, activeWorkspaceId, kbId, inspectDocId, chunkPage, debouncedChunkSearch, chunkRoleFilter]);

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
        if (uploadProfileRef) {
          form.append("profile", uploadProfileRef);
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

  const toggleSelectDoc = useCallback((docId: string) => {
    setSelectedDocIds((prev) =>
      prev.includes(docId) ? prev.filter((id) => id !== docId) : [...prev, docId]
    );
  }, []);

  const clearSelectedDocs = useCallback(() => {
    setSelectedDocIds([]);
  }, []);

  const toggleSelectAllFiltered = useCallback((filteredIds: string[]) => {
    setSelectedDocIds((prev) => {
      if (filteredIds.length === 0) return [];
      const prevSet = new Set(prev);
      const allSelected = filteredIds.every((id) => prevSet.has(id));
      if (allSelected) {
        return prev.filter((id) => !filteredIds.includes(id));
      }
      const next = new Set(prev);
      for (const id of filteredIds) next.add(id);
      return Array.from(next);
    });
  }, []);

  const handleUpdateDocumentMetadata = useCallback(
    async (docId: string, patch: DocumentMetadataPatch) => {
      if (!activeWorkspaceId || !kbId) return;
      setSavingDocMeta(true);
      try {
        const res = await apiFetch<{ document: KBDocument }>(
          `/api/kbs/${encodeURIComponent(kbId)}/documents/${encodeURIComponent(docId)}/metadata`,
          {
            method: "PATCH",
            workspaceId: activeWorkspaceId,
            json: patch,
          }
        );
        if (res?.document) {
          setDocuments((prev) => prev.map((d) => (d.id === docId ? res.document : d)));
        }
        setEditingMetaDoc(null);
        setUploadFeedback({
          type: "success",
          message: `Updated metadata & lifecycle for ${res?.document?.filename || "document"}.`,
        });
        await loadDocuments(true);
      } finally {
        setSavingDocMeta(false);
      }
    },
    [activeWorkspaceId, kbId, loadDocuments]
  );

  const handleBulkDocumentAction = useCallback(
    async (action: BulkDocumentActionType, tags?: Record<string, unknown>) => {
      if (!activeWorkspaceId || !kbId || selectedDocIds.length === 0) return;
      setBulkActionBusy(true);
      try {
        const res = await apiFetch<BulkDocumentActionResponse>(
          `/api/kbs/${encodeURIComponent(kbId)}/documents/bulk`,
          {
            method: "POST",
            workspaceId: activeWorkspaceId,
            json: {
              document_ids: selectedDocIds,
              action,
              ...(tags ? { tags } : {}),
            },
          }
        );
        setSelectedDocIds([]);
        setUploadFeedback({
          type: "success",
          message: `Bulk '${res.action}' completed (${res.affected_count} document(s) updated).`,
        });
        await Promise.all([loadDocuments(false), loadKb(true), refreshKbs()]);
      } catch (err) {
        setUploadFeedback({
          type: "error",
          message: err instanceof Error ? err.message : "Bulk document operation failed.",
        });
      } finally {
        setBulkActionBusy(false);
      }
    },
    [activeWorkspaceId, kbId, selectedDocIds, loadDocuments, loadKb, refreshKbs]
  );

  const handlePatchChunk = useCallback(
    async (docId: string, chunkId: string, patch: ChunkPatchRequest) => {
      if (!activeWorkspaceId || !kbId) return;
      setPatchingChunkId(chunkId);
      try {
        const res = await apiFetch<{ chunk: DocumentChunk }>(
          `/api/kbs/${encodeURIComponent(kbId)}/documents/${encodeURIComponent(
            docId
          )}/chunks/${encodeURIComponent(chunkId)}`,
          {
            method: "PATCH",
            workspaceId: activeWorkspaceId,
            json: patch,
          }
        );
        if (res?.chunk) {
          setChunks((prev) => prev.map((c) => (c.chunk_id === chunkId ? res.chunk : c)));
        }
      } finally {
        setPatchingChunkId(null);
      }
    },
    [activeWorkspaceId, kbId]
  );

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

  const saveKbPatch = async (
    payload: Record<string, unknown>,
    successMessage: string
  ): Promise<boolean> => {
    if (!activeWorkspaceId || !kb || !canEdit) return false;
    setSavingSettings(true);
    setSettingsFeedback(null);
    try {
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
      setSettingsFeedback({ type: "success", message: successMessage });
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

  const handleSaveRetrievalAndLlm = async (): Promise<boolean> => {
    if (!kb) return false;
    const resolvedFilter = resolveMetadataFilterForSave(
      defaultFilterMode,
      defaultFilterPairs,
      defaultFilterJson
    );
    const resolvedCompanionEdges = companionGraphConfig.enabled
      ? parseCompanionEdgesForSave(companionEdgesJson)
      : companionGraphConfig.edges;

    return saveKbPatch(
      {
        name: editName.trim(),
        description: editDesc.trim(),
        default_llm_connection_id: defaultLlmId || null,
        fallback_llm_connection_id: fallbackLlmId || null,
        retrieval_config: {
          top_k: topK,
          vector_weight: vectorWeight,
          fts_weight: ftsWeight,
          rrf_k: rrfK,
          min_similarity: minSimilarity,
          reranker,
          query_rewrite: queryRewriteConfig,
          semantic_cache: semanticCacheConfig,
          neighbor_window: neighborWindow,
          mmr_enabled: mmrEnabled,
          mmr_lambda: mmrLambda,
          exclude_expired_documents: excludeExpiredDocuments,
          lexical_query_mode: lexicalQueryMode,
          exact_match: exactMatchConfig,
          companion_graph: {
            ...companionGraphConfig,
            edges: resolvedCompanionEdges,
          },
          default_metadata_filter: resolvedFilter,
        },
        generation_config: {
          temperature,
          max_tokens: maxOutputTokens,
          top_p: topP,
          memory_enabled: memoryEnabled,
          memory_max_turns: memoryMaxTurns,
        },
      },
      "Retrieval & LLM configuration saved."
    );
  };

  const handleSavePromptAndPersona = async (): Promise<boolean> => {
    const trimmedPrompt = systemPrompt.trim();
    if (
      trimmedPrompt.length < MIN_SYSTEM_PROMPT_CHARS ||
      trimmedPrompt.length > MAX_SYSTEM_PROMPT_CHARS
    ) {
      setSettingsFeedback({
        type: "error",
        message: `System prompt must be between ${MIN_SYSTEM_PROMPT_CHARS} and ${MAX_SYSTEM_PROMPT_CHARS.toLocaleString()} characters.`,
      });
      return false;
    }
    return saveKbPatch(
      {
        system_prompt: trimmedPrompt,
        prompt_config: {
          ...promptConfig,
          assistant_name: promptConfig.assistant_name.trim() || "Knowledge Assistant",
          company_name: promptConfig.company_name.trim(),
          disclaimer_text: promptConfig.disclaimer_text.trim(),
        },
      },
      "Prompt & Persona settings saved."
    );
  };

  const handleSaveGuardrails = async (): Promise<boolean> =>
    saveKbPatch(
      {
        retrieval_config: { nli_grounding_enabled: nliEnabled },
        guardrail_config: {
          ...guardrailConfig,
          fallback_message:
            guardrailConfig.fallback_message.trim() ||
            DEFAULT_GUARDRAIL_CONFIG_STATE.fallback_message,
          blocked_topic_response:
            guardrailConfig.blocked_topic_response.trim() ||
            DEFAULT_GUARDRAIL_CONFIG_STATE.blocked_topic_response,
        },
      },
      "Guardrails & Safety settings saved."
    );

  const handleSaveChunking = async (): Promise<boolean> => {
    if (!kb || kb.status === "reindexing") return false;
    return saveKbPatch(
      {
        chunking_strategy: chunkStrategy,
        chunk_size: chunkSize,
        chunk_overlap: chunkOverlap,
        chunking_config: chunkingConfig,
      },
      "Chunking settings saved."
    );
  };

  const handleToggleSectionInheritance = async (
    section: ConfigInheritanceSection,
    nextMode: ConfigInheritanceMode
  ): Promise<boolean> =>
    saveKbPatch(
      { config_inheritance: { [section]: nextMode } },
      `${section} set to ${nextMode === "inherit" ? "inherit workspace defaults" : "custom KB override"}.`
    );

  const handleCreateProfile = async (payload: Record<string, unknown>): Promise<boolean> => {
    if (!activeWorkspaceId || !kbId || !canEdit) return false;
    await apiFetch(`/api/kbs/${encodeURIComponent(kbId)}/profiles`, {
      method: "POST",
      workspaceId: activeWorkspaceId,
      json: payload,
    });
    await Promise.all([loadProfiles(), loadKb(true)]);
    return true;
  };

  const handleUpdateProfile = async (
    profileId: string,
    payload: Record<string, unknown>
  ): Promise<boolean> => {
    if (!activeWorkspaceId || !kbId || !canEdit) return false;
    await apiFetch(
      `/api/kbs/${encodeURIComponent(kbId)}/profiles/${encodeURIComponent(profileId)}`,
      {
        method: "PATCH",
        workspaceId: activeWorkspaceId,
        json: payload,
      }
    );
    await Promise.all([loadProfiles(), loadKb(true)]);
    return true;
  };

  const handleDeleteProfile = async (profileId: string): Promise<boolean> => {
    if (!activeWorkspaceId || !kbId || !canEdit) return false;
    await apiFetch(
      `/api/kbs/${encodeURIComponent(kbId)}/profiles/${encodeURIComponent(profileId)}`,
      {
        method: "DELETE",
        workspaceId: activeWorkspaceId,
      }
    );
    await Promise.all([loadProfiles(), loadDocuments(true), loadKb(true)]);
    return true;
  };

  const handleSaveSettings = handleSaveRetrievalAndLlm;

  const handleSaveAndTestInPlayground = async () => {
    const saved = await handleSavePromptAndPersona();
    if (saved && kb) {
      router.push(`/playground?kb=${encodeURIComponent(kb.id)}`);
    }
  };

  const handleSaveProcessingConfig = async (): Promise<boolean> => {
    if (!activeWorkspaceId || !kb || !canEdit) return false;
    setSavingProcessing(true);
    setProcessingFeedback(null);
    try {
      const res = await apiFetch<{
        knowledge_base: KnowledgeBase;
        warnings: ChunkSizeWarning[];
      }>(`/api/kbs/${encodeURIComponent(kbId)}`, {
        method: "PATCH",
        workspaceId: activeWorkspaceId,
        json: {
          processing_config: processingConfig,
        },
      });
      setKb(res.knowledge_base);
      setKbWarnings(res.warnings || []);
      setProcessingConfig(
        normalizeProcessingConfig(res.knowledge_base.processing_config)
      );
      setProcessingFeedback({
        type: "success",
        message: "Data processing configuration saved.",
      });
      await refreshKbs();
      return true;
    } catch (err) {
      setProcessingFeedback({
        type: "error",
        message:
          err instanceof Error ? err.message : "Failed to save data processing config.",
      });
      return false;
    } finally {
      setSavingProcessing(false);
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
          chunking_config: chunkingConfig,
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

  const freshnessCounts = useMemo(() => {
    const counts: Record<"all" | FreshnessStatus, number> = {
      all: documents.length,
      active: 0,
      expiring_soon: 0,
      expired: 0,
      archived: 0,
    };
    for (const d of documents) {
      const f =
        d.freshness_status || (d.lifecycle_status === "archived" ? "archived" : "active");
      counts[f] = (counts[f] || 0) + 1;
    }
    return counts;
  }, [documents]);

  const filteredDocuments = useMemo(() => {
    const q = docSearch.trim().toLowerCase();
    return documents.filter((d) => {
      if (q && !d.filename.toLowerCase().includes(q)) return false;
      if (freshnessFilter !== "all") {
        const f =
          d.freshness_status || (d.lifecycle_status === "archived" ? "archived" : "active");
        if (f !== freshnessFilter) return false;
      }
      return true;
    });
  }, [documents, docSearch, freshnessFilter]);

  const totalChunkPages = Math.max(1, Math.ceil(chunkTotal / 20));

  const hasUnsavedChanges = useMemo(() => {
    if (!kb) return false;
    const savedFilter = kb.retrieval_config?.default_metadata_filter || null;
    let normalizedCurrentFilter: Record<string, unknown> | null = null;
    let filterParseDirty = false;
    try {
      normalizedCurrentFilter = resolveMetadataFilterForSave(
        defaultFilterMode,
        defaultFilterPairs,
        defaultFilterJson
      );
    } catch {
      filterParseDirty = true;
    }

    const savedCompanion = normalizeCompanionGraphConfig(kb.retrieval_config?.companion_graph);
    const savedCompanionEdgesJson =
      Object.keys(savedCompanion.edges).length > 0
        ? JSON.stringify(savedCompanion.edges, null, 2)
        : "";

    return (
      filterParseDirty ||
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
      lexicalQueryMode !== normalizeLexicalQueryMode(kb.retrieval_config?.lexical_query_mode) ||
      JSON.stringify(exactMatchConfig) !==
        JSON.stringify(normalizeExactMatchConfig(kb.retrieval_config?.exact_match)) ||
      companionGraphConfig.enabled !== savedCompanion.enabled ||
      companionGraphConfig.link_metadata_key !== savedCompanion.link_metadata_key ||
      companionGraphConfig.seed_top_n !== savedCompanion.seed_top_n ||
      companionGraphConfig.max_companions !== savedCompanion.max_companions ||
      JSON.stringify(companionGraphConfig.id_metadata_keys) !==
        JSON.stringify(savedCompanion.id_metadata_keys) ||
      companionEdgesJson !== savedCompanionEdgesJson ||
      JSON.stringify(queryRewriteConfig) !==
        JSON.stringify(normalizeQueryRewriteConfig(kb.retrieval_config?.query_rewrite)) ||
      JSON.stringify(semanticCacheConfig) !==
        JSON.stringify(normalizeSemanticCacheConfig(kb.retrieval_config?.semantic_cache)) ||
      neighborWindow !== normalizeNeighborWindow(kb.retrieval_config?.neighbor_window) ||
      mmrEnabled !== Boolean(kb.retrieval_config?.mmr_enabled ?? false) ||
      mmrLambda !== Number(kb.retrieval_config?.mmr_lambda ?? 0.7) ||
      excludeExpiredDocuments !==
        (kb.retrieval_config?.exclude_expired_documents !== false) ||
      JSON.stringify(normalizedCurrentFilter) !== JSON.stringify(savedFilter) ||
      temperature !== (kb.generation_config?.temperature ?? 0.2) ||
      maxOutputTokens !== (kb.generation_config?.max_tokens ?? 2048) ||
      topP !== (kb.generation_config?.top_p ?? 1.0) ||
      memoryEnabled !== (kb.generation_config?.memory_enabled ?? true) ||
      memoryMaxTurns !== (kb.generation_config?.memory_max_turns ?? 10) ||
      chunkStrategy !== (kb.chunking_strategy || "recursive") ||
      chunkSize !== (kb.chunk_size || 512) ||
      chunkOverlap !== (kb.chunk_overlap ?? 64) ||
      JSON.stringify(chunkingConfig) !==
        JSON.stringify(normalizeChunkingConfig(kb.chunking_config)) ||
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
        }) ||
      JSON.stringify(processingConfig) !==
        JSON.stringify(normalizeProcessingConfig(kb.processing_config))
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
    queryRewriteConfig,
    semanticCacheConfig,
    neighborWindow,
    mmrEnabled,
    mmrLambda,
    excludeExpiredDocuments,
    defaultFilterMode,
    defaultFilterPairs,
    defaultFilterJson,
    lexicalQueryMode,
    exactMatchConfig,
    companionGraphConfig,
    companionEdgesJson,
    temperature,
    maxOutputTokens,
    topP,
    memoryEnabled,
    memoryMaxTurns,
    chunkStrategy,
    chunkSize,
    chunkOverlap,
    chunkingConfig,
    promptConfig,
    guardrailConfig,
    processingConfig,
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
    freshnessCounts,
    freshnessFilter,
    setFreshnessFilter,
    selectedDocIds,
    toggleSelectDoc,
    clearSelectedDocs,
    toggleSelectAllFiltered,
    editingMetaDoc,
    setEditingMetaDoc,
    savingDocMeta,
    bulkActionBusy,
    patchingChunkId,
    loadingDocs,
    inProgressDocCount,
    hasActiveIngestion,
    docSearch,
    setDocSearch,
    uploading,
    uploadProgress,
    uploadFeedback,
    isDragActive,
    setIsDragActive,
    replaceDuplicates,
    setReplaceDuplicates,
    uploadProfileRef,
    setUploadProfileRef,
    profiles,
    loadingProfiles,
    loadProfiles,
    handleCreateProfile,
    handleUpdateProfile,
    handleDeleteProfile,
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
    chunkRoleFilter,
    setChunkRoleFilter,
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
    queryRewriteConfig,
    setQueryRewriteConfig,
    semanticCacheConfig,
    setSemanticCacheConfig,
    neighborWindow,
    setNeighborWindow,
    mmrEnabled,
    setMmrEnabled,
    mmrLambda,
    setMmrLambda,
    excludeExpiredDocuments,
    setExcludeExpiredDocuments,
    defaultFilterMode,
    setDefaultFilterMode,
    defaultFilterPairs,
    setDefaultFilterPairs,
    defaultFilterJson,
    setDefaultFilterJson,
    lexicalQueryMode,
    setLexicalQueryMode,
    exactMatchConfig,
    setExactMatchConfig,
    companionGraphConfig,
    setCompanionGraphConfig,
    companionEdgesJson,
    setCompanionEdgesJson,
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
    chunkingConfig,
    setChunkingConfig,
    systemPrompt,
    setSystemPrompt,
    promptConfig,
    setPromptConfig,
    guardrailConfig,
    setGuardrailConfig,
    processingConfig,
    setProcessingConfig,
    configInheritance,
    handleToggleSectionInheritance,
    savingSettings,
    settingsFeedback,
    savingProcessing,
    processingFeedback,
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
    handleUpdateDocumentMetadata,
    handleBulkDocumentAction,
    handlePatchChunk,
    handleRunTestRetrieval,
    handleSaveSettings,
    handleSaveRetrievalAndLlm,
    handleSavePromptAndPersona,
    handleSaveGuardrails,
    handleSaveChunking,
    handleSaveAndTestInPlayground,
    handleSaveProcessingConfig,
    handleTriggerReindex,
    handleDeleteKb,
  };
}
