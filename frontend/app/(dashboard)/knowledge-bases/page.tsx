"use client";

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  ArrowRight,
  Cpu,
  Database,
  FileText,
  Layers,
  Loader2,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
} from "lucide-react";
import { useWorkspace } from "@/context/workspace-context";
import { apiFetch } from "@/lib/api-client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DataTableShell,
  FilterToolbar,
  MetricStrip,
  MetricStripItem,
  PageHeader,
  PageShell,
  StatusBanner,
} from "@/components/layout/page-shell";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select";
import { SegmentedControlField } from "@/components/ui/segmented-control";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { EmbeddingModelPicker } from "@/components/knowledge-bases/embedding-model-picker";
import { CHUNKING_STRATEGY_OPTIONS } from "@/lib/chunking-config";
import { resolveKbDisplayStatus } from "@/lib/team-ops";
import type {
  ChunkingStrategy,
  EmbeddingModel,
  KnowledgeBase,
  SupportedEmbeddingDim,
} from "@/types/rag-contracts";

const CHUNKING_OPTIONS: Array<{
  value: ChunkingStrategy;
  label: string;
  desc: string;
}> = CHUNKING_STRATEGY_OPTIONS.map((o) => ({
  value: o.value,
  label: o.label,
  desc: o.desc,
}));

const STATUS_FILTER_OPTIONS = [
  { value: "all" as const, label: "All" },
  { value: "ready" as const, label: "Ready" },
  { value: "reindexing" as const, label: "Re-indexing" },
];

function CreateQueryParamSync({
  onOpenCreate,
}: {
  onOpenCreate: (opts?: { modelId?: string | null; connectionId?: string | null }) => void;
}) {
  const searchParams = useSearchParams();
  useEffect(() => {
    if (searchParams.get("create") === "1") {
      onOpenCreate({
        modelId: searchParams.get("model"),
        connectionId: searchParams.get("connection_id"),
      });
    }
  }, [searchParams, onOpenCreate]);
  return null;
}

export default function KnowledgeBasesPage() {
  const router = useRouter();
  const {
    activeWorkspace,
    activeWorkspaceId,
    canEdit,
    knowledgeBases,
    isLoading: workspaceLoading,
    isLoadingKbs,
    refreshKbs,
  } = useWorkspace();

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "ready" | "reindexing">("all");
  const [isCreateOpen, setIsCreateOpen] = useState(false);

  const [embeddingModels, setEmbeddingModels] = useState<EmbeddingModel[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [selectedModelId, setSelectedModelId] = useState("intfloat/multilingual-e5-base");
  const [selectedConnectionId, setSelectedConnectionId] = useState<string | null>(null);
  const [selectedDim, setSelectedDim] = useState<SupportedEmbeddingDim>(768);
  const [chunkStrategy, setChunkStrategy] = useState<ChunkingStrategy>("recursive");
  const [chunkSize, setChunkSize] = useState<number>(512);
  const [chunkOverlap, setChunkOverlap] = useState<number>(64);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const loadEmbeddingCatalog = useCallback(
    async (preferred?: { modelId?: string | null; connectionId?: string | null }) => {
      if (!activeWorkspaceId) return;
      setLoadingModels(true);
      try {
        const res = await apiFetch<{ models: EmbeddingModel[] }>("/api/models/embeddings", {
          workspaceId: activeWorkspaceId,
        });
        const list = Array.isArray(res?.models) ? res.models : [];
        setEmbeddingModels(list);

        const defaultConnId =
          typeof activeWorkspace?.settings?.default_embedding_connection_id === "string" &&
          activeWorkspace.settings.default_embedding_connection_id
            ? activeWorkspace.settings.default_embedding_connection_id
            : null;
        const targetModelId =
          preferred?.modelId ||
          (typeof activeWorkspace?.settings?.default_embedding_model_id === "string" &&
          activeWorkspace.settings.default_embedding_model_id
            ? activeWorkspace.settings.default_embedding_model_id
            : list.find((m) => m.is_default)?.id || "intfloat/multilingual-e5-base");
        const targetConnId = preferred?.connectionId ?? defaultConnId;

        const matched =
          (targetConnId
            ? list.find((m) => m.id === targetModelId && m.connection_id === targetConnId) ||
              list.find((m) => m.connection_id === targetConnId)
            : null) ||
          list.find((m) => m.is_default && m.id === targetModelId) ||
          list.find((m) => m.id === targetModelId && !m.metadata?.is_workspace_connection) ||
          list.find((m) => m.id === targetModelId) ||
          list[0];
        if (matched) {
          setSelectedModelId(matched.id);
          setSelectedDim(matched.dimensions);
          setSelectedConnectionId(matched.connection_id || null);
        }
      } catch {
        setEmbeddingModels([]);
      } finally {
        setLoadingModels(false);
      }
    },
    [activeWorkspaceId, activeWorkspace]
  );

  const handleOpenCreate = useCallback(
    (opts?: { modelId?: string | null; connectionId?: string | null }) => {
      if (!canEdit) return;
      setCreateError(null);
      setIsCreateOpen(true);
      void loadEmbeddingCatalog(opts);
    },
    [canEdit, loadEmbeddingCatalog]
  );

  const selectedModel = useMemo(
    () =>
      embeddingModels.find(
        (m) =>
          m.id === selectedModelId &&
          (selectedConnectionId
            ? m.connection_id === selectedConnectionId
            : !m.metadata?.is_workspace_connection)
      ) || embeddingModels.find((m) => m.id === selectedModelId),
    [embeddingModels, selectedModelId, selectedConnectionId]
  );

  const exceedsMaxTokens = Boolean(selectedModel && chunkSize > selectedModel.max_tokens);
  const recommendedChunkSize = selectedModel
    ? Math.max(100, Math.min(512, selectedModel.max_tokens - 32))
    : 512;

  const hasActiveKbWork = useMemo(
    () =>
      knowledgeBases.some(
        (kb) => kb.status === "reindexing" || (kb.processing_document_count || 0) > 0
      ),
    [knowledgeBases]
  );

  useEffect(() => {
    if (!hasActiveKbWork || !activeWorkspaceId) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") {
        void refreshKbs();
      }
    }, 5_000);
    return () => clearInterval(timer);
  }, [hasActiveKbWork, activeWorkspaceId, refreshKbs]);

  const filteredKbs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return knowledgeBases.filter((kb) => {
      if (statusFilter !== "all" && kb.status !== statusFilter) return false;
      if (!q) return true;
      return (
        kb.name.toLowerCase().includes(q) ||
        (kb.description || "").toLowerCase().includes(q) ||
        kb.embedding_model_id.toLowerCase().includes(q)
      );
    });
  }, [knowledgeBases, search, statusFilter]);

  const summary = useMemo(() => {
    let totalDocs = 0;
    let totalChunks = 0;
    let activeWorkers = 0;
    let failedDocs = 0;
    for (const kb of knowledgeBases) {
      totalDocs += kb.document_count ?? 0;
      totalChunks += kb.chunk_count ?? 0;
      if (kb.status === "reindexing" || (kb.processing_document_count || 0) > 0) {
        activeWorkers += 1;
      }
      failedDocs += kb.error_document_count ?? 0;
    }
    return { totalDocs, totalChunks, activeWorkers, failedDocs };
  }, [knowledgeBases]);

  const handleCreateKb = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeWorkspaceId || !canEdit) return;
    const trimmedName = name.trim();
    if (trimmedName.length < 2) {
      setCreateError("Knowledge Base name must be at least 2 characters.");
      return;
    }
    if (chunkOverlap >= chunkSize || chunkOverlap > Math.floor(chunkSize / 2)) {
      setCreateError(
        `Chunk overlap (${chunkOverlap}) must be less than half of chunk size (<= ${Math.floor(
          chunkSize / 2
        )}).`
      );
      return;
    }

    setCreating(true);
    setCreateError(null);
    try {
      const res = await apiFetch<{ knowledge_base: KnowledgeBase }>("/api/kbs", {
        method: "POST",
        workspaceId: activeWorkspaceId,
        json: {
          name: trimmedName,
          description: description.trim(),
          embedding_model_id: selectedModelId,
          embedding_dim: selectedDim,
          embedding_connection_id: selectedConnectionId,
          chunking_strategy: chunkStrategy,
          chunk_size: chunkSize,
          chunk_overlap: chunkOverlap,
        },
      });
      await refreshKbs(activeWorkspaceId);
      setIsCreateOpen(false);
      setName("");
      setDescription("");
      if (res?.knowledge_base?.id) {
        router.push(`/knowledge-bases/${res.knowledge_base.id}`);
      }
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "Failed to create Knowledge Base.");
    } finally {
      setCreating(false);
    }
  };

  const isLoadingList = workspaceLoading || (isLoadingKbs && knowledgeBases.length === 0);

  return (
    <PageShell width="standard">
      <Suspense fallback={null}>
        <CreateQueryParamSync onOpenCreate={handleOpenCreate} />
      </Suspense>

      <PageHeader
        title="Knowledge Bases"
        description="Isolated multi-dimension vector indices, multi-format document pipelines, and retrieval configurations."
        badge={
          activeWorkspace ? (
            <Badge variant="outline" className="font-normal">
              {activeWorkspace.name}
            </Badge>
          ) : null
        }
        actions={
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isLoadingKbs}
              onClick={() => void refreshKbs()}
              className="cursor-pointer"
            >
              <RefreshCw
                className={isLoadingKbs ? "animate-spin" : undefined}
                aria-hidden="true"
              />
              Refresh
            </Button>
            {canEdit && (
              <Button
                type="button"
                size="sm"
                onClick={() => handleOpenCreate()}
                className="cursor-pointer"
              >
                <Plus aria-hidden="true" />
                New Knowledge Base
              </Button>
            )}
          </>
        }
      />

      <MetricStrip columns={4}>
        <MetricStripItem
          label="Knowledge Bases"
          value={knowledgeBases.length.toLocaleString()}
          subtext="Workspace vector collections"
          icon={<Database className="size-3.5" aria-hidden="true" />}
        />
        <MetricStripItem
          label="Indexed Documents"
          value={summary.totalDocs.toLocaleString()}
          subtext={
            summary.failedDocs > 0
              ? `${summary.failedDocs} failed document(s)`
              : "All sources healthy"
          }
          icon={<FileText className="size-3.5" aria-hidden="true" />}
        />
        <MetricStripItem
          label="Total Chunks"
          value={summary.totalChunks.toLocaleString()}
          subtext="Active HNSW + FTS vectors"
          icon={<Layers className="size-3.5" aria-hidden="true" />}
        />
        <MetricStripItem
          label="Pipeline Activity"
          value={summary.activeWorkers > 0 ? `${summary.activeWorkers} Active` : "Idle"}
          subtext={
            summary.activeWorkers > 0
              ? "Auto-refreshing every 5s"
              : "All indices ready for queries"
          }
          icon={<Cpu className="size-3.5" aria-hidden="true" />}
        />
      </MetricStrip>

      <FilterToolbar>
        <div className="relative w-full max-w-md flex-1">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Filter knowledge bases"
            placeholder="Filter by name, description, or embedding model…"
            className="bg-card pl-8"
          />
        </div>

        <SegmentedControlField
          ariaLabel="Filter knowledge bases by status"
          value={statusFilter}
          onValueChange={setStatusFilter}
          options={STATUS_FILTER_OPTIONS}
        />
      </FilterToolbar>

      <DataTableShell
        loading={isLoadingList}
        loadingState={
          <div className="space-y-3">
            {Array.from({ length: 4 }).map((_, idx) => (
              <div key={idx} className="flex items-center justify-between gap-4 py-1">
                <div className="space-y-1.5">
                  <Skeleton className="h-4 w-48" />
                  <Skeleton className="h-3 w-72" />
                </div>
                <Skeleton className="h-6 w-28" />
              </div>
            ))}
          </div>
        }
        empty={!isLoadingList && filteredKbs.length === 0}
        emptyState={
          <div className="mx-auto flex max-w-md flex-col items-center gap-2">
            <div className="flex size-10 items-center justify-center rounded-lg border border-border bg-muted/40 text-muted-foreground">
              <Database className="size-5" aria-hidden="true" />
            </div>
            <h2 className="text-sm font-semibold text-foreground">
              {knowledgeBases.length === 0
                ? "Create your first Knowledge Base"
                : "No Knowledge Bases match your filter"}
            </h2>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {knowledgeBases.length === 0
                ? "Pick a local private or commercial cloud embedding model, upload business PDFs/DOCX/CSV/Markdown files, and query them immediately."
                : "Try clearing your search term or switching the status filter."}
            </p>
            {knowledgeBases.length === 0 && canEdit && (
              <Button
                type="button"
                size="sm"
                onClick={() => handleOpenCreate()}
                className="mt-2 cursor-pointer"
              >
                <Plus aria-hidden="true" />
                New Knowledge Base
              </Button>
            )}
          </div>
        }
        footer={
          filteredKbs.length > 0 ? (
            <>
              <span className="tabular-nums">
                Showing {filteredKbs.length} of {knowledgeBases.length} knowledge bases
              </span>
              <span>Select a Knowledge Base to open Studio or test retrieval in Playground.</span>
            </>
          ) : undefined
        }
      >
        <table className="w-full min-w-[740px] border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-border bg-muted/30 text-[11px] font-medium text-muted-foreground">
              <th scope="col" className="px-4 py-2.5 font-medium">
                Knowledge Base
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                Embedding Index
              </th>
              <th scope="col" className="px-4 py-2.5 text-right font-medium">
                Docs
              </th>
              <th scope="col" className="px-4 py-2.5 text-right font-medium">
                Chunks
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                Chunking
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                Status
              </th>
              <th scope="col" className="px-4 py-2.5 text-right font-medium">
                Actions
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {filteredKbs.map((kb) => {
              const kbDisplay = resolveKbDisplayStatus(kb);
              const isReindexing = kbDisplay.state === "reindexing";
              const isIngesting = kbDisplay.state === "ingesting";
              const procDocs = kbDisplay.processingCount;
              const errDocs = kb.error_document_count || 0;

              return (
                <tr key={kb.id} className="transition-colors hover:bg-muted/40">
                  <td className="max-w-xs px-4 py-3 align-middle">
                    <Link
                      href={`/knowledge-bases/${kb.id}`}
                      className="block font-medium text-foreground transition-colors hover:text-primary"
                    >
                      <span className="block truncate text-[13px] font-semibold">
                        {kb.name}
                      </span>
                    </Link>
                    <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                      {kb.description || "No description provided."}
                    </p>
                  </td>
                  <td className="px-4 py-3 align-middle">
                    <div className="flex items-center gap-1.5">
                      <span className="max-w-[220px] truncate font-mono text-[11px] text-foreground">
                        {kb.embedding_model_id}
                      </span>
                      <Badge variant="outline" className="font-mono text-[10px]">
                        {kb.embedding_dim}d
                      </Badge>
                      <Badge variant="secondary" className="font-mono text-[10px]">
                        v{kb.active_index_version}
                      </Badge>
                    </div>
                  </td>
                  <td className="px-4 py-3 text-right align-middle font-mono text-xs text-foreground tabular-nums">
                    {(kb.document_count ?? 0).toLocaleString()}
                  </td>
                  <td className="px-4 py-3 text-right align-middle font-mono text-xs text-foreground tabular-nums">
                    {(kb.chunk_count ?? 0).toLocaleString()}
                  </td>
                  <td className="px-4 py-3 align-middle capitalize text-muted-foreground">
                    {kb.chunking_strategy.replace("_", " ")}
                  </td>
                  <td className="px-4 py-3 align-middle">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {isReindexing ? (
                        <Badge variant="warning">
                          <Loader2 className="animate-spin" aria-hidden="true" />
                          Re-indexing {kbDisplay.progress}%
                        </Badge>
                      ) : isIngesting ? (
                        <Badge variant="info">
                          <Loader2 className="animate-spin" aria-hidden="true" />
                          Ingesting ({procDocs})
                        </Badge>
                      ) : (
                        <Badge variant="success">Ready</Badge>
                      )}
                      {errDocs > 0 && (
                        <span className="inline-flex items-center gap-1 text-[11px] text-destructive tabular-nums">
                          <AlertTriangle className="size-3" aria-hidden="true" />
                          {errDocs} failed
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-right align-middle">
                    <div className="inline-flex items-center justify-end gap-1.5">
                      <Button
                        variant="ghost"
                        size="xs"
                        render={<Link href={`/playground?kb=${kb.id}`} />}
                      >
                        <MessageSquare aria-hidden="true" />
                        <span>Playground</span>
                      </Button>
                      <Button
                        variant="outline"
                        size="xs"
                        render={<Link href={`/knowledge-bases/${kb.id}`} />}
                      >
                        <span>Studio</span>
                        <ArrowRight aria-hidden="true" />
                      </Button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </DataTableShell>

      <Dialog open={isCreateOpen} onOpenChange={setIsCreateOpen}>
        <DialogContent className="flex flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl">
          <DialogHeader className="border-b border-border px-5 py-4">
            <DialogTitle>Create Knowledge Base</DialogTitle>
            <DialogDescription>
              Bind an embedding model and chunking strategy. New KBs automatically inherit your
              Workspace AI Defaults.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreateKb} className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <DialogBody className="space-y-4 px-5 py-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="kb-name" className="text-xs font-medium text-foreground">
                    Knowledge Base Name *
                  </Label>
                  <Input
                    id="kb-name"
                    required
                    minLength={2}
                    maxLength={100}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Employee Handbook & HR"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="kb-desc" className="text-xs font-medium text-foreground">
                    Description
                  </Label>
                  <Input
                    id="kb-desc"
                    maxLength={500}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Policies, SOPs, and onboarding docs"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-foreground">Embedding Model *</span>
                  {selectedModel && (
                    <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                      Selected: {selectedModel.id} ({selectedDim}d &middot; max{" "}
                      {selectedModel.max_tokens} tok)
                    </span>
                  )}
                </div>
                <EmbeddingModelPicker
                  models={embeddingModels}
                  loading={loadingModels}
                  selectedModelId={selectedModelId}
                  selectedConnectionId={selectedConnectionId}
                  selectedDim={selectedDim}
                  onSelect={({ model, dim, connectionId }) => {
                    setSelectedModelId(model.id);
                    setSelectedDim(dim);
                    setSelectedConnectionId(connectionId);
                  }}
                />
              </div>

              <div className="grid grid-cols-1 gap-3 pt-1 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <Label htmlFor="kb-strategy" className="text-xs font-medium text-foreground">
                    Chunking Strategy
                  </Label>
                  <SelectField
                    id="kb-strategy"
                    size="sm"
                    value={chunkStrategy}
                    onValueChange={(v) => setChunkStrategy(v as ChunkingStrategy)}
                    options={CHUNKING_OPTIONS}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="kb-chunk-size" className="text-xs font-medium text-foreground">
                    Chunk Size (tokens)
                  </Label>
                  <Input
                    id="kb-chunk-size"
                    type="number"
                    min={100}
                    max={4000}
                    value={chunkSize}
                    onChange={(e) => setChunkSize(Number(e.target.value) || 0)}
                    onBlur={(e) => {
                      const n = Number.parseInt(e.target.value, 10);
                      setChunkSize(Number.isNaN(n) ? 600 : Math.max(100, Math.min(4000, n)));
                    }}
                    className="tabular-nums"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label
                    htmlFor="kb-chunk-overlap"
                    className="text-xs font-medium text-foreground"
                  >
                    Chunk Overlap (tokens)
                  </Label>
                  <Input
                    id="kb-chunk-overlap"
                    type="number"
                    min={0}
                    max={Math.floor(chunkSize / 2)}
                    value={chunkOverlap}
                    onChange={(e) => setChunkOverlap(Number(e.target.value) || 0)}
                    onBlur={(e) => {
                      const n = Number.parseInt(e.target.value, 10);
                      setChunkOverlap(
                        Number.isNaN(n) ? 100 : Math.max(0, Math.min(Math.floor(chunkSize / 2), n))
                      );
                    }}
                    className="tabular-nums"
                  />
                </div>
              </div>

              {exceedsMaxTokens && selectedModel && (
                <StatusBanner
                  variant="warning"
                  action={
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => {
                        setChunkSize(recommendedChunkSize);
                        setChunkOverlap(
                          Math.min(chunkOverlap, Math.floor(recommendedChunkSize / 4))
                        );
                      }}
                      className="shrink-0 cursor-pointer"
                    >
                      Set to {recommendedChunkSize} tok
                    </Button>
                  }
                >
                  <strong>Chunk size ({chunkSize} tokens)</strong> exceeds{" "}
                  <span className="font-mono">{selectedModel.display_name}</span>&apos;s{" "}
                  <strong>{selectedModel.max_tokens}-token</strong> limit and will be truncated
                  during embedding.
                </StatusBanner>
              )}

              {createError && <StatusBanner variant="error">{createError}</StatusBanner>}
            </DialogBody>

            <DialogFooter className="mx-0 mb-0 px-5 py-3.5">
              <Button
                type="button"
                variant="outline"
                onClick={() => setIsCreateOpen(false)}
                className="cursor-pointer"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={creating || name.trim().length < 2}
                className="cursor-pointer"
              >
                {creating && <Loader2 className="animate-spin" aria-hidden="true" />}
                Create Knowledge Base
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </PageShell>
  );
}
