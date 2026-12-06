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
  Sparkles,
} from "lucide-react";
import { useWorkspace } from "@/context/workspace-context";
import { apiFetch } from "@/lib/api-client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PageHeader, PageShell, StatusBanner } from "@/components/layout/page-shell";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select";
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

  // Embedding catalog state
  const [embeddingModels, setEmbeddingModels] = useState<EmbeddingModel[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);

  // Create form state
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

        const targetModelId =
          preferred?.modelId ||
          (typeof activeWorkspace?.settings?.default_embedding_model_id === "string" &&
          activeWorkspace.settings.default_embedding_model_id
            ? activeWorkspace.settings.default_embedding_model_id
            : "intfloat/multilingual-e5-base");
        const targetConnId = preferred?.connectionId || null;

        const matched =
          (targetConnId
            ? list.find((m) => m.id === targetModelId && m.connection_id === targetConnId)
            : null) ||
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

  const exceedsMaxTokens = Boolean(
    selectedModel && chunkSize > selectedModel.max_tokens
  );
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
      setCreateError(
        err instanceof Error ? err.message : "Failed to create Knowledge Base."
      );
    } finally {
      setCreating(false);
    }
  };

  return (
    <PageShell width="standard">
      <Suspense fallback={null}>
        <CreateQueryParamSync onOpenCreate={handleOpenCreate} />
      </Suspense>

      <PageHeader
        title="Knowledge Bases"
        description="Create isolated multi-dimension vector indices, upload multi-format documents, and configure chunking and retrieval behavior."
        badge={
          activeWorkspace ? (
            <Badge variant="outline" className="text-xs font-normal">
              {activeWorkspace.name}
            </Badge>
          ) : null
        }
        actions={
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isLoadingKbs}
              onClick={() => void refreshKbs()}
              className="rounded-xl h-9 px-3 cursor-pointer"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 mr-1.5 ${isLoadingKbs ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
              Refresh
            </Button>
            {canEdit && (
              <Button
                type="button"
                size="sm"
                onClick={() => handleOpenCreate()}
                className="rounded-xl h-9 px-4 cursor-pointer"
              >
                <Plus className="w-4 h-4 mr-1.5" aria-hidden="true" />
                New Knowledge Base
              </Button>
            )}
          </div>
        }
      />

      {/* Filter Toolbar */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5">
        <div className="relative flex-1 max-w-md">
          <Search
            className="w-4 h-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2"
            aria-hidden="true"
          />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Filter knowledge bases"
            placeholder="Filter knowledge bases by name or embedding model…"
            className="pl-9 h-9 rounded-xl bg-card"
          />
        </div>

        <div className="inline-flex items-center rounded-xl border border-border bg-muted/40 p-0.5 gap-0.5 self-start">
          {(["all", "ready", "reindexing"] as const).map((status) => (
            <button
              key={status}
              type="button"
              onClick={() => setStatusFilter(status)}
              className={`px-3 py-1 rounded-lg text-xs font-medium capitalize transition-colors cursor-pointer ${
                statusFilter === status
                  ? "bg-card text-foreground shadow-xs border border-border/70"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {status === "reindexing" ? "Re-indexing" : status}
            </button>
          ))}
        </div>
      </div>

      {/* KB Card Grid */}
      {workspaceLoading || (isLoadingKbs && knowledgeBases.length === 0) ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {Array.from({ length: 3 }).map((_, idx) => (
            <Card key={idx} className="rounded-2xl border-border/80">
              <CardHeader className="space-y-2">
                <Skeleton className="h-5 w-44" />
                <Skeleton className="h-3.5 w-full" />
              </CardHeader>
              <CardContent className="space-y-3">
                <Skeleton className="h-6 w-48 rounded-lg" />
                <div className="grid grid-cols-3 gap-2">
                  <Skeleton className="h-12 rounded-xl" />
                  <Skeleton className="h-12 rounded-xl" />
                  <Skeleton className="h-12 rounded-xl" />
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      ) : filteredKbs.length === 0 ? (
        <Card className="rounded-2xl border-dashed border-border bg-card/50">
          <CardContent className="py-14 flex flex-col items-center justify-center text-center">
            <div className="w-12 h-12 rounded-2xl bg-primary/10 text-primary flex items-center justify-center mb-3">
              <Database className="w-6 h-6" />
            </div>
            <h2 className="text-base font-semibold text-foreground">
              {knowledgeBases.length === 0
                ? "Create your first Knowledge Base"
                : "No Knowledge Bases match your filter"}
            </h2>
            <p className="text-xs sm:text-sm text-muted-foreground max-w-md mt-1">
              {knowledgeBases.length === 0
                ? "Pick a local private or commercial cloud embedding model, upload business PDFs/DOCX/CSV/Markdown files, and query them immediately."
                : "Try clearing your search term or switching the status filter."}
            </p>
            {knowledgeBases.length === 0 && canEdit && (
              <Button
                type="button"
                onClick={() => handleOpenCreate()}
                className="mt-4 rounded-xl cursor-pointer"
              >
                <Plus className="w-4 h-4 mr-1.5" />
                New Knowledge Base
              </Button>
            )}
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {filteredKbs.map((kb) => {
            const kbDisplay = resolveKbDisplayStatus(kb);
            const isReindexing = kbDisplay.state === "reindexing";
            const isIngesting = kbDisplay.state === "ingesting";
            const procDocs = kbDisplay.processingCount;
            const errDocs = kb.error_document_count || 0;
            return (
              <Card
                key={kb.id}
                className="rounded-2xl border-border/80 bg-card shadow-xs hover:border-primary/40 transition-colors flex flex-col"
              >
                <CardHeader className="pb-3">
                  <div className="flex items-start justify-between gap-2">
                    <Link
                      href={`/knowledge-bases/${kb.id}`}
                      className="min-w-0 flex-1 group"
                    >
                      <CardTitle className="text-base font-semibold text-foreground group-hover:text-primary transition-colors truncate">
                        {kb.name}
                      </CardTitle>
                    </Link>

                    {isReindexing ? (
                      <Badge
                        variant="outline"
                        className="bg-gold-soft text-gold border-gold/30 text-[11px] shrink-0"
                      >
                        <Loader2 className="w-3 h-3 mr-1 animate-spin" aria-hidden="true" />
                        Re-indexing {kbDisplay.progress}%
                      </Badge>
                    ) : isIngesting ? (
                      <Badge
                        variant="outline"
                        className="bg-blue-soft text-blue-text border-blue-text/30 text-[11px] shrink-0"
                      >
                        <Loader2 className="w-3 h-3 mr-1 animate-spin" aria-hidden="true" />
                        Ingesting ({procDocs})
                      </Badge>
                    ) : (
                      <Badge
                        variant="outline"
                        className="bg-green-soft text-green border-green/30 text-[11px] shrink-0"
                      >
                        Ready
                      </Badge>
                    )}
                  </div>
                  <CardDescription className="text-xs line-clamp-2 min-h-[2rem]">
                    {kb.description || "No description provided."}
                  </CardDescription>
                </CardHeader>

                <CardContent className="space-y-3 flex-1">
                  {/* Embedding model & index version pill */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge
                      variant="outline"
                      className="text-[11px] font-mono bg-muted/40 max-w-full truncate"
                    >
                      <Cpu className="w-3 h-3 mr-1 text-primary shrink-0" />
                      <span className="truncate">
                        {kb.embedding_model_id} · {kb.embedding_dim}d
                      </span>
                    </Badge>
                    <Badge variant="secondary" className="text-[10px] font-mono">
                      v{kb.active_index_version}
                    </Badge>
                  </div>

                  {/* Stats strip */}
                  <div className="grid grid-cols-3 gap-2 pt-1">
                    <div className="rounded-xl border border-border/60 bg-muted/25 px-2.5 py-2">
                      <p className="text-[10px] text-muted-foreground flex items-center gap-1">
                        <FileText className="w-3 h-3" /> Docs
                      </p>
                      <p className="text-sm font-semibold text-foreground tabular-nums mt-0.5">
                        {kb.document_count ?? 0}
                      </p>
                    </div>
                    <div className="rounded-xl border border-border/60 bg-muted/25 px-2.5 py-2">
                      <p className="text-[10px] text-muted-foreground flex items-center gap-1">
                        <Layers className="w-3 h-3" /> Chunks
                      </p>
                      <p className="text-sm font-semibold text-foreground tabular-nums mt-0.5">
                        {(kb.chunk_count ?? 0).toLocaleString()}
                      </p>
                    </div>
                    <div className="rounded-xl border border-border/60 bg-muted/25 px-2.5 py-2">
                      <p className="text-[10px] text-muted-foreground flex items-center gap-1">
                        <Sparkles className="w-3 h-3" /> Strategy
                      </p>
                      <p className="text-xs font-medium text-foreground capitalize mt-1 truncate">
                        {kb.chunking_strategy.replace("_", " ")}
                      </p>
                    </div>
                  </div>

                  {(procDocs > 0 || errDocs > 0) && (
                    <div className="flex items-center gap-2 text-[11px] flex-wrap">
                      {procDocs > 0 && (
                        <span className="inline-flex items-center gap-1 text-blue-text">
                          <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                          {procDocs} ingesting
                        </span>
                      )}
                      {errDocs > 0 && (
                        <span className="inline-flex items-center gap-1 text-destructive">
                          <AlertTriangle className="w-3 h-3" />
                          {errDocs} failed
                        </span>
                      )}
                    </div>
                  )}
                </CardContent>

                <CardFooter className="border-t border-border/60 pt-3 pb-3 flex items-center justify-between gap-2 bg-muted/15">
                  <Link href={`/playground?kb=${kb.id}`}>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-8 text-xs rounded-lg cursor-pointer"
                    >
                      <MessageSquare className="w-3.5 h-3.5 mr-1.5" />
                      Playground
                    </Button>
                  </Link>
                  <Link href={`/knowledge-bases/${kb.id}`}>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-8 text-xs rounded-lg cursor-pointer"
                    >
                      Open Studio
                      <ArrowRight className="w-3.5 h-3.5 ml-1" />
                    </Button>
                  </Link>
                </CardFooter>
              </Card>
            );
          })}
        </div>
      )}

      {/* Create Knowledge Base Modal */}
      <Dialog open={isCreateOpen} onOpenChange={setIsCreateOpen}>
        <DialogContent className="sm:max-w-2xl p-0 flex flex-col overflow-hidden bg-card border-border rounded-2xl">
          <DialogHeader className="p-5 pb-4 border-b border-border/60">
            <DialogTitle>Create Knowledge Base</DialogTitle>
            <DialogDescription>
              Bind an embedding model and chunking strategy. New KBs automatically inherit your
              Workspace AI Defaults.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreateKb} className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <DialogBody className="p-5 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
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
                    className="rounded-xl h-9"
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
                    className="rounded-xl h-9"
                  />
                </div>
              </div>

              {/* Interactive Embedding Model Picker */}
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-foreground">Embedding Model *</span>
                  {selectedModel && (
                    <span className="text-[11px] font-mono text-muted-foreground">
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

              {/* Chunking Configuration */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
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
                    className="rounded-xl h-9 text-xs"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="kb-chunk-overlap" className="text-xs font-medium text-foreground">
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
                    className="rounded-xl h-9 text-xs"
                  />
                </div>
              </div>

              {exceedsMaxTokens && selectedModel && (
                <StatusBanner
                  variant="warning"
                  action={
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setChunkSize(recommendedChunkSize);
                        setChunkOverlap(
                          Math.min(chunkOverlap, Math.floor(recommendedChunkSize / 4))
                        );
                      }}
                      className="h-7 text-[11px] rounded-lg shrink-0 cursor-pointer"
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

            <DialogFooter className="mx-0 mb-0 p-4 bg-muted/30 border-t border-border">
              <Button
                type="button"
                variant="outline"
                onClick={() => setIsCreateOpen(false)}
                className="rounded-xl cursor-pointer"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={creating || name.trim().length < 2}
                className="rounded-xl cursor-pointer"
              >
                {creating && <Loader2 className="w-4 h-4 mr-1.5 animate-spin" aria-hidden="true" />}
                Create Knowledge Base
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </PageShell>
  );
}
