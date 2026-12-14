"use client";

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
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
import {
  DataTableShell,
  FilterToolbar,
  MetricStrip,
  MetricStripItem,
  PageHeader,
  PageShell,
  ReadOnlyNotice,
  StatusBanner,
} from "@/components/layout/page-shell";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SegmentedControlField } from "@/components/ui/segmented-control";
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

const PURPOSE_FILTER_OPTIONS = [
  { value: "all" as const, label: "All" },
  { value: "chat" as const, label: "Chat LLMs" },
  { value: "embedding" as const, label: "Embeddings" },
  { value: "rerank" as const, label: "Rerankers" },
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
  return (
    <Suspense fallback={null}>
      <ModelsPageContent />
    </Suspense>
  );
}

function ModelsPageContent() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const initialTab = searchParams.get("tab") === "catalog" ? "catalog" : "connections";

  const {
    activeWorkspace,
    activeWorkspaceId,
    activeRole,
    canAdmin,
    canEdit,
    refreshWorkspaces,
    refreshKbs,
    updateWorkspace,
  } = useWorkspace();

  const [activeTab, setActiveTab] = useState<"connections" | "catalog">(initialTab);
  const [connections, setConnections] = useState<LLMConnection[]>([]);
  const [loadingConnections, setLoadingConnections] = useState(true);
  const [connectionsError, setConnectionsError] = useState<string | null>(null);

  const [catalogModels, setCatalogModels] = useState<EmbeddingModel[]>([]);
  const [catalogRuntime, setCatalogRuntime] = useState<EmbeddingModelsRuntimeInfo | null>(null);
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
  const [settingDefaultId, setSettingDefaultId] = useState<string | null>(null);
  const [settingDefaultEmbedKey, setSettingDefaultEmbedKey] = useState<string | null>(null);

  const handleTabChange = (val: string) => {
    const next = val === "catalog" ? "catalog" : "connections";
    setActiveTab(next);
    const params = new URLSearchParams(searchParams.toString());
    if (next === "connections") params.delete("tab");
    else params.set("tab", next);
    const qs = params.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };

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
          workspaceId: activeWorkspaceId,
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
      await Promise.all([
        loadData(),
        refreshWorkspaces(activeWorkspaceId),
        refreshKbs(activeWorkspaceId),
      ]);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "Failed to delete model connection.");
    } finally {
      setDeleting(false);
    }
  };

  const handleSetDefaultConnection = async (conn: LLMConnection) => {
    if (!activeWorkspaceId || !canAdmin) return;
    setSettingDefaultId(conn.id);
    setConnectionsError(null);
    try {
      await apiFetch(`/api/llm-connections/${conn.id}`, {
        method: "PATCH",
        workspaceId: activeWorkspaceId,
        json: { is_default: true },
      });
      await Promise.all([
        loadData(),
        refreshWorkspaces(activeWorkspaceId),
        refreshKbs(activeWorkspaceId),
      ]);
    } catch (err) {
      setConnectionsError(
        err instanceof Error ? err.message : "Failed to set workspace default model."
      );
    } finally {
      setSettingDefaultId(null);
    }
  };

  const handleSetDefaultEmbeddingModel = async (model: EmbeddingModel) => {
    if (!activeWorkspaceId || !canAdmin) return;
    const key = model.connection_id ? `${model.id}::${model.connection_id}` : model.id;
    setSettingDefaultEmbedKey(key);
    setConnectionsError(null);
    try {
      const isCustomConn = Boolean(model.metadata?.is_workspace_connection && model.connection_id);
      await updateWorkspace(activeWorkspaceId, {
        settings: {
          default_embedding_model_id: model.id,
          default_embedding_connection_id: isCustomConn ? model.connection_id || null : null,
        },
      });
      await Promise.all([loadData(), refreshKbs(activeWorkspaceId)]);
    } catch (err) {
      setConnectionsError(
        err instanceof Error ? err.message : "Failed to set default embedding model."
      );
    } finally {
      setSettingDefaultEmbedKey(null);
    }
  };

  return (
    <PageShell width="wide">
      <PageHeader
        title="Models & APIs"
        description="Connect encrypted cloud LLMs, self-hosted inference runtimes, and custom BYOM endpoints, or browse the searchable embedding catalog."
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
              variant="outline"
              size="sm"
              onClick={() => void loadData()}
              disabled={loadingConnections}
              className="cursor-pointer"
            >
              <RefreshCw
                className={loadingConnections ? "animate-spin" : undefined}
                aria-hidden="true"
              />
              Refresh
            </Button>
            {canAdmin && (
              <Button size="sm" onClick={handleOpenCreate} className="cursor-pointer">
                <Plus aria-hidden="true" />
                Add Model Connection
              </Button>
            )}
          </>
        }
      />

      {!canAdmin && (
        <ReadOnlyNotice roleLabel={activeRole} scope="encrypted model connections" />
      )}

      <MetricStrip columns={4}>
        <MetricStripItem
          label="Connected APIs"
          value={counts.total.toLocaleString()}
          subtext="AES-256-GCM workspace-scoped"
          icon={<Server className="size-3.5" aria-hidden="true" />}
        />
        <MetricStripItem
          label="Chat LLMs"
          value={counts.chat.toLocaleString()}
          subtext="Cloud, local GPU, custom HTTP/SSE"
          icon={<Sparkles className="size-3.5" aria-hidden="true" />}
        />
        <MetricStripItem
          label="Custom Embeddings"
          value={counts.embedding.toLocaleString()}
          subtext="384d to 3072d endpoints"
          icon={<Layers className="size-3.5" aria-hidden="true" />}
        />
        <MetricStripItem
          label="Ready Embedding Models"
          value={`${counts.readyCatalog} / ${catalogModels.length}`}
          subtext="Local private + connected cloud"
          icon={<Cpu className="size-3.5" aria-hidden="true" />}
        />
      </MetricStrip>

      <Tabs value={activeTab} onValueChange={handleTabChange}>
        <TabsList>
          <TabsTrigger value="connections">
            LLM &amp; Custom Model APIs ({connections.length})
          </TabsTrigger>
          <TabsTrigger value="catalog">
            Embedding Models Catalog ({catalogModels.length})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="connections" className="space-y-4">
          <FilterToolbar>
            <div className="relative w-full max-w-md flex-1">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label="Filter model connections"
                placeholder="Search connections by name, provider, model ID, or URL…"
                className="bg-card pl-8"
              />
            </div>

            <SegmentedControlField
              ariaLabel="Filter model connections by purpose"
              value={purposeFilter}
              onValueChange={setPurposeFilter}
              options={PURPOSE_FILTER_OPTIONS}
            />
          </FilterToolbar>

          {connectionsError && <StatusBanner variant="error">{connectionsError}</StatusBanner>}

          {loadingConnections ? (
            <DataTableShell
              loading
              loadingState={
                <div className="space-y-3">
                  {Array.from({ length: 4 }).map((_, idx) => (
                    <Skeleton key={idx} className="h-12 w-full" />
                  ))}
                </div>
              }
            />
          ) : filteredConnections.length === 0 ? (
            <DataTableShell
              empty
              emptyState={
                <div className="mx-auto flex max-w-md flex-col items-center gap-2">
                  <Server className="size-6 text-muted-foreground" aria-hidden="true" />
                  <p className="text-sm font-semibold text-foreground">
                    {connections.length === 0
                      ? "No model connections configured yet"
                      : "No connections match your filter"}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Add OpenAI, Anthropic, Google Gemini, local LM Studio/Ollama, or a custom BYOM
                    HTTP/SSE API with workspace-encrypted credentials.
                  </p>
                  {canAdmin && connections.length === 0 && (
                    <Button size="sm" onClick={handleOpenCreate} className="mt-2 cursor-pointer">
                      <Plus aria-hidden="true" />
                      Add First Model Connection
                    </Button>
                  )}
                </div>
              }
            />
          ) : (
            <div className="space-y-4">
              {PURPOSE_SECTIONS.filter(
                (sec) => purposeFilter === "all" || purposeFilter === sec.purpose
              ).map((section) => {
                const sectionItems = filteredConnections.filter(
                  (c) => c.purpose === section.purpose
                );
                if (sectionItems.length === 0) return null;

                return (
                  <DataTableShell
                    key={section.purpose}
                    header={
                      <div>
                        <h2 className="text-xs font-semibold text-foreground tabular-nums">
                          {section.title} ({sectionItems.length})
                        </h2>
                        <p className="text-[11px] text-muted-foreground">{section.description}</p>
                      </div>
                    }
                  >
                    <table className="w-full min-w-[780px] border-collapse text-left text-xs">
                      <thead>
                        <tr className="border-b border-border bg-muted/30 text-[11px] font-medium text-muted-foreground">
                          <th scope="col" className="px-4 py-2.5 font-medium">
                            Connection / Model
                          </th>
                          <th scope="col" className="px-4 py-2.5 font-medium">
                            Provider
                          </th>
                          <th scope="col" className="px-4 py-2.5 font-medium">
                            Credentials &amp; Specs
                          </th>
                          <th scope="col" className="px-4 py-2.5 font-medium">
                            Health
                          </th>
                          {canAdmin && (
                            <th scope="col" className="px-4 py-2.5 text-right font-medium">
                              Actions
                            </th>
                          )}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {sectionItems.map((conn) => {
                          const liveProbe = inlineTestResults[conn.id];
                          const isTesting = testingId === conn.id;
                          const status = liveProbe
                            ? liveProbe.ok
                              ? "ok"
                              : "error"
                            : conn.last_test_status;

                          return (
                            <tr key={conn.id} className="transition-colors hover:bg-muted/40">
                              <td className="max-w-xs px-4 py-3 align-middle">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="truncate text-[13px] font-semibold text-foreground">
                                    {conn.name}
                                  </span>
                                  {conn.is_default && (
                                    <Badge variant="info" className="text-[10px]">
                                      <Star className="fill-current" aria-hidden="true" />
                                      Default
                                    </Badge>
                                  )}
                                </div>
                                <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
                                  {conn.model_id}
                                </p>
                                {conn.base_url && (
                                  <p className="mt-0.5 truncate font-mono text-[10px] text-muted-foreground">
                                    {conn.base_url}
                                  </p>
                                )}
                              </td>
                              <td className="px-4 py-3 align-middle whitespace-nowrap">
                                <Badge variant="outline">{getProviderLabel(conn.provider)}</Badge>
                              </td>
                              <td className="px-4 py-3 align-middle">
                                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground tabular-nums">
                                  <span className="inline-flex items-center gap-1 font-mono">
                                    <KeyRound className="size-3" aria-hidden="true" />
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
                                  {typeof conn.usage_count === "number" && conn.usage_count > 0 && (
                                    <span className="inline-flex items-center gap-1">
                                      <Database className="size-3" aria-hidden="true" />
                                      {conn.usage_count} KB{conn.usage_count === 1 ? "" : "s"}
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="max-w-[220px] px-4 py-3 align-middle">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {status === "ok" ? (
                                    <Badge variant="success">
                                      <CheckCircle2 aria-hidden="true" />
                                      {liveProbe ? `OK (${liveProbe.latency_ms}ms)` : "OK"}
                                    </Badge>
                                  ) : status === "error" ? (
                                    <Badge variant="destructive">
                                      <AlertTriangle aria-hidden="true" />
                                      {liveProbe?.error_code || "Error"}
                                    </Badge>
                                  ) : (
                                    <Badge variant="secondary">
                                      <Clock aria-hidden="true" />
                                      Untested
                                    </Badge>
                                  )}
                                  <span className="text-[11px] text-muted-foreground">
                                    {formatRelativeTime(conn.last_tested_at)}
                                  </span>
                                </div>
                                {(liveProbe?.error || conn.last_test_error) &&
                                  status === "error" && (
                                    <p className="mt-1 line-clamp-2 text-[11px] text-destructive">
                                      {liveProbe?.error || conn.last_test_error}
                                    </p>
                                  )}
                              </td>
                              {canAdmin && (
                                <td className="px-4 py-3 text-right align-middle whitespace-nowrap">
                                  <div className="inline-flex items-center gap-1">
                                    {!conn.is_default && (
                                      <Button
                                        size="xs"
                                        variant="outline"
                                        disabled={settingDefaultId === conn.id}
                                        onClick={() => void handleSetDefaultConnection(conn)}
                                        className="cursor-pointer"
                                      >
                                        {settingDefaultId === conn.id ? (
                                          <Loader2 className="animate-spin" aria-hidden="true" />
                                        ) : (
                                          <Star aria-hidden="true" />
                                        )}
                                        Set Default
                                      </Button>
                                    )}
                                    <Button
                                      size="xs"
                                      variant="outline"
                                      disabled={isTesting}
                                      onClick={() => void handleInlineTest(conn)}
                                      className="cursor-pointer"
                                    >
                                      {isTesting ? (
                                        <Loader2 className="animate-spin" aria-hidden="true" />
                                      ) : (
                                        <Play aria-hidden="true" />
                                      )}
                                      Test
                                    </Button>
                                    <Button
                                      size="xs"
                                      variant="ghost"
                                      onClick={() => handleOpenEdit(conn)}
                                      className="cursor-pointer"
                                    >
                                      <Edit3 aria-hidden="true" />
                                      Edit
                                    </Button>
                                    <Button
                                      size="icon-xs"
                                      variant="ghost"
                                      aria-label={`Delete ${conn.name}`}
                                      className="cursor-pointer text-muted-foreground hover:text-destructive"
                                      onClick={() => {
                                        setDeleteError(null);
                                        setDeleteTarget(conn);
                                      }}
                                    >
                                      <Trash2 aria-hidden="true" />
                                    </Button>
                                  </div>
                                </td>
                              )}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </DataTableShell>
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
            canAdmin={canAdmin}
            isPlatformOwner={isPlatformOwner}
            settingDefaultKey={settingDefaultEmbedKey}
            onSetDefaultModel={handleSetDefaultEmbeddingModel}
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
          onSaved={async () => {
            await Promise.all([
              loadData(),
              refreshWorkspaces(activeWorkspaceId),
              refreshKbs(activeWorkspaceId),
            ]);
          }}
        />
      )}

      <AlertDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteTarget(null);
            setDeleteError(null);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Model Connection</AlertDialogTitle>
            <AlertDialogDescription>
              Permanently remove <strong>{deleteTarget?.name}</strong> and its encrypted API key
              from this workspace. Embedding connections actively used by a Knowledge Base cannot be
              deleted until that Knowledge Base is re-indexed or removed.
            </AlertDialogDescription>
          </AlertDialogHeader>

          {deleteError && (
            <p
              role="alert"
              className="rounded-md border border-destructive/40 bg-destructive-soft px-3 py-2 text-xs text-destructive"
            >
              {deleteError}
            </p>
          )}

          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => void handleConfirmDelete()}
              disabled={deleting}
              className="cursor-pointer"
            >
              {deleting && <Loader2 className="animate-spin" aria-hidden="true" />}
              Delete Connection
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </PageShell>
  );
}
