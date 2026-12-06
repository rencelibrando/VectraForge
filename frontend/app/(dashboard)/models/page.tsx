"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Cpu,
  Database,
  Edit3,
  KeyRound,
  Layers,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Search,
  Server,
  Sparkles,
  Star,
  Trash2,
} from "lucide-react";
import { useWorkspace } from "@/context/workspace-context";
import { apiFetch } from "@/lib/api-client";
import { getProviderLabel } from "@/lib/llm-provider-presets";
import { EmbeddingCatalogTab } from "@/components/models/embedding-catalog-tab";
import { LLMConnectionModal } from "@/components/models/llm-connection-modal";
import { PageHeader, PageShell, ReadOnlyNotice } from "@/components/layout/page-shell";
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
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type {
  EmbeddingModel,
  EmbeddingModelsCatalogResponse,
  EmbeddingModelsRuntimeInfo,
  LLMConnection,
  LLMConnectionPurpose,
  LLMConnectionTestResult,
} from "@/types/rag-contracts";

const PURPOSE_SECTIONS: Array<{
  purpose: LLMConnectionPurpose;
  title: string;
  description: string;
}> = [
  {
    purpose: "chat",
    title: "Chat LLMs",
    description:
      "Commercial cloud APIs, local runtimes (LM Studio, Ollama, vLLM), and custom BYOM REST/SSE endpoints.",
  },
  {
    purpose: "embedding",
    title: "Custom Embedding APIs",
    description:
      "Workspace-scoped OpenAI-compatible, cloud BYOK, or self-hosted embedding endpoints with verified vector dimensions.",
  },
  {
    purpose: "rerank",
    title: "Reranker APIs",
    description:
      "Optional second-stage neural rerankers (Cohere, Jina, or custom endpoints) used in KB retrieval pipelines.",
  },
];

function formatRelativeTime(iso: string | null): string {
  if (!iso) return "Never tested";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "Unknown";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return `${Math.floor(diffHr / 24)}d ago`;
}

export default function ModelsPage() {
  const { activeWorkspace, activeWorkspaceId, activeRole, canAdmin, canEdit } =
    useWorkspace();

  const [activeTab, setActiveTab] = useState<"connections" | "catalog">("connections");
  const [connections, setConnections] = useState<LLMConnection[]>([]);
  const [loadingConnections, setLoadingConnections] = useState(true);
  const [connectionsError, setConnectionsError] = useState<string | null>(null);

  const [catalogModels, setCatalogModels] = useState<EmbeddingModel[]>([]);
  const [catalogRuntime, setCatalogRuntime] = useState<EmbeddingModelsRuntimeInfo | null>(
    null
  );
  const [loadingCatalog, setLoadingCatalog] = useState(true);
  const [isPlatformOwner, setIsPlatformOwner] = useState(false);

  const [search, setSearch] = useState("");
  const [purposeFilter, setPurposeFilter] = useState<"all" | LLMConnectionPurpose>("all");

  const [modalOpen, setModalOpen] = useState(false);
  const [editingConn, setEditingConn] = useState<LLMConnection | null>(null);

  const [testingId, setTestingId] = useState<string | null>(null);
  const [inlineTestResults, setInlineTestResults] = useState<
    Record<string, LLMConnectionTestResult>
  >({});

  const [deleteTarget, setDeleteTarget] = useState<LLMConnection | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    if (!activeWorkspaceId) return;
    setLoadingConnections(true);
    setLoadingCatalog(true);
    setConnectionsError(null);

    try {
      const [connRes, embRes, adminRes] = await Promise.all([
        apiFetch<{ connections: LLMConnection[] }>("/api/llm-connections", {
          workspaceId: activeWorkspaceId,
        }),
        apiFetch<EmbeddingModelsCatalogResponse>("/api/models/embeddings", {
          workspaceId: activeWorkspaceId,
        }),
        apiFetch<{ is_platform_owner: boolean }>("/api/admin/me", {
          skipWorkspace: true,
        }).catch(() => ({ is_platform_owner: false })),
      ]);
      setConnections(Array.isArray(connRes?.connections) ? connRes.connections : []);
      setCatalogModels(Array.isArray(embRes?.models) ? embRes.models : []);
      setCatalogRuntime(embRes?.runtime || null);
      setIsPlatformOwner(Boolean(adminRes?.is_platform_owner));
    } catch (err) {
      setConnectionsError(
        err instanceof Error ? err.message : "Failed to load model connections."
      );
    } finally {
      setLoadingConnections(false);
      setLoadingCatalog(false);
    }
  }, [activeWorkspaceId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const filteredConnections = useMemo(() => {
    const q = search.trim().toLowerCase();
    return connections.filter((conn) => {
      if (purposeFilter !== "all" && conn.purpose !== purposeFilter) return false;
      if (!q) return true;
      return (
        conn.name.toLowerCase().includes(q) ||
        conn.provider.toLowerCase().includes(q) ||
        conn.model_id.toLowerCase().includes(q) ||
        (conn.base_url || "").toLowerCase().includes(q)
      );
    });
  }, [connections, search, purposeFilter]);

  const counts = useMemo(() => {
    const chatCount = connections.filter((c) => c.purpose === "chat").length;
    const embCount = connections.filter((c) => c.purpose === "embedding").length;
    const readyCatalog = catalogModels.filter((m) => m.is_ready).length;
    return {
      total: connections.length,
      chat: chatCount,
      embedding: embCount,
      readyCatalog,
    };
  }, [connections, catalogModels]);

  const handleOpenCreate = () => {
    if (!canAdmin) return;
    setEditingConn(null);
    setModalOpen(true);
  };

  const handleOpenEdit = (conn: LLMConnection) => {
    if (!canAdmin) return;
    setEditingConn(conn);
    setModalOpen(true);
  };

  const handleInlineTest = async (conn: LLMConnection) => {
    if (!activeWorkspaceId || !canAdmin) return;
    setTestingId(conn.id);
    try {
      const res = await apiFetch<LLMConnectionTestResult>(
        `/api/llm-connections/${conn.id}/test`,
        {
          method: "POST",
          workspaceId: activeWorkspaceId,
          json: { persist_result: true },
        }
      );
      setInlineTestResults((prev) => ({ ...prev, [conn.id]: res }));
      if (res.connection) {
        setConnections((prev) =>
          prev.map((item) =>
            item.id === conn.id
              ? { ...res.connection!, usage_count: item.usage_count }
              : item
          )
        );
      } else {
        await loadData();
      }
    } catch (err) {
      setInlineTestResults((prev) => ({
        ...prev,
        [conn.id]: {
          ok: false,
          latency_ms: 0,
          models: [],
          discovered_dimensions: null,
          error_code: "TEST_FAILED",
          error: err instanceof Error ? err.message : "Connection test failed.",
        },
      }));
    } finally {
      setTestingId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || !activeWorkspaceId) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await apiFetch(`/api/llm-connections/${deleteTarget.id}`, {
        method: "DELETE",
        workspaceId: activeWorkspaceId,
      });
      setDeleteTarget(null);
      await loadData();
    } catch (err) {
      setDeleteError(
        err instanceof Error ? err.message : "Failed to delete model connection."
      );
    } finally {
      setDeleting(false);
    }
  };

  return (
    <PageShell width="standard">
      <PageHeader
        title="Models & APIs"
        description="Connect encrypted cloud LLMs, self-hosted inference runtimes, and custom BYOM endpoints, or browse the searchable embedding catalog."
        badge={
          activeWorkspace ? (
            <Badge variant="outline" className="text-xs font-normal">
              {activeWorkspace.name}
            </Badge>
          ) : null
        }
        actions={
          <>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void loadData()}
              disabled={loadingConnections}
              className="rounded-xl cursor-pointer"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 mr-1.5 ${loadingConnections ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
              Refresh
            </Button>
            {canAdmin && (
              <Button size="sm" onClick={handleOpenCreate} className="rounded-xl cursor-pointer">
                <Plus className="w-4 h-4 mr-1.5" aria-hidden="true" />
                Add Model Connection
              </Button>
            )}
          </>
        }
      />

      {!canAdmin && (
        <ReadOnlyNotice roleLabel={activeRole} scope="encrypted model connections" />
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Card>
          <CardHeader className="pb-1.5 pt-3.5 px-4">
            <CardDescription className="text-xs flex items-center gap-1.5">
              <Server className="w-3.5 h-3.5 text-primary" />
              Connected APIs
            </CardDescription>
            <CardTitle className="text-2xl font-bold">{counts.total}</CardTitle>
          </CardHeader>
          <CardContent className="pb-3.5 px-4 text-[11px] text-muted-foreground">
            AES-256-GCM workspace-scoped credentials
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-1.5 pt-3.5 px-4">
            <CardDescription className="text-xs flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-primary" />
              Chat LLMs
            </CardDescription>
            <CardTitle className="text-2xl font-bold">{counts.chat}</CardTitle>
          </CardHeader>
          <CardContent className="pb-3.5 px-4 text-[11px] text-muted-foreground">
            Cloud, local GPU, and custom HTTP/SSE
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-1.5 pt-3.5 px-4">
            <CardDescription className="text-xs flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-primary" />
              Custom Embeddings
            </CardDescription>
            <CardTitle className="text-2xl font-bold">{counts.embedding}</CardTitle>
          </CardHeader>
          <CardContent className="pb-3.5 px-4 text-[11px] text-muted-foreground">
            Auto-discovered 384d to 3072d endpoints
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-1.5 pt-3.5 px-4">
            <CardDescription className="text-xs flex items-center gap-1.5">
              <Cpu className="w-3.5 h-3.5 text-primary" />
              Ready Embedding Models
            </CardDescription>
            <CardTitle className="text-2xl font-bold">
              {counts.readyCatalog}
              <span className="text-sm font-normal text-muted-foreground">
                {" "}
                / {catalogModels.length}
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent className="pb-3.5 px-4 text-[11px] text-muted-foreground">
            Local private + connected cloud models
          </CardContent>
        </Card>
      </div>

      <Tabs
        value={activeTab}
        onValueChange={(val) => setActiveTab(val as "connections" | "catalog")}
        className="space-y-4"
      >
        <TabsList>
          <TabsTrigger value="connections">
            LLM &amp; Custom Model APIs ({connections.length})
          </TabsTrigger>
          <TabsTrigger value="catalog">
            Embedding Models Catalog ({catalogModels.length})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="connections" className="space-y-5">
          <div className="flex flex-col sm:flex-row gap-2.5">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label="Filter model connections"
                placeholder="Search connections by name, provider, model ID, or URL…"
                className="pl-9 h-9"
              />
            </div>

            <div className="inline-flex items-center rounded-lg border border-border bg-muted/40 p-0.5 gap-0.5">
              {(["all", "chat", "embedding", "rerank"] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  onClick={() => setPurposeFilter(option)}
                  className={
                    purposeFilter === option
                      ? "px-2.5 py-1 rounded-md text-xs font-medium bg-card text-foreground shadow-xs border border-border/70 cursor-pointer"
                      : "px-2.5 py-1 rounded-md text-xs font-medium text-muted-foreground hover:text-foreground cursor-pointer"
                  }
                >
                  {option === "all"
                    ? "All"
                    : option === "chat"
                    ? "Chat LLMs"
                    : option === "embedding"
                    ? "Embeddings"
                    : "Rerankers"}
                </button>
              ))}
            </div>
          </div>

          {connectionsError && (
            <div className="rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-xs text-destructive">
              {connectionsError}
            </div>
          )}

          {loadingConnections ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {Array.from({ length: 4 }).map((_, idx) => (
                <Skeleton key={idx} className="h-44 rounded-xl" />
              ))}
            </div>
          ) : filteredConnections.length === 0 ? (
            <Card className="border-dashed">
              <CardContent className="py-12 text-center space-y-3">
                <Server className="w-9 h-9 mx-auto text-muted-foreground/70" />
                <div>
                  <p className="text-sm font-semibold text-foreground">
                    {connections.length === 0
                      ? "No model connections configured yet"
                      : "No connections match your filter"}
                  </p>
                  <p className="text-xs text-muted-foreground mt-1 max-w-md mx-auto">
                    Add OpenAI, Anthropic, Google Gemini, local LM Studio/Ollama, or a
                    custom BYOM HTTP/SSE API with workspace-encrypted credentials.
                  </p>
                </div>
                {canAdmin && connections.length === 0 && (
                  <Button size="sm" onClick={handleOpenCreate}>
                    <Plus className="w-4 h-4 mr-1.5" />
                    Add First Model Connection
                  </Button>
                )}
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-6">
              {PURPOSE_SECTIONS.filter(
                (sec) => purposeFilter === "all" || purposeFilter === sec.purpose
              ).map((section) => {
                const sectionItems = filteredConnections.filter(
                  (c) => c.purpose === section.purpose
                );
                if (sectionItems.length === 0) return null;

                return (
                  <section key={section.purpose} className="space-y-3">
                    <div>
                      <h2 className="text-sm font-semibold text-foreground">
                        {section.title} ({sectionItems.length})
                      </h2>
                      <p className="text-xs text-muted-foreground">{section.description}</p>
                    </div>

                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
                      {sectionItems.map((conn) => {
                        const liveProbe = inlineTestResults[conn.id];
                        const isTesting = testingId === conn.id;
                        const status = liveProbe
                          ? liveProbe.ok
                            ? "ok"
                            : "error"
                          : conn.last_test_status;

                        return (
                          <Card key={conn.id} className="flex flex-col justify-between">
                            <CardHeader className="pb-2.5">
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    <CardTitle className="text-sm truncate">
                                      {conn.name}
                                    </CardTitle>
                                    {conn.is_default && (
                                      <Badge
                                        variant="secondary"
                                        className="text-[10px] h-4 px-1.5 bg-primary/10 text-primary border-primary/20"
                                      >
                                        <Star className="w-2.5 h-2.5 mr-0.5 fill-current" />
                                        Default
                                      </Badge>
                                    )}
                                  </div>
                                  <CardDescription className="text-xs font-mono mt-0.5 truncate">
                                    {conn.model_id}
                                  </CardDescription>
                                </div>

                                <Badge variant="outline" className="text-[10px] shrink-0">
                                  {getProviderLabel(conn.provider)}
                                </Badge>
                              </div>
                            </CardHeader>

                            <CardContent className="pb-3 space-y-2.5 text-xs">
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                                <span className="inline-flex items-center gap-1 font-mono">
                                  <KeyRound className="w-3 h-3" />
                                  {conn.api_key_hint || "No key"}
                                </span>

                                {conn.purpose === "chat" && (
                                  <span className="font-mono">
                                    {conn.context_window_tokens.toLocaleString()} ctx
                                  </span>
                                )}

                                {conn.purpose === "embedding" && (
                                  <span className="font-mono">
                                    {conn.embedding_dim
                                      ? `${conn.embedding_dim}d`
                                      : "Dim unprobed"}
                                  </span>
                                )}

                                {typeof conn.usage_count === "number" &&
                                  conn.usage_count > 0 && (
                                    <span className="inline-flex items-center gap-1">
                                      <Database className="w-3 h-3" />
                                      Used by {conn.usage_count} KB
                                      {conn.usage_count === 1 ? "" : "s"}
                                    </span>
                                  )}
                              </div>

                              {conn.base_url && (
                                <p className="text-[11px] font-mono text-muted-foreground truncate bg-muted/40 rounded-md px-2 py-1">
                                  {conn.base_url}
                                </p>
                              )}

                              <div className="flex items-center justify-between gap-2 pt-0.5">
                                {status === "ok" ? (
                                  <Badge
                                    variant="outline"
                                    className="bg-green-soft text-green border-green/30 text-[10px]"
                                  >
                                    <CheckCircle2 className="w-3 h-3 mr-1" aria-hidden="true" />
                                    {liveProbe
                                      ? `OK (${liveProbe.latency_ms}ms)`
                                      : "Last test: OK"}
                                  </Badge>
                                ) : status === "error" ? (
                                  <Badge
                                    variant="outline"
                                    className="text-destructive border-destructive/40 text-[10px]"
                                  >
                                    <AlertTriangle className="w-3 h-3 mr-1" />
                                    {liveProbe?.error_code || "Last test: Error"}
                                  </Badge>
                                ) : (
                                  <Badge
                                    variant="outline"
                                    className="text-muted-foreground text-[10px]"
                                  >
                                    <Clock className="w-3 h-3 mr-1" />
                                    Untested
                                  </Badge>
                                )}

                                <span className="text-[11px] text-muted-foreground">
                                  {formatRelativeTime(conn.last_tested_at)}
                                </span>
                              </div>

                              {(liveProbe?.error || conn.last_test_error) &&
                                status === "error" && (
                                  <p className="text-[11px] text-destructive bg-destructive/10 border border-destructive/20 rounded-lg px-2.5 py-1.5 break-words">
                                    {liveProbe?.error || conn.last_test_error}
                                  </p>
                                )}
                            </CardContent>

                            {canAdmin && (
                              <CardFooter className="pt-2 border-t border-border/60 flex items-center justify-between gap-2">
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-7 text-xs"
                                  disabled={isTesting}
                                  onClick={() => void handleInlineTest(conn)}
                                >
                                  {isTesting ? (
                                    <Loader2 className="w-3.5 h-3.5 mr-1 animate-spin" />
                                  ) : (
                                    <Play className="w-3.5 h-3.5 mr-1" />
                                  )}
                                  Test
                                </Button>

                                <div className="flex items-center gap-1">
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    className="h-7 text-xs"
                                    onClick={() => handleOpenEdit(conn)}
                                  >
                                    <Edit3 className="w-3.5 h-3.5 mr-1" />
                                    Edit
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    aria-label={`Delete ${conn.name}`}
                                    className="h-7 text-xs text-muted-foreground hover:text-destructive"
                                    onClick={() => {
                                      setDeleteError(null);
                                      setDeleteTarget(conn);
                                    }}
                                  >
                                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                                  </Button>
                                </div>
                              </CardFooter>
                            )}
                          </Card>
                        );
                      })}
                    </div>
                  </section>
                );
              })}
            </div>
          )}
        </TabsContent>

        <TabsContent value="catalog">
          <EmbeddingCatalogTab
            models={catalogModels}
            runtime={catalogRuntime}
            loading={loadingCatalog}
            canEdit={canEdit}
            isPlatformOwner={isPlatformOwner}
            onModelDownloaded={loadData}
          />
        </TabsContent>
      </Tabs>

      {activeWorkspaceId && (
        <LLMConnectionModal
          open={modalOpen}
          onOpenChange={setModalOpen}
          workspaceId={activeWorkspaceId}
          editingConnection={editingConn}
          onSaved={loadData}
        />
      )}

      <Dialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteTarget(null);
            setDeleteError(null);
          }
        }}
      >
        <DialogContent className="sm:max-w-md p-0 flex flex-col overflow-hidden bg-card border-border rounded-2xl">
          <DialogHeader className="p-5 pb-4 border-b border-border/60">
            <DialogTitle>Delete Model Connection</DialogTitle>
            <DialogDescription className="text-xs mt-1">
              Permanently remove <strong>{deleteTarget?.name}</strong> and its encrypted
              API key from this workspace. Embedding connections actively used by a
              Knowledge Base cannot be deleted until that Knowledge Base is re-indexed or
              removed.
            </DialogDescription>
          </DialogHeader>

          {deleteError && (
            <DialogBody className="p-5">
              <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive-soft px-3 py-2 text-xs text-destructive">
                {deleteError}
              </p>
            </DialogBody>
          )}

          <DialogFooter className="mx-0 mb-0 p-4 bg-muted/30 border-t border-border">
            <Button
              variant="ghost"
              onClick={() => setDeleteTarget(null)}
              disabled={deleting}
              className="rounded-xl cursor-pointer"
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => void handleConfirmDelete()}
              disabled={deleting}
              className="rounded-xl cursor-pointer"
            >
              {deleting && <Loader2 className="w-4 h-4 mr-1.5 animate-spin" aria-hidden="true" />}
              Delete Connection
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageShell>
  );
}
