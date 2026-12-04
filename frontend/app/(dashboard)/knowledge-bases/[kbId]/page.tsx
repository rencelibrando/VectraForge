"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  Cpu,
  Eye,
  FileText,
  Layers,
  Loader2,
  MessageSquare,
  Plus,
  RefreshCw,
  Save,
  Search,
  Settings2,
  ShieldCheck,
  Sliders,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useWorkspace } from "@/context/workspace-context";
import { apiFetch } from "@/lib/api-client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  DEFAULT_UPLOAD_BATCH_SIZE,
  partitionFilesIntoBatches,
  summarizeBatchResults,
  type UploadProgressState,
} from "@/lib/upload-batch";
import { formatSimilarityPercent } from "@/lib/citation-utils";

const DocumentPreview = dynamic(
  () => import("@/components/document-preview").then((mod) => mod.DocumentPreview),
  {
    ssr: false,
    loading: () => (
      <div className="h-full flex items-center justify-center text-xs text-muted-foreground gap-2">
        <Loader2 className="w-4 h-4 animate-spin text-primary" />
        Loading document preview...
      </div>
    ),
  }
);

const EmbeddingModelPicker = dynamic(
  () =>
    import("@/components/knowledge-bases/embedding-model-picker").then(
      (mod) => mod.EmbeddingModelPicker
    ),
  {
    ssr: false,
    loading: () => (
      <div className="py-8 flex items-center justify-center text-xs text-muted-foreground gap-2">
        <Loader2 className="w-4 h-4 animate-spin text-primary" />
        Loading embedding catalog...
      </div>
    ),
  }
);

const GuardrailsSafetyTab = dynamic(
  () =>
    import("@/components/knowledge-bases/guardrails-safety-tab").then(
      (mod) => mod.GuardrailsSafetyTab
    ),
  {
    ssr: false,
    loading: () => (
      <div className="py-10 flex items-center justify-center text-xs text-muted-foreground gap-2">
        <Loader2 className="w-4 h-4 animate-spin text-primary" />
        Loading guardrails editor...
      </div>
    ),
  }
);

const PromptPersonaTab = dynamic(
  () =>
    import("@/components/knowledge-bases/prompt-persona-tab").then(
      (mod) => mod.PromptPersonaTab
    ),
  {
    ssr: false,
    loading: () => (
      <div className="py-10 flex items-center justify-center text-xs text-muted-foreground gap-2">
        <Loader2 className="w-4 h-4 animate-spin text-primary" />
        Loading prompt editor...
      </div>
    ),
  }
);

const IngestionGuardrailsCard = dynamic(
  () =>
    import("@/components/knowledge-bases/ingestion-guardrails-card").then(
      (mod) => mod.IngestionGuardrailsCard
    ),
  { ssr: false }
);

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

const ACCEPTED_FILE_EXTENSIONS =
  ".pdf,.docx,.txt,.md,.csv,.xlsx,.pptx,.html,.json,.png,.jpg,.jpeg";

const IN_PROGRESS_STATUSES = new Set([
  "queued",
  "extracting",
  "chunking",
  "embedding",
]);

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / Math.pow(1024, idx);
  return `${val >= 10 || idx === 0 ? Math.round(val) : val.toFixed(1)} ${units[idx]}`;
}

function StatusBadge({ status, progress }: { status: string; progress: number }) {
  if (status === "ready") {
    return (
      <Badge
        variant="secondary"
        className="bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20 text-[11px]"
      >
        <CheckCircle2 className="w-3 h-3 mr-1" />
        Ready
      </Badge>
    );
  }
  if (status === "error") {
    return (
      <Badge variant="destructive" className="text-[11px]">
        <AlertTriangle className="w-3 h-3 mr-1" />
        Error
      </Badge>
    );
  }
  return (
    <Badge
      variant="outline"
      className="bg-blue-500/10 text-blue-700 dark:text-blue-300 border-blue-500/30 text-[11px] capitalize"
    >
      <Loader2 className="w-3 h-3 mr-1 animate-spin" />
      {status} ({progress}%)
    </Badge>
  );
}

export default function KnowledgeBaseDetailPage() {
  const params = useParams<{ kbId: string }>();
  const kbId = String(params?.kbId || "");
  const router = useRouter();
  const { activeWorkspace, activeWorkspaceId, canEdit, canAdmin, refreshKbs } = useWorkspace();

  const [activeTab, setActiveTab] = useState<string>("documents");
  const [kb, setKb] = useState<KnowledgeBase | null>(null);
  const [kbWarnings, setKbWarnings] = useState<ChunkSizeWarning[]>([]);
  const [platformGuardrailLimits, setPlatformGuardrailLimits] = useState<PlatformGuardrailLimits>(
    DEFAULT_PLATFORM_GUARDRAIL_LIMITS
  );
  const [loadingKb, setLoadingKb] = useState(true);
  const [kbError, setKbError] = useState<string | null>(null);

  // Documents tab state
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
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Chunk Inspector state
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

  // Retrieval / LLM / Prompt / Guardrails settings state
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

  // Re-index modal state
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

  // Delete KB modal state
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
        }>(`/api/kbs/${encodeURIComponent(kbId)}`, {
          workspaceId: activeWorkspaceId,
        });
        setKb(res.knowledge_base);
        setKbWarnings(res.warnings || []);
        if (res.platform_guardrail_limits) {
          setPlatformGuardrailLimits(res.platform_guardrail_limits);
        }
        if (!silent) {
          hydrateFormsFromKb(res.knowledge_base);
        }
      } catch (err) {
        setKbError(
          err instanceof Error ? err.message : "Failed to load Knowledge Base."
        );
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

  useEffect(() => {
    if (!activeWorkspaceId || !kbId) return;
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
          setKbError(
            err instanceof Error ? err.message : "Failed to load Knowledge Base."
          );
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
  }, [activeWorkspaceId, kbId, hydrateFormsFromKb]);

  // Visibility-aware polling with in-flight guard and backoff during active ingestion/re-indexing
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

  // Debounce chunk inspector search input by 300ms to prevent per-keystroke queries
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedChunkSearch(chunkSearch.trim());
    }, 300);
    return () => clearTimeout(timer);
  }, [chunkSearch]);

  // Chunk Inspector loader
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

    // Client-side early guard for legacy .doc matching server rule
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
      if (fileInputRef.current) fileInputRef.current.value = "";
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

  if (loadingKb && !kb) {
    return (
      <div className="h-full flex items-center justify-center text-muted-foreground gap-2">
        <Loader2 className="w-5 h-5 animate-spin text-primary" />
        <span className="text-sm">Loading Knowledge Base Studio...</span>
      </div>
    );
  }

  if (kbError || !kb) {
    return (
      <div className="h-full flex flex-col items-center justify-center p-6 text-center">
        <AlertTriangle className="w-10 h-10 text-destructive/70 mb-3" />
        <h2 className="text-base font-semibold text-foreground">
          Unable to load Knowledge Base
        </h2>
        <p className="text-xs text-muted-foreground mt-1 max-w-md">
          {kbError || "This Knowledge Base may have been deleted or belongs to another workspace."}
        </p>
        <Link href="/knowledge-bases" className="mt-4">
          <Button variant="outline" size="sm" className="rounded-xl cursor-pointer">
            <ArrowLeft className="w-3.5 h-3.5 mr-1.5" />
            Back to Knowledge Bases
          </Button>
        </Link>
      </div>
    );
  }

  const isReindexing = kb.status === "reindexing";
  const modelMaxTokens = kb.embedding_model_max_tokens || 512;

  return (
    <div className="h-full overflow-y-auto pr-1 space-y-4">
      {/* Studio Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="min-w-0">
          <Link
            href="/knowledge-bases"
            className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground mb-1 transition-colors"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Knowledge Bases
          </Link>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-foreground truncate">
              {kb.name}
            </h1>
            <Badge variant="outline" className="font-mono text-[11px] bg-card">
              <Cpu className="w-3 h-3 mr-1 text-primary" />
              {kb.embedding_model_id} · {kb.embedding_dim}d
            </Badge>
            <Badge variant="secondary" className="font-mono text-[11px]">
              v{kb.active_index_version}
            </Badge>
            {isReindexing ? (
              <Badge className="bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30 text-[11px]">
                <Loader2 className="w-3 h-3 mr-1 animate-spin" />
                Re-indexing {kb.reindex_progress}%
              </Badge>
            ) : (
              <Badge
                variant="secondary"
                className="bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20 text-[11px]"
              >
                Ready
              </Badge>
            )}
            {hasUnsavedChanges && (
              <Badge
                variant="outline"
                className="bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30 text-[11px]"
              >
                Unsaved changes
              </Badge>
            )}
          </div>
          {kb.description && (
            <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
              {kb.description}
            </p>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          <Link href={`/playground?kb=${kb.id}`}>
            <Button size="sm" className="rounded-xl h-9 px-4 cursor-pointer">
              <MessageSquare className="w-3.5 h-3.5 mr-1.5" />
              Open in Playground
            </Button>
          </Link>
          {canEdit && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setDeleteKbConfirm("");
                setIsDeleteKbOpen(true);
              }}
              className="rounded-xl h-9 px-3 text-destructive hover:bg-destructive/10 hover:text-destructive cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </Button>
          )}
        </div>
      </div>

      {/* Live Re-indexing Banner / Last Error / Max Tokens Warnings */}
      {isReindexing && (
        <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-3.5 space-y-2">
          <div className="flex items-center justify-between text-xs font-medium text-amber-800 dark:text-amber-200">
            <span className="flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin" />
              Zero-downtime re-indexing in progress — live queries remain active on v{kb.active_index_version}. Uploads &amp; deletes are temporarily paused.
            </span>
            <span className="font-mono">{kb.reindex_progress}%</span>
          </div>
          <div className="h-1.5 w-full rounded-full bg-amber-500/20 overflow-hidden">
            <div
              className="h-full bg-amber-500 transition-all duration-300"
              style={{ width: `${Math.max(4, kb.reindex_progress)}%` }}
            />
          </div>
        </div>
      )}

      {kb.last_reindex_error && (
        <div className="rounded-xl border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>
            <strong>Last re-index rolled back safely:</strong> {kb.last_reindex_error}
          </span>
        </div>
      )}

      {kbWarnings.length > 0 && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-200 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{kbWarnings[0].message}</span>
        </div>
      )}

      {/* Main 5-Tab Studio */}
      <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-4">
        <TabsList className="w-full sm:w-fit overflow-x-auto">
          <TabsTrigger value="documents">
            <FileText className="w-4 h-4" />
            Documents ({documents.length})
          </TabsTrigger>
          <TabsTrigger value="chunks">
            <Layers className="w-4 h-4" />
            Chunk Inspector ({(kb.chunk_count ?? 0).toLocaleString()})
          </TabsTrigger>
          <TabsTrigger value="prompt">
            <Sparkles className="w-4 h-4" />
            Prompt &amp; Persona
          </TabsTrigger>
          <TabsTrigger value="guardrails">
            <ShieldCheck className="w-4 h-4" />
            Guardrails &amp; Safety
          </TabsTrigger>
          <TabsTrigger value="settings">
            <Sliders className="w-4 h-4" />
            Retrieval, LLM &amp; Re-Index
          </TabsTrigger>
        </TabsList>

        {/* Tab 1: Documents */}
        <TabsContent value="documents" className="space-y-4">
          {/* Drag-and-Drop Multi-File Uploader */}
          {canEdit && (
            <Card className="rounded-2xl border-border/80 bg-card shadow-xs">
              <CardContent className="p-4 sm:p-5 space-y-3">
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    if (!isReindexing) setIsDragActive(true);
                  }}
                  onDragLeave={() => setIsDragActive(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setIsDragActive(false);
                    if (!isReindexing && e.dataTransfer.files?.length) {
                      void handleUploadFiles(e.dataTransfer.files);
                    }
                  }}
                  className={`rounded-2xl border-2 border-dashed p-6 text-center transition-all ${
                    isReindexing
                      ? "border-border/50 bg-muted/20 opacity-60 cursor-not-allowed"
                      : isDragActive
                      ? "border-primary bg-primary/5"
                      : "border-border hover:border-primary/50 bg-muted/15"
                  }`}
                >
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    accept={ACCEPTED_FILE_EXTENSIONS}
                    disabled={uploading || isReindexing}
                    onChange={(e) => {
                      if (e.target.files?.length) {
                        void handleUploadFiles(e.target.files);
                      }
                    }}
                    className="hidden"
                  />
                  <div className="w-10 h-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center mx-auto mb-2.5">
                    {uploading ? (
                      <Loader2 className="w-5 h-5 animate-spin" />
                    ) : (
                      <Upload className="w-5 h-5" />
                    )}
                  </div>
                  <p className="text-sm font-semibold text-foreground">
                    {isReindexing
                      ? "Uploads paused during re-indexing"
                      : uploading && uploadProgress
                      ? uploadProgress.totalBatches > 1
                        ? `Uploading batch ${uploadProgress.currentBatch} of ${uploadProgress.totalBatches} (${uploadProgress.completedFiles}/${uploadProgress.totalFiles} files processed)...`
                        : `Uploading ${uploadProgress.totalFiles} file(s) & enqueueing ingestion jobs...`
                      : uploading
                      ? "Uploading & enqueueing ingestion jobs..."
                      : "Drop files here or click to upload"}
                  </p>
                  <p className="text-xs text-muted-foreground mt-1">
                    Bulk uploads supported (auto-batched, 50 MB max per file): PDF, DOCX, TXT, MD, CSV, XLSX, PPTX, HTML, JSON, PNG, JPG.{" "}
                    <span className="text-amber-700 dark:text-amber-300 font-medium">
                      Legacy .doc is unsupported in v1.
                    </span>
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={uploading || isReindexing}
                    onClick={() => fileInputRef.current?.click()}
                    className="mt-3 rounded-xl h-8 text-xs cursor-pointer"
                  >
                    Select Files
                  </Button>
                </div>

                {/* Optional Metadata Tags & Replace Duplicates Toggle */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        setMetadataTags((prev) => [...prev, { key: "", value: "" }])
                      }
                      className="h-7 px-2.5 text-xs rounded-lg cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5 mr-1" />
                      Add Metadata Tag
                    </Button>
                    {metadataTags.map((tag, idx) => (
                      <div
                        key={idx}
                        className="inline-flex items-center gap-1 rounded-lg border border-border bg-background px-1.5 py-0.5"
                      >
                        <input
                          value={tag.key}
                          onChange={(e) =>
                            setMetadataTags((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, key: e.target.value } : item
                              )
                            )
                          }
                          placeholder="key (e.g. dept)"
                          className="w-24 text-[11px] bg-transparent focus:outline-none px-1"
                        />
                        <span className="text-muted-foreground text-xs">:</span>
                        <input
                          value={tag.value}
                          onChange={(e) =>
                            setMetadataTags((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, value: e.target.value } : item
                              )
                            )
                          }
                          placeholder="value (e.g. HR)"
                          className="w-24 text-[11px] bg-transparent focus:outline-none px-1"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setMetadataTags((prev) => prev.filter((_, i) => i !== idx))
                          }
                          className="text-muted-foreground hover:text-destructive cursor-pointer"
                          aria-label="Remove metadata tag"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    ))}
                  </div>

                  <label className="inline-flex items-center gap-2 text-xs text-muted-foreground cursor-pointer select-none">
                    <Switch
                      checked={replaceDuplicates}
                      onCheckedChange={setReplaceDuplicates}
                      size="sm"
                    />
                    <span>Replace SHA-256 duplicates</span>
                  </label>
                </div>

                {uploadFeedback && (
                  <div
                    className={`rounded-xl px-3 py-2 text-xs border ${
                      uploadFeedback.type === "success"
                        ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300"
                        : uploadFeedback.type === "info"
                        ? "bg-blue-500/10 border-blue-500/30 text-blue-700 dark:text-blue-300"
                        : "bg-destructive/10 border-destructive/30 text-destructive"
                    }`}
                  >
                    {uploadFeedback.message}
                  </div>
                )}
              </CardContent>
            </Card>
          )}

          {/* Documents Table */}
          <Card className="rounded-2xl border-border/80 bg-card shadow-xs">
            <CardHeader className="pb-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <CardTitle className="text-sm font-semibold">
                  Indexed Documents
                </CardTitle>
                <CardDescription className="text-xs">
                  Stored privately in Supabase Storage. Progress updates automatically while the bounded worker processes jobs.
                </CardDescription>
              </div>
              <div className="flex items-center gap-2">
                <div className="relative w-52">
                  <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <Input
                    value={docSearch}
                    onChange={(e) => setDocSearch(e.target.value)}
                    placeholder="Filter filenames..."
                    className="pl-8 h-8 rounded-xl text-xs"
                  />
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void loadDocuments(false)}
                  className="h-8 rounded-xl text-xs cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingDocs ? "animate-spin" : ""}`} />
                </Button>
              </div>
            </CardHeader>

            <CardContent className="p-0">
              {filteredDocuments.length === 0 ? (
                <div className="py-12 text-center text-xs text-muted-foreground px-4">
                  {documents.length === 0
                    ? "No documents uploaded to this Knowledge Base yet."
                    : "No documents match your filter."}
                </div>
              ) : (
                <div className="divide-y divide-border/70 border-t border-border/70">
                  {filteredDocuments.map((doc) => {
                    const warnings = doc.warnings || doc.metadata?.warnings || [];
                    const isProcessing = IN_PROGRESS_STATUSES.has(doc.status);
                    const isWarnOpen = expandedWarningDocId === doc.id;

                    return (
                      <div key={doc.id} className="p-3.5 sm:px-5 space-y-2">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <FileText className="w-4 h-4 text-primary shrink-0" />
                              <span className="text-sm font-medium text-foreground truncate">
                                {doc.filename}
                              </span>
                              <StatusBadge status={doc.status} progress={doc.progress} />
                              {warnings.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedWarningDocId(isWarnOpen ? null : doc.id)
                                  }
                                  className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30 px-2 py-0.5 text-[10px] font-medium cursor-pointer"
                                >
                                  <AlertTriangle className="w-3 h-3" />
                                  {warnings.length} warning{warnings.length > 1 ? "s" : ""}
                                </button>
                              )}
                            </div>

                            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
                              <span>{formatBytes(doc.file_size_bytes)}</span>
                              <span>{doc.chunk_count.toLocaleString()} chunks</span>
                              <span>{doc.token_count.toLocaleString()} tokens</span>
                              <span>
                                Updated {new Date(doc.updated_at).toLocaleString()}
                              </span>
                            </div>

                            {isProcessing && (
                              <div className="mt-2 max-w-xs h-1.5 rounded-full bg-muted overflow-hidden">
                                <div
                                  className="h-full bg-primary transition-all duration-300"
                                  style={{ width: `${Math.max(8, doc.progress)}%` }}
                                />
                              </div>
                            )}

                            {doc.error_message && (
                              <p className="mt-1.5 text-xs text-destructive bg-destructive/10 border border-destructive/20 rounded-lg px-2.5 py-1.5">
                                {doc.error_message}
                              </p>
                            )}
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0 self-end sm:self-center">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => setPreviewDoc(doc)}
                              className="h-8 px-2.5 text-xs rounded-lg cursor-pointer"
                            >
                              <Eye className="w-3.5 h-3.5 mr-1" />
                              Preview
                            </Button>
                            {doc.status === "ready" && (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() => {
                                  setInspectDocId(doc.id);
                                  setChunkPage(1);
                                  setActiveTab("chunks");
                                }}
                                className="h-8 px-2.5 text-xs rounded-lg cursor-pointer"
                              >
                                <Layers className="w-3.5 h-3.5 mr-1" />
                                Chunks
                              </Button>
                            )}
                            {canEdit && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                disabled={isReindexing}
                                onClick={() => setDeletingDoc(doc)}
                                className="h-8 px-2 text-muted-foreground hover:text-destructive hover:bg-destructive/10 rounded-lg cursor-pointer"
                                aria-label={`Delete ${doc.filename}`}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </Button>
                            )}
                          </div>
                        </div>

                        {isWarnOpen && warnings.length > 0 && (
                          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 space-y-1 text-xs text-amber-800 dark:text-amber-200">
                            <p className="font-semibold">Ingestion Warnings:</p>
                            <ul className="list-disc pl-4 space-y-0.5">
                              {warnings.map((w, idx) => (
                                <li key={idx}>{w}</li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Tab 2: Chunk Inspector & Live Test Retrieval */}
        <TabsContent value="chunks" className="space-y-4">
          <Card className="rounded-2xl border-border/80 bg-card shadow-xs">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm font-semibold">Live Test Retrieval</CardTitle>
              <CardDescription className="text-xs">
                Run an instant hybrid search query against index v{kb.active_index_version} to
                verify chunk ranking and reranker scores.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <form onSubmit={handleRunTestRetrieval} className="flex items-center gap-2">
                <Input
                  value={testRetrievalQuery}
                  onChange={(e) => setTestRetrievalQuery(e.target.value)}
                  placeholder="Enter a test query to score top chunks..."
                  className="rounded-xl h-9 text-xs flex-1"
                />
                <Button
                  type="submit"
                  size="sm"
                  disabled={testRetrievalBusy || !testRetrievalQuery.trim()}
                  className="rounded-xl h-9 px-3.5 text-xs cursor-pointer"
                >
                  {testRetrievalBusy ? (
                    <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                  ) : (
                    <Search className="w-3.5 h-3.5 mr-1.5" />
                  )}
                  Test Retrieval
                </Button>
                {testRetrievalResults !== null && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setTestRetrievalResults(null);
                      setTestRetrievalMeta(null);
                      setTestRetrievalError(null);
                    }}
                    className="rounded-xl h-9 px-2.5 text-xs cursor-pointer"
                  >
                    Clear
                  </Button>
                )}
              </form>

              {testRetrievalError && (
                <p className="text-xs text-destructive">{testRetrievalError}</p>
              )}

              {testRetrievalResults !== null && (
                <div className="space-y-2">
                  {testRetrievalMeta && (
                    <p className="text-[11px] text-muted-foreground font-mono">
                      {testRetrievalResults.length} matches · v{testRetrievalMeta.index_version} ·
                      reranker={testRetrievalMeta.reranker} · {testRetrievalMeta.latency_ms}ms
                    </p>
                  )}
                  {testRetrievalResults.length === 0 ? (
                    <p className="text-xs text-muted-foreground rounded-xl border border-dashed border-border p-3 text-center">
                      No chunks matched the current min_similarity threshold.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {testRetrievalResults.map((hit, idx) => (
                        <div
                          key={hit.chunk_id}
                          className="rounded-xl border border-border/80 bg-muted/20 p-3 space-y-1.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                            <span className="font-semibold text-foreground">
                              #{idx + 1} · {hit.filename} (chunk {hit.chunk_index})
                            </span>
                            <div className="flex items-center gap-1.5 font-mono text-[10px]">
                              <Badge variant="secondary">
                                vec {formatSimilarityPercent(hit.vector_similarity)}
                              </Badge>
                              <Badge variant="outline">fts {hit.fts_rank.toFixed(3)}</Badge>
                              <Badge variant="outline">rrf {hit.rrf_score.toFixed(4)}</Badge>
                              {hit.rerank_score !== null && hit.rerank_score !== undefined && (
                                <Badge variant="secondary">
                                  rerank {hit.rerank_score.toFixed(3)}
                                </Badge>
                              )}
                            </div>
                          </div>
                          <p className="text-xs text-muted-foreground whitespace-pre-wrap leading-relaxed">
                            {hit.content}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>

          <Card className="rounded-2xl border-border/80 bg-card shadow-xs">
            <CardHeader className="pb-3">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div>
                  <CardTitle className="text-sm font-semibold">
                    Chunk Inspector (Active Index v{kb.active_index_version})
                  </CardTitle>
                  <CardDescription className="text-xs">
                    Browse token-budgeted chunks, structural citations (page, section, sheet, slide), and custom JSON metadata.
                  </CardDescription>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={inspectDocId}
                    onChange={(e) => {
                      setInspectDocId(e.target.value);
                      setChunkPage(1);
                    }}
                    aria-label="Select document to inspect"
                    className="h-9 rounded-xl border border-border bg-background px-3 text-xs text-foreground max-w-[240px]"
                  >
                    {documents.length === 0 ? (
                      <option value="">No documents available</option>
                    ) : (
                      documents.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.filename} ({d.chunk_count} chunks)
                        </option>
                      ))
                    )}
                  </select>

                  <div className="relative w-52">
                    <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <Input
                      value={chunkSearch}
                      onChange={(e) => {
                        setChunkSearch(e.target.value);
                        setChunkPage(1);
                      }}
                      placeholder="Search chunk text..."
                      className="pl-8 h-9 rounded-xl text-xs"
                    />
                  </div>
                </div>
              </div>
            </CardHeader>

            <CardContent className="space-y-3">
              {loadingChunks ? (
                <div className="py-10 flex items-center justify-center gap-2 text-xs text-muted-foreground">
                  <Loader2 className="w-4 h-4 animate-spin text-primary" />
                  Loading chunks...
                </div>
              ) : chunks.length === 0 ? (
                <div className="py-10 text-center text-xs text-muted-foreground border border-dashed border-border rounded-xl">
                  {inspectDocId
                    ? "No chunks found for this document and filter."
                    : "Upload and index a document first to inspect its chunks."}
                </div>
              ) : (
                <div className="space-y-3">
                  {chunks.map((chunk) => {
                    const meta = chunk.metadata || {};
                    const pageNum = meta.page_number;
                    const heading = meta.section_heading;
                    const sheetName = meta.sheet_name;
                    const slideNum = meta.slide_number;
                    const rowRange = meta.row_range;

                    return (
                      <div
                        key={chunk.chunk_id}
                        className="rounded-xl border border-border/80 bg-muted/15 p-3.5 space-y-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge variant="outline" className="font-mono text-[10px]">
                              Chunk #{chunk.chunk_index}
                            </Badge>
                            <Badge variant="secondary" className="text-[10px]">
                              {chunk.token_count} tokens
                            </Badge>
                            {pageNum !== undefined && (
                              <Badge variant="secondary" className="text-[10px] bg-primary/10 text-primary">
                                Page {String(pageNum)}
                              </Badge>
                            )}
                            {Boolean(heading) && (
                              <Badge variant="secondary" className="text-[10px] max-w-[260px] truncate">
                                Section: {String(heading)}
                              </Badge>
                            )}
                            {Boolean(sheetName) && (
                              <Badge variant="secondary" className="text-[10px]">
                                Sheet: {String(sheetName)}
                              </Badge>
                            )}
                            {slideNum !== undefined && (
                              <Badge variant="secondary" className="text-[10px]">
                                Slide {String(slideNum)}
                              </Badge>
                            )}
                            {Boolean(rowRange) && (
                              <Badge variant="secondary" className="text-[10px]">
                                Rows {String(rowRange)}
                              </Badge>
                            )}
                          </div>

                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={async () => {
                              try {
                                await navigator.clipboard.writeText(chunk.content);
                                setCopiedChunkId(chunk.chunk_id);
                                setTimeout(() => setCopiedChunkId(null), 1500);
                              } catch {}
                            }}
                            className="h-7 px-2 text-[11px] cursor-pointer"
                          >
                            {copiedChunkId === chunk.chunk_id ? (
                              <>
                                <Check className="w-3 h-3 mr-1 text-emerald-500" />
                                Copied
                              </>
                            ) : (
                              <>
                                <Copy className="w-3 h-3 mr-1" />
                                Copy
                              </>
                            )}
                          </Button>
                        </div>

                        <p className="text-xs sm:text-[13px] text-foreground whitespace-pre-wrap leading-relaxed">
                          {chunk.content}
                        </p>

                        <details className="text-[11px] text-muted-foreground">
                          <summary className="cursor-pointer hover:text-foreground select-none">
                            Raw metadata JSON
                          </summary>
                          <pre className="mt-1.5 rounded-lg bg-background border border-border/60 p-2 overflow-x-auto text-[11px] font-mono">
                            {JSON.stringify(meta, null, 2)}
                          </pre>
                        </details>
                      </div>
                    );
                  })}

                  {/* Pagination */}
                  <div className="flex items-center justify-between pt-2">
                    <p className="text-xs text-muted-foreground">
                      Showing page {chunkPage} of {totalChunkPages} ({chunkTotal.toLocaleString()} chunks)
                    </p>
                    <div className="flex items-center gap-1.5">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={chunkPage <= 1}
                        onClick={() => setChunkPage((p) => Math.max(1, p - 1))}
                        className="h-8 px-2.5 text-xs rounded-lg cursor-pointer"
                      >
                        <ChevronLeft className="w-3.5 h-3.5" />
                        Prev
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={chunkPage >= totalChunkPages}
                        onClick={() => setChunkPage((p) => Math.min(totalChunkPages, p + 1))}
                        className="h-8 px-2.5 text-xs rounded-lg cursor-pointer"
                      >
                        Next
                        <ChevronRight className="w-3.5 h-3.5" />
                      </Button>
                    </div>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Tab 3: Prompt & Persona Studio */}
        <TabsContent value="prompt" className="space-y-4">
          <PromptPersonaTab
            kbName={kb.name}
            workspaceName={activeWorkspace?.name}
            canEdit={canEdit}
            systemPrompt={systemPrompt}
            onSystemPromptChange={setSystemPrompt}
            promptConfig={promptConfig}
            onPromptConfigChange={setPromptConfig}
            guardrailConfig={guardrailConfig}
            saving={savingSettings}
            feedback={settingsFeedback}
            onSave={handleSaveSettings}
            onSaveAndTest={handleSaveAndTestInPlayground}
          />
        </TabsContent>

        {/* Tab 4: Guardrails & Safety */}
        <TabsContent value="guardrails" className="space-y-4">
          <GuardrailsSafetyTab
            canEdit={canEdit}
            guardrailConfig={guardrailConfig}
            onGuardrailConfigChange={setGuardrailConfig}
            nliEnabled={nliEnabled}
            onNliEnabledChange={setNliEnabled}
            saving={savingSettings}
            feedback={settingsFeedback}
            onSave={handleSaveSettings}
          />
        </TabsContent>

        {/* Tab 5: Retrieval, LLM & Re-Index */}
        <TabsContent value="settings" className="space-y-4">
          {/* Card A: Locked Embedding Model & Zero-Downtime Re-Index */}
          <Card className="rounded-2xl border-border/80 bg-card shadow-xs">
            <CardHeader className="pb-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <CardTitle className="text-sm font-semibold flex items-center gap-2">
                    <Cpu className="w-4 h-4 text-primary" />
                    Embedding Index &amp; Zero-Downtime Re-Indexing
                  </CardTitle>
                  <CardDescription className="text-xs">
                    Vectors are stored under <span className="font-mono">index_version = {kb.active_index_version}</span>. Switching embedding models builds version {kb.active_index_version + 1} in the background and swaps atomically.
                  </CardDescription>
                </div>
                {canEdit && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={isReindexing}
                    onClick={() => {
                      setReindexError(null);
                      setIsReindexOpen(true);
                      if (embeddingModels.length === 0) {
                        void loadEmbeddingCatalog();
                      }
                    }}
                    className="rounded-xl h-8 text-xs cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5 mr-1.5" />
                    Switch Model / Re-Index KB
                  </Button>
                )}
              </div>
            </CardHeader>
            <CardContent className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs">
              <div className="rounded-xl border border-border/70 bg-muted/25 p-3">
                <p className="text-[11px] text-muted-foreground">Active Model</p>
                <p className="font-mono font-semibold text-foreground mt-0.5 break-all">
                  {kb.embedding_model_id}
                </p>
              </div>
              <div className="rounded-xl border border-border/70 bg-muted/25 p-3">
                <p className="text-[11px] text-muted-foreground">Dimensions &amp; Limit</p>
                <p className="font-mono font-semibold text-foreground mt-0.5">
                  {kb.embedding_dim}d · {modelMaxTokens.toLocaleString()} max tok
                </p>
              </div>
              <div className="rounded-xl border border-border/70 bg-muted/25 p-3">
                <p className="text-[11px] text-muted-foreground">Chunking</p>
                <p className="font-semibold text-foreground mt-0.5 capitalize">
                  {kb.chunking_strategy.replace("_", " ")} ({kb.chunk_size} / {kb.chunk_overlap})
                </p>
              </div>
              <div className="rounded-xl border border-border/70 bg-muted/25 p-3">
                <p className="text-[11px] text-muted-foreground">Active Index Version</p>
                <p className="font-mono font-semibold text-foreground mt-0.5">
                  v{kb.active_index_version} ({(kb.chunk_count ?? 0).toLocaleString()} chunks)
                </p>
              </div>
            </CardContent>
          </Card>

          {/* Card B: Retrieval, Generation & Default Chunking Settings */}
          <Card className="rounded-2xl border-border/80 bg-card shadow-xs">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm font-semibold flex items-center gap-2">
                <Settings2 className="w-4 h-4 text-primary" />
                Retrieval, LLM Generation &amp; Chunking Configuration
              </CardTitle>
              <CardDescription className="text-xs">
                Declarative per-KB settings applied automatically in RAG Playground and `/v1` API calls.
              </CardDescription>
            </CardHeader>

            <CardContent className="space-y-5">
              {/* Name & Description */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-foreground">KB Name</label>
                  <Input
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    disabled={!canEdit}
                    className="rounded-xl h-9 text-xs"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-foreground">Description</label>
                  <Input
                    value={editDesc}
                    onChange={(e) => setEditDesc(e.target.value)}
                    disabled={!canEdit}
                    className="rounded-xl h-9 text-xs"
                  />
                </div>
              </div>

              {/* Hybrid Retrieval Params */}
              <div className="space-y-3 pt-2 border-t border-border/60">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Hybrid Search &amp; Reranking
                </h3>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                  <div className="space-y-1">
                    <label className="text-[11px] text-muted-foreground">Top-K (1–30)</label>
                    <Input
                      type="number"
                      min={1}
                      max={30}
                      value={topK}
                      onChange={(e) => setTopK(Number(e.target.value) || 8)}
                      disabled={!canEdit}
                      className="rounded-xl h-8 text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-muted-foreground">Vector Weight</label>
                    <Input
                      type="number"
                      step="0.1"
                      min={0}
                      max={2}
                      value={vectorWeight}
                      onChange={(e) => setVectorWeight(Number(e.target.value))}
                      disabled={!canEdit}
                      className="rounded-xl h-8 text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-muted-foreground">FTS Weight</label>
                    <Input
                      type="number"
                      step="0.1"
                      min={0}
                      max={2}
                      value={ftsWeight}
                      onChange={(e) => setFtsWeight(Number(e.target.value))}
                      disabled={!canEdit}
                      className="rounded-xl h-8 text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-muted-foreground">RRF K</label>
                    <Input
                      type="number"
                      min={1}
                      max={200}
                      value={rrfK}
                      onChange={(e) => setRrfK(Number(e.target.value) || 60)}
                      disabled={!canEdit}
                      className="rounded-xl h-8 text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-muted-foreground">Min Similarity</label>
                    <Input
                      type="number"
                      step="0.05"
                      min={0}
                      max={1}
                      value={minSimilarity}
                      onChange={(e) => setMinSimilarity(Number(e.target.value))}
                      disabled={!canEdit}
                      className="rounded-xl h-8 text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-muted-foreground">Reranker</label>
                    <select
                      value={reranker}
                      onChange={(e) => setReranker(e.target.value as RerankerType)}
                      disabled={!canEdit}
                      className="w-full h-8 rounded-xl border border-border bg-background px-2 text-xs text-foreground"
                    >
                      <option value="none">None</option>
                      <option value="cohere">Cohere</option>
                      <option value="jina">Jina</option>
                      <option value="cross-encoder">Cross-Encoder</option>
                    </select>
                  </div>
                </div>

                <label className="inline-flex items-center gap-2.5 text-xs text-foreground cursor-pointer">
                  <Switch
                    checked={nliEnabled}
                    onCheckedChange={setNliEnabled}
                    disabled={!canEdit}
                    size="sm"
                  />
                  <span>Enable optional NLI Faithfulness verification (adds post-generation audit latency)</span>
                </label>

                {/* Default Metadata Filter KV Editor */}
                <div className="space-y-2 pt-2">
                  <div className="flex items-center justify-between">
                    <label className="text-[11px] font-medium text-muted-foreground">
                      Default Metadata Filter (merged automatically into all KB searches)
                    </label>
                    {canEdit && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          setDefaultFilterPairs((prev) => [...prev, { key: "", value: "" }])
                        }
                        className="h-7 px-2 text-[11px] cursor-pointer"
                      >
                        <Plus className="w-3 h-3 mr-1" />
                        Add Filter
                      </Button>
                    )}
                  </div>
                  {defaultFilterPairs.length > 0 && (
                    <div className="space-y-1.5">
                      {defaultFilterPairs.map((pair, idx) => (
                        <div key={idx} className="flex items-center gap-2">
                          <Input
                            value={pair.key}
                            disabled={!canEdit}
                            onChange={(e) =>
                              setDefaultFilterPairs((prev) =>
                                prev.map((item, i) =>
                                  i === idx ? { ...item, key: e.target.value } : item
                                )
                              )
                            }
                            placeholder="key (e.g., environment)"
                            className="rounded-xl h-8 text-xs flex-1"
                          />
                          <Input
                            value={pair.value}
                            disabled={!canEdit}
                            onChange={(e) =>
                              setDefaultFilterPairs((prev) =>
                                prev.map((item, i) =>
                                  i === idx ? { ...item, value: e.target.value } : item
                                )
                              )
                            }
                            placeholder="value (e.g., production)"
                            className="rounded-xl h-8 text-xs flex-1"
                          />
                          {canEdit && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() =>
                                setDefaultFilterPairs((prev) => prev.filter((_, i) => i !== idx))
                              }
                              className="h-8 w-8 p-0 text-muted-foreground hover:text-destructive cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" />
                            </Button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* LLM Generation, Primary & Fallback Failover */}
              <div className="space-y-3 pt-2 border-t border-border/60">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  LLM Generation, Failover &amp; Memory
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-[11px] text-muted-foreground">
                      Primary Default LLM Connection
                    </label>
                    <select
                      value={defaultLlmId}
                      onChange={(e) => setDefaultLlmId(e.target.value)}
                      disabled={!canEdit}
                      className="w-full h-9 rounded-xl border border-border bg-background px-2.5 text-xs text-foreground"
                    >
                      <option value="">Inherit Workspace Default LLM</option>
                      {chatConnections.map((conn) => (
                        <option key={conn.id} value={conn.id}>
                          {conn.name} ({conn.provider} · {conn.model_id})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-muted-foreground">
                      Fallback LLM Connection (Automatic Failover on 429/5xx/Timeout)
                    </label>
                    <select
                      value={fallbackLlmId}
                      onChange={(e) => setFallbackLlmId(e.target.value)}
                      disabled={!canEdit}
                      className="w-full h-9 rounded-xl border border-border bg-background px-2.5 text-xs text-foreground"
                    >
                      <option value="">None (No automatic failover)</option>
                      {chatConnections
                        .filter((conn) => conn.id !== defaultLlmId)
                        .map((conn) => (
                          <option key={conn.id} value={conn.id}>
                            {conn.name} ({conn.provider} · {conn.model_id})
                          </option>
                        ))}
                    </select>
                  </div>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="space-y-1">
                    <label className="text-[11px] text-muted-foreground">Temperature (0–2)</label>
                    <Input
                      type="number"
                      step="0.05"
                      min={0}
                      max={2}
                      value={temperature}
                      onChange={(e) => setTemperature(Number(e.target.value))}
                      disabled={!canEdit}
                      className="rounded-xl h-8 text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-muted-foreground">Max Output Tokens</label>
                    <Input
                      type="number"
                      min={64}
                      max={32768}
                      value={maxOutputTokens}
                      onChange={(e) => setMaxOutputTokens(Number(e.target.value) || 2048)}
                      disabled={!canEdit}
                      className="rounded-xl h-8 text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-muted-foreground">Top-P</label>
                    <Input
                      type="number"
                      step="0.05"
                      min={0.05}
                      max={1}
                      value={topP}
                      onChange={(e) => setTopP(Number(e.target.value))}
                      disabled={!canEdit}
                      className="rounded-xl h-8 text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-muted-foreground">Memory Max Turns</label>
                    <Input
                      type="number"
                      min={0}
                      max={20}
                      value={memoryMaxTurns}
                      onChange={(e) => setMemoryMaxTurns(Number(e.target.value) || 0)}
                      disabled={!canEdit || !memoryEnabled}
                      className="rounded-xl h-8 text-xs"
                    />
                  </div>
                </div>
                <label className="inline-flex items-center gap-2.5 text-xs text-foreground cursor-pointer">
                  <Switch
                    checked={memoryEnabled}
                    onCheckedChange={setMemoryEnabled}
                    disabled={!canEdit}
                    size="sm"
                  />
                  <span>Include multi-turn conversation memory scoped strictly to (workspace, KB, session)</span>
                </label>
              </div>

              {/* Chunking defaults for future uploads */}
              <div className="space-y-3 pt-2 border-t border-border/60">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Default Chunking (Applies to New Uploads)
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <label className="text-[11px] text-muted-foreground">Strategy</label>
                    <select
                      value={chunkStrategy}
                      onChange={(e) => setChunkStrategy(e.target.value as ChunkingStrategy)}
                      disabled={!canEdit || isReindexing}
                      className="w-full h-8 rounded-xl border border-border bg-background px-2 text-xs text-foreground"
                    >
                      <option value="recursive">Recursive</option>
                      <option value="heading">Heading-Aware</option>
                      <option value="sentence">Sentence</option>
                      <option value="fixed_words">Fixed Window</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-muted-foreground">Chunk Size (tokens)</label>
                    <Input
                      type="number"
                      min={100}
                      max={4000}
                      value={chunkSize}
                      onChange={(e) => setChunkSize(Number(e.target.value) || 100)}
                      disabled={!canEdit || isReindexing}
                      className="rounded-xl h-8 text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-muted-foreground">Overlap (tokens)</label>
                    <Input
                      type="number"
                      min={0}
                      max={Math.floor(chunkSize / 2)}
                      value={chunkOverlap}
                      onChange={(e) => setChunkOverlap(Math.max(0, Number(e.target.value) || 0))}
                      disabled={!canEdit || isReindexing}
                      className="rounded-xl h-8 text-xs"
                    />
                  </div>
                </div>
                {chunkSize > modelMaxTokens && (
                  <p className="text-xs text-amber-700 dark:text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-xl px-3 py-2">
                    Chunk size ({chunkSize}) exceeds {kb.embedding_model_id}&apos;s {modelMaxTokens}-token limit. Consider setting chunk size &lt;= {Math.max(100, Math.min(512, modelMaxTokens - 32))}.
                  </p>
                )}
              </div>
            </CardContent>

            <CardFooter className="border-t border-border/60 py-3.5 flex flex-wrap items-center justify-between gap-2 bg-muted/15">
              <div className="text-xs">
                {settingsFeedback ? (
                  <span
                    className={
                      settingsFeedback.type === "success"
                        ? "text-emerald-600 dark:text-emerald-400 font-medium"
                        : "text-destructive font-medium"
                    }
                  >
                    {settingsFeedback.message}
                  </span>
                ) : (
                  <span className="text-muted-foreground">
                    Changes take effect immediately on subsequent uploads and queries.
                  </span>
                )}
              </div>
              {canEdit && (
                <Button
                  type="button"
                  size="sm"
                  disabled={savingSettings}
                  onClick={handleSaveSettings}
                  className="rounded-xl h-9 px-4 cursor-pointer"
                >
                  {savingSettings ? (
                    <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                  ) : (
                    <Save className="w-3.5 h-3.5 mr-1.5" />
                  )}
                  Save Settings
                </Button>
              )}
            </CardFooter>
          </Card>

          {activeWorkspaceId && (
            <IngestionGuardrailsCard
              key={`${kb.id}-${kb.ingestion_config?.max_chunks_per_document ?? "def"}-${kb.ingestion_config?.max_ocr_pages ?? "def"}`}
              kbId={kb.id}
              workspaceId={activeWorkspaceId}
              initialConfig={kb.ingestion_config}
              platformLimits={platformGuardrailLimits}
              canAdmin={canAdmin}
              onUpdated={(updatedKb, updatedWarnings) => {
                setKb(updatedKb);
                setKbWarnings(updatedWarnings);
              }}
            />
          )}
        </TabsContent>
      </Tabs>

      {/* Authenticated Document Preview Modal */}
      <Dialog open={Boolean(previewDoc)} onOpenChange={(open) => !open && setPreviewDoc(null)}>
        <DialogContent className="sm:max-w-4xl h-[82vh] flex flex-col rounded-2xl">
          <DialogHeader>
            <DialogTitle className="truncate pr-8">
              {previewDoc?.filename || "Document Preview"}
            </DialogTitle>
            <DialogDescription className="text-xs">
              Authorized private preview via short-lived 60s HMAC token / Bearer session.
            </DialogDescription>
          </DialogHeader>
          <div className="flex-1 min-h-0">
            {previewDoc && (
              <DocumentPreview
                document={previewDoc}
                kbId={kb.id}
                workspaceId={activeWorkspaceId || undefined}
                className="h-full"
              />
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* Delete Document Confirmation Modal */}
      <Dialog open={Boolean(deletingDoc)} onOpenChange={(open) => !open && setDeletingDoc(null)}>
        <DialogContent className="sm:max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle>Delete Document</DialogTitle>
            <DialogDescription>
              Permanently remove <strong>{deletingDoc?.filename}</strong>, its private storage blob, and all {deletingDoc?.chunk_count ?? 0} indexed chunks?
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setDeletingDoc(null)}
              className="rounded-xl cursor-pointer"
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={deletingDocBusy}
              onClick={handleDeleteDocument}
              className="rounded-xl cursor-pointer"
            >
              {deletingDocBusy && <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />}
              Delete Document
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Switch Embedding Model / Re-Index Modal */}
      <Dialog open={isReindexOpen} onOpenChange={setIsReindexOpen}>
        <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl">
          <DialogHeader>
            <DialogTitle>Switch Embedding Model &amp; Zero-Downtime Re-Index</DialogTitle>
            <DialogDescription>
              Builds index version v{kb.active_index_version + 1} in the background while live queries continue serving from v{kb.active_index_version}.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <EmbeddingModelPicker
              models={embeddingModels}
              loading={loadingModels}
              selectedModelId={reindexModelId}
              selectedConnectionId={reindexConnId}
              selectedDim={reindexDim}
              onSelect={({ model, dim, connectionId }) => {
                setReindexModelId(model.id);
                setReindexDim(dim);
                setReindexConnId(connectionId);
              }}
            />

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-medium">Strategy</label>
                <select
                  value={reindexStrategy}
                  onChange={(e) => setReindexStrategy(e.target.value as ChunkingStrategy)}
                  className="w-full h-9 rounded-xl border border-border bg-background px-2.5 text-xs"
                >
                  <option value="recursive">Recursive</option>
                  <option value="heading">Heading-Aware</option>
                  <option value="sentence">Sentence</option>
                  <option value="fixed_words">Fixed Window</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium">Chunk Size (tokens)</label>
                <Input
                  type="number"
                  min={100}
                  max={4000}
                  value={reindexChunkSize}
                  onChange={(e) => setReindexChunkSize(Number(e.target.value) || 100)}
                  className="rounded-xl h-9 text-xs"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium">Overlap (tokens)</label>
                <Input
                  type="number"
                  min={0}
                  max={Math.floor(reindexChunkSize / 2)}
                  value={reindexChunkOverlap}
                  onChange={(e) =>
                    setReindexChunkOverlap(Math.max(0, Number(e.target.value) || 0))
                  }
                  className="rounded-xl h-9 text-xs"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium">Document Re-Parse Mode</label>
              <select
                value={reindexReparseMode}
                onChange={(e) => setReindexReparseMode(e.target.value as ReparseMode)}
                className="w-full h-9 rounded-xl border border-border bg-background px-2.5 text-xs"
              >
                <option value="none">Reuse cached extracted text (fastest, embeddings &amp; chunking only)</option>
                <option value="ocr_only">Re-OCR scanned PDFs and images with active PaddleOCR engine</option>
                <option value="all">Re-parse every document from private storage</option>
              </select>
            </div>

            {reindexError && (
              <div className="rounded-xl border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                {reindexError}
              </div>
            )}
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsReindexOpen(false)}
              className="rounded-xl cursor-pointer"
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={reindexingBusy}
              onClick={handleTriggerReindex}
              className="rounded-xl cursor-pointer"
            >
              {reindexingBusy && <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />}
              Start Zero-Downtime Re-Index
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Knowledge Base Modal */}
      <Dialog open={isDeleteKbOpen} onOpenChange={setIsDeleteKbOpen}>
        <DialogContent className="sm:max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle>Delete Knowledge Base</DialogTitle>
            <DialogDescription>
              This permanently removes <strong>{kb.name}</strong>, all {documents.length} private storage files, and all vector chunks. Type the KB name to confirm.
            </DialogDescription>
          </DialogHeader>
          <Input
            value={deleteKbConfirm}
            onChange={(e) => setDeleteKbConfirm(e.target.value)}
            placeholder={kb.name}
            className="rounded-xl h-9 text-xs"
          />
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsDeleteKbOpen(false)}
              className="rounded-xl cursor-pointer"
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={deletingKb || deleteKbConfirm !== kb.name}
              onClick={handleDeleteKb}
              className="rounded-xl cursor-pointer"
            >
              {deletingKb && <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />}
              Delete Knowledge Base
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
