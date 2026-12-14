"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Cloud,
  CloudDownload,
  Cpu,
  Download,
  Globe,
  HardDrive,
  Loader2,
  Search,
  Server,
  ShieldAlert,
  Star,
  Trash2,
} from "lucide-react";
import {
  DataTableShell,
  FilterToolbar,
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
import { SelectField } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { apiFetch } from "@/lib/api-client";
import type {
  EmbeddingDeploymentType,
  EmbeddingModel,
  EmbeddingModelDeleteResponse,
  EmbeddingModelDownloadProgress,
  EmbeddingModelDownloadResponse,
  EmbeddingModelsRuntimeInfo,
} from "@/types/rag-contracts";

interface EmbeddingCatalogTabProps {
  models: EmbeddingModel[];
  runtime: EmbeddingModelsRuntimeInfo | null;
  loading: boolean;
  canEdit: boolean;
  canAdmin?: boolean;
  isPlatformOwner?: boolean;
  settingDefaultKey?: string | null;
  onSetDefaultModel?: (model: EmbeddingModel) => Promise<void> | void;
  onModelDownloaded?: () => Promise<void> | void;
}

type ReadinessFilterValue = "all" | "ready" | "setup" | "downloaded" | "not_downloaded";

const DIM_OPTIONS = ["all", "384", "512", "768", "1024", "1536", "3072"] as const;

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value >= 10 || idx === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`;
}

function formatElapsed(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0.0s";
  const totalSec = ms / 1000;
  if (totalSec < 60) return `${totalSec.toFixed(1)}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = Math.floor(totalSec % 60);
  return `${mins}m ${secs}s`;
}

function LocalCacheBadge({ model }: { model: EmbeddingModel }) {
  if (model.deployment_type !== "local") {
    return null;
  }
  if (model.execution_mode === "remote_compute") {
    return (
      <Badge variant="secondary" className="text-[10px]">
        <Cloud className="size-3" aria-hidden="true" />
        {model.compute_target_name
          ? `Offloaded · ${model.compute_target_name}`
          : "Offloaded"}
      </Badge>
    );
  }
  if (typeof model.is_downloaded !== "boolean") {
    return null;
  }
  if (model.is_downloaded) {
    return (
      <Badge variant="success" className="text-[10px]">
        <HardDrive className="size-3" aria-hidden="true" />
        Downloaded
      </Badge>
    );
  }
  return (
    <Badge variant="secondary" className="text-[10px]">
      <CloudDownload className="size-3" aria-hidden="true" />
      Not Downloaded
    </Badge>
  );
}

export function EmbeddingCatalogTab({
  models,
  runtime,
  loading,
  canEdit,
  canAdmin = false,
  isPlatformOwner = false,
  settingDefaultKey = null,
  onSetDefaultModel,
  onModelDownloaded,
}: EmbeddingCatalogTabProps) {
  const router = useRouter();
  const [search, setSearch] = useState("");
  const [deploymentFilter, setDeploymentFilter] = useState<"all" | EmbeddingDeploymentType>(
    "all"
  );
  const [dimFilter, setDimFilter] = useState<string>("all");
  const [readinessFilter, setReadinessFilter] = useState<ReadinessFilterValue>("all");
  const [startingId, setStartingId] = useState<string | null>(null);
  const [downloads, setDownloads] = useState<EmbeddingModelDownloadProgress[]>([]);
  const [deleteTarget, setDeleteTarget] = useState<EmbeddingModel | null>(null);
  const [deletingCache, setDeletingCache] = useState(false);
  const [downloadFeedback, setDownloadFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);
  const activeIdsRef = useRef<Set<string>>(new Set());

  const applyDownloadsPayload = useCallback(
    async (list: EmbeddingModelDownloadProgress[]) => {
      setDownloads(list);

      const prevActive = activeIdsRef.current;
      const nextActive = new Set(
        list.filter((item) => item.status === "downloading").map((item) => item.model_id)
      );
      const finishedNow = list.some(
        (item) => item.status === "completed" && prevActive.has(item.model_id)
      );
      const erroredItem = list.find(
        (item) => item.status === "error" && prevActive.has(item.model_id)
      );
      activeIdsRef.current = nextActive;

      if (erroredItem) {
        setDownloadFeedback({
          type: "error",
          message:
            erroredItem.error ||
            erroredItem.message ||
            `Failed to download ${erroredItem.model_name}.`,
        });
      }
      if (finishedNow) {
        await onModelDownloaded?.();
      }
    },
    [onModelDownloaded]
  );

  const pollDownloadStatus = useCallback(async () => {
    try {
      const res = await apiFetch<{ downloads: EmbeddingModelDownloadProgress[] }>(
        "/api/models/embeddings/download/status"
      );
      const list = Array.isArray(res?.downloads) ? res.downloads : [];
      await applyDownloadsPayload(list);
    } catch {
      // Transient polling errors should not wipe active UI state.
    }
  }, [applyDownloadsPayload]);

  useEffect(() => {
    let cancelled = false;
    async function initStatus() {
      try {
        const res = await apiFetch<{ downloads: EmbeddingModelDownloadProgress[] }>(
          "/api/models/embeddings/download/status"
        );
        if (cancelled) return;
        const list = Array.isArray(res?.downloads) ? res.downloads : [];
        await applyDownloadsPayload(list);
      } catch {
        // Ignore transient startup polling errors.
      }
    }
    void initStatus();
    return () => {
      cancelled = true;
    };
  }, [applyDownloadsPayload]);

  const hasActiveDownloads = useMemo(
    () => downloads.some((item) => item.status === "downloading"),
    [downloads]
  );

  useEffect(() => {
    if (!hasActiveDownloads) return;
    const timer = window.setInterval(() => {
      void pollDownloadStatus();
    }, 750);
    return () => window.clearInterval(timer);
  }, [hasActiveDownloads, pollDownloadStatus]);

  const downloadsByModelId = useMemo(() => {
    const map = new Map<string, EmbeddingModelDownloadProgress>();
    for (const item of downloads) {
      map.set(item.model_id, item);
    }
    return map;
  }, [downloads]);

  const localStats = useMemo(() => {
    const localModels = models.filter(
      (m) => m.deployment_type === "local" && m.execution_mode !== "remote_compute"
    );
    const downloadedCount = localModels.filter((m) => m.is_downloaded === true).length;
    return {
      total: localModels.length,
      downloaded: downloadedCount,
      missing: localModels.length - downloadedCount,
    };
  }, [models]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return models.filter((model) => {
      if (deploymentFilter !== "all" && model.deployment_type !== deploymentFilter) {
        return false;
      }
      if (dimFilter !== "all") {
        const target = Number(dimFilter);
        const matchesNative = model.dimensions === target;
        const matchesMatryoshka = model.matryoshka_dims.includes(target);
        if (!matchesNative && !matchesMatryoshka) return false;
      }
      if (readinessFilter === "ready" && !model.is_ready) return false;
      if (readinessFilter === "setup" && model.is_ready) return false;
      if (readinessFilter === "downloaded" && model.is_downloaded !== true) return false;
      if (
        readinessFilter === "not_downloaded" &&
        !(model.deployment_type === "local" && model.is_downloaded === false)
      ) {
        return false;
      }
      if (!q) return true;
      return (
        model.display_name.toLowerCase().includes(q) ||
        model.id.toLowerCase().includes(q) ||
        model.provider.toLowerCase().includes(q) ||
        model.languages.toLowerCase().includes(q) ||
        (model.recommended_for || "").toLowerCase().includes(q)
      );
    });
  }, [models, search, deploymentFilter, dimFilter, readinessFilter]);

  const handleCreateKbWithModel = (model: EmbeddingModel) => {
    const params = new URLSearchParams({ create: "1", model: model.id });
    if (model.connection_id) {
      params.set("connection_id", model.connection_id);
    }
    router.push(`/knowledge-bases?${params.toString()}`);
  };

  const handleDownloadModel = async (model: EmbeddingModel) => {
    if (!isPlatformOwner || startingId !== null) return;
    setStartingId(model.id);
    setDownloadFeedback(null);
    try {
      const res = await apiFetch<EmbeddingModelDownloadResponse>(
        "/api/models/embeddings/download",
        {
          method: "POST",
          json: { model_id: model.id, background: true },
        }
      );
      if (res.status === "downloading") {
        activeIdsRef.current.add(model.id);
        setDownloads((prev) => {
          const rest = prev.filter((item) => item.model_id !== model.id);
          return [
            {
              model_id: model.id,
              model_name: res.model_name || model.model_name,
              status: "downloading",
              progress_percent: 0,
              downloaded_bytes: 0,
              total_bytes: 0,
              files_completed: 0,
              total_files: 0,
              message: `Starting download for ${model.model_name}…`,
              elapsed_ms: 0,
              error: null,
            },
            ...rest,
          ];
        });
        await pollDownloadStatus();
      } else {
        await onModelDownloaded?.();
      }
    } catch (err) {
      setDownloadFeedback({
        type: "error",
        message:
          err instanceof Error
            ? err.message
            : `Failed to download ${model.display_name}.`,
      });
    } finally {
      setStartingId(null);
    }
  };

  const handleConfirmDeleteCache = async () => {
    if (!deleteTarget || !isPlatformOwner) return;
    setDeletingCache(true);
    setDownloadFeedback(null);
    try {
      await apiFetch<EmbeddingModelDeleteResponse>(
        `/api/models/embeddings/cache?model_id=${encodeURIComponent(deleteTarget.id)}`,
        {
          method: "DELETE",
        }
      );
      setDeleteTarget(null);
      await onModelDownloaded?.();
    } catch (err) {
      setDownloadFeedback({
        type: "error",
        message:
          err instanceof Error
            ? err.message
            : `Failed to delete cached files for ${deleteTarget.display_name}.`,
      });
      setDeleteTarget(null);
    } finally {
      setDeletingCache(false);
    }
  };

  const renderDownloadButton = (model: EmbeddingModel) => {
    if (
      !isPlatformOwner ||
      model.deployment_type !== "local" ||
      model.execution_mode === "remote_compute"
    ) {
      return null;
    }

    if (model.is_downloaded === true) {
      return (
        <Button
          size="icon-xs"
          variant="ghost"
          className="text-muted-foreground hover:text-destructive"
          disabled={deletingCache}
          title={`Delete cached ${model.model_name} files from local storage`}
          aria-label={`Delete cached model ${model.display_name}`}
          onClick={() => setDeleteTarget(model)}
        >
          <Trash2 className="size-3.5" aria-hidden="true" />
        </Button>
      );
    }

    if (model.is_downloaded !== false) {
      return null;
    }

    const activeProgress = downloadsByModelId.get(model.id);
    const isDownloading =
      startingId === model.id || activeProgress?.status === "downloading";
    const pct = activeProgress?.progress_percent ?? 0;
    const offlineBlocked = Boolean(runtime?.hf_hub_offline);
    const remoteCodeBlocked = Boolean(
      model.requires_remote_code && !runtime?.allow_remote_code
    );
    const disabled =
      startingId !== null || isDownloading || offlineBlocked || remoteCodeBlocked;

    let title = `Download ${model.model_name} into local Hugging Face cache`;
    if (isDownloading) {
      const byteInfo =
        activeProgress && activeProgress.total_bytes > 0
          ? `${formatBytes(activeProgress.downloaded_bytes)} / ${formatBytes(activeProgress.total_bytes)}`
          : activeProgress?.message || "Downloading…";
      const fileInfo =
        activeProgress && activeProgress.total_files > 0
          ? ` (${activeProgress.files_completed}/${activeProgress.total_files} files)`
          : "";
      const timeInfo = activeProgress ? ` · ${formatElapsed(activeProgress.elapsed_ms)}` : "";
      title = `${byteInfo}${fileInfo}${timeInfo}`;
    } else if (offlineBlocked) {
      title =
        "Disable Hugging Face Offline Mode in Runtime & Backups -> Runtime & Queue to download models.";
    } else if (remoteCodeBlocked) {
      title =
        "Enable ALLOW_TRUST_REMOTE_CODE_MODELS in Runtime & Backups -> Runtime & Queue before downloading.";
    }

    return (
      <Button
        size="xs"
        variant="secondary"
        className="relative min-w-[88px] overflow-hidden tabular-nums"
        disabled={disabled}
        title={title}
        aria-label={
          isDownloading
            ? `Downloading ${model.display_name}, ${pct}%`
            : `Download ${model.display_name}`
        }
        onClick={() => void handleDownloadModel(model)}
      >
        {isDownloading && (
          <span
            aria-hidden="true"
            className="absolute inset-y-0 left-0 bg-primary/20 transition-[width] duration-300"
            style={{ width: `${Math.max(6, pct)}%` }}
          />
        )}
        <span className="relative z-10 inline-flex items-center gap-1">
          {isDownloading ? (
            <>
              <Loader2 className="size-3 animate-spin" aria-hidden="true" />
              {pct > 0 ? `${pct}%` : "0%"}
            </>
          ) : (
            <>
              <Download className="size-3" aria-hidden="true" />
              Download
            </>
          )}
        </span>
      </Button>
    );
  };

  return (
    <div className="space-y-4">
      {runtime && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-3.5 py-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-foreground">Embedding Engine Runtime</span>
            <Badge variant="outline" className="font-mono text-[11px]">
              compute=
              {runtime.embedding_compute_mode &&
              runtime.embedding_compute_mode !== "local_only"
                ? runtime.embedding_compute_mode
                : `local(${runtime.embedding_device})`}
            </Badge>
            <Badge variant="outline" className="font-mono text-[11px]">
              device={runtime.embedding_device}
            </Badge>
            <Badge variant="outline" className="font-mono text-[11px]">
              remote_code={runtime.allow_remote_code ? "enabled" : "disabled"}
            </Badge>
            <Badge variant="outline" className="font-mono text-[11px]">
              hf_offline={runtime.hf_hub_offline ? "1" : "0"}
            </Badge>
            {localStats.total > 0 && (
              <Badge variant="outline" className="font-mono text-[11px] tabular-nums">
                local_cached={localStats.downloaded}/{localStats.total}
              </Badge>
            )}
          </div>
          {runtime.hf_hub_offline && localStats.missing > 0 && (
            <span className="text-[11px] text-gold">
              Offline mode active — turn off Offline Mode in Settings to download missing models.
            </span>
          )}
        </div>
      )}

      {downloadFeedback && (
        <StatusBanner
          variant={downloadFeedback.type === "success" ? "success" : "error"}
          onDismiss={() => setDownloadFeedback(null)}
        >
          {downloadFeedback.message}
        </StatusBanner>
      )}

      <FilterToolbar>
        <div className="relative min-w-[220px] flex-1">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search embedding models"
            placeholder="Search by model name, provider, language, or use case…"
            className="h-8 pl-8 text-xs"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="w-36">
            <SelectField
              ariaLabel="Filter by deployment type"
              size="sm"
              value={deploymentFilter}
              onValueChange={(v) =>
                setDeploymentFilter(v as "all" | EmbeddingDeploymentType)
              }
              options={[
                { value: "all", label: "All Deployments" },
                { value: "local", label: "Local (Private)" },
                { value: "cloud_api", label: "Cloud API" },
                { value: "custom_api", label: "Custom BYOM" },
              ]}
            />
          </div>

          <div className="w-32">
            <SelectField
              ariaLabel="Filter by dimensions"
              size="sm"
              value={dimFilter}
              onValueChange={setDimFilter}
              options={DIM_OPTIONS.map((dim) => ({
                value: dim,
                label: dim === "all" ? "All Dims" : `${dim}d`,
              }))}
            />
          </div>

          <div className="w-40">
            <SelectField
              ariaLabel="Filter by readiness"
              size="sm"
              value={readinessFilter}
              onValueChange={(v) => setReadinessFilter(v as ReadinessFilterValue)}
              options={[
                { value: "all", label: "All Statuses" },
                { value: "ready", label: "Ready Only" },
                { value: "setup", label: "Needs Setup" },
                { value: "downloaded", label: "Downloaded (Local)" },
                { value: "not_downloaded", label: "Not Downloaded" },
              ]}
            />
          </div>
        </div>
      </FilterToolbar>

      <DataTableShell
        header={
          <>
            <span className="text-xs font-medium text-foreground">
              Embedding Models Catalog
            </span>
            <span className="text-xs text-muted-foreground tabular-nums">
              {filtered.length} of {models.length} models
            </span>
          </>
        }
        loading={loading}
        loadingState={
          <div className="space-y-2.5">
            {Array.from({ length: 6 }).map((_, idx) => (
              <Skeleton key={idx} className="h-11 w-full rounded-md" />
            ))}
          </div>
        }
        empty={!loading && filtered.length === 0}
        emptyState={
          <p className="text-xs text-muted-foreground">
            No embedding models match the current filters.
          </p>
        }
      >
        <div className="divide-y divide-border md:hidden">
          {filtered.map((model) => {
            const rowKey = model.connection_id
              ? `${model.id}::${model.connection_id}`
              : model.id;
            return (
              <div key={`m-${rowKey}`} className="space-y-2 px-4 py-3 text-xs">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <p className="truncate font-semibold text-foreground">
                        {model.display_name}
                      </p>
                      {model.is_default && (
                        <Badge variant="info" className="text-[10px]">
                          <Star className="fill-current" aria-hidden="true" />
                          Default
                        </Badge>
                      )}
                    </div>
                    <p className="truncate font-mono text-[11px] text-muted-foreground">
                      {model.model_name}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
                    <LocalCacheBadge model={model} />
                    {model.is_ready ? (
                      <Badge variant="success" className="text-[10px]">
                        Ready
                      </Badge>
                    ) : (
                      <Badge variant="warning" className="text-[10px]">
                        {model.requires_remote_code ? "Remote Code" : "Setup Needed"}
                      </Badge>
                    )}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted-foreground tabular-nums">
                  <span>{model.provider}</span>
                  <span>&middot;</span>
                  <span>{model.dimensions}d</span>
                  <span>&middot;</span>
                  <span>{model.max_tokens.toLocaleString()} tok</span>
                  <span>&middot;</span>
                  <span>
                    {model.estimated_cost_per_1m_tokens > 0
                      ? `$${model.estimated_cost_per_1m_tokens.toFixed(2)}/1M`
                      : "Free"}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 pt-1">
                  <span className="truncate text-[11px] text-muted-foreground">
                    {model.languages}
                  </span>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {renderDownloadButton(model)}
                    {canAdmin && onSetDefaultModel && !model.is_default && model.is_ready && (
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={settingDefaultKey === rowKey}
                        onClick={() => void onSetDefaultModel(model)}
                      >
                        {settingDefaultKey === rowKey ? (
                          <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                        ) : (
                          <Star className="size-3" aria-hidden="true" />
                        )}
                        Set Default
                      </Button>
                    )}
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!canEdit}
                      onClick={() => handleCreateKbWithModel(model)}
                    >
                      Create KB
                      <ArrowRight className="size-3" aria-hidden="true" />
                    </Button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        <div className="hidden md:block">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-border bg-muted/30 text-[11px] text-muted-foreground">
                <th className="px-4 py-2.5 font-medium">Model</th>
                <th className="px-3 py-2.5 font-medium">Provider</th>
                <th className="px-3 py-2.5 font-medium">Dimensions</th>
                <th className="px-3 py-2.5 font-medium">Max Tokens</th>
                <th className="px-3 py-2.5 font-medium">Languages</th>
                <th className="px-3 py-2.5 font-medium">Est. Cost / 1M</th>
                <th className="px-3 py-2.5 font-medium">Readiness</th>
                <th className="px-4 py-2.5 text-right font-medium">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {filtered.map((model) => {
                const rowKey = model.connection_id
                  ? `${model.id}::${model.connection_id}`
                  : model.id;
                const DeploymentIcon =
                  model.deployment_type === "local"
                    ? Cpu
                    : model.deployment_type === "cloud_api"
                      ? Cloud
                      : Server;

                return (
                  <tr key={rowKey} className="transition-colors hover:bg-muted/30">
                    <td className="max-w-xs px-4 py-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <DeploymentIcon
                          className="size-3.5 shrink-0 text-muted-foreground"
                          aria-hidden="true"
                        />
                        <span className="font-semibold text-foreground">
                          {model.display_name}
                        </span>
                        {model.is_default && (
                          <Badge variant="info" className="text-[10px]">
                            <Star className="fill-current" aria-hidden="true" />
                            Default
                          </Badge>
                        )}
                      </div>
                      <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
                        {model.model_name}
                      </p>
                      {model.recommended_for && (
                        <p className="mt-0.5 line-clamp-1 text-[11px] text-muted-foreground">
                          {model.recommended_for}
                        </p>
                      )}
                    </td>

                    <td className="whitespace-nowrap px-3 py-3">
                      <Badge variant="outline" className="font-mono text-[10px]">
                        {model.provider}
                      </Badge>
                    </td>

                    <td className="whitespace-nowrap px-3 py-3 tabular-nums">
                      <div className="font-mono font-semibold text-foreground">
                        {model.dimensions}d
                      </div>
                      {model.supports_matryoshka && model.matryoshka_dims.length > 0 && (
                        <p className="mt-0.5 font-mono text-[10px] text-muted-foreground">
                          Matryoshka: {model.matryoshka_dims.join(", ")}
                        </p>
                      )}
                    </td>

                    <td className="whitespace-nowrap px-3 py-3 font-mono tabular-nums">
                      {model.max_tokens.toLocaleString()}
                    </td>

                    <td className="whitespace-nowrap px-3 py-3">
                      <span className="inline-flex items-center gap-1 text-muted-foreground">
                        <Globe className="size-3 shrink-0" aria-hidden="true" />
                        {model.languages}
                      </span>
                    </td>

                    <td className="whitespace-nowrap px-3 py-3 font-mono tabular-nums">
                      {model.estimated_cost_per_1m_tokens > 0
                        ? `$${model.estimated_cost_per_1m_tokens.toFixed(2)}`
                        : "Free"}
                    </td>

                    <td className="px-3 py-3">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-1">
                          <LocalCacheBadge model={model} />
                          {model.is_ready ? (
                            <Badge variant="success" className="text-[10px]">
                              <CheckCircle2 className="size-3" aria-hidden="true" />
                              Ready
                            </Badge>
                          ) : model.requires_remote_code ? (
                            <Badge variant="warning" className="text-[10px]">
                              <ShieldAlert className="size-3" aria-hidden="true" />
                              Remote Code
                            </Badge>
                          ) : (
                            <Badge variant="warning" className="text-[10px]">
                              <AlertTriangle className="size-3" aria-hidden="true" />
                              Setup Needed
                            </Badge>
                          )}
                        </div>
                        {model.is_ready && model.connected_key_hint && (
                          <p className="font-mono text-[10px] text-muted-foreground">
                            {model.connected_key_hint}
                          </p>
                        )}
                        {!model.is_ready && model.readiness_reason && (
                          <p className="line-clamp-2 max-w-[200px] text-[10px] text-muted-foreground">
                            {model.readiness_reason}
                          </p>
                        )}
                      </div>
                    </td>

                    <td className="whitespace-nowrap px-4 py-3 text-right">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        {renderDownloadButton(model)}
                        {canAdmin && onSetDefaultModel && !model.is_default && model.is_ready && (
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={settingDefaultKey === rowKey}
                            onClick={() => void onSetDefaultModel(model)}
                          >
                            {settingDefaultKey === rowKey ? (
                              <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                            ) : (
                              <Star className="size-3" aria-hidden="true" />
                            )}
                            Set Default
                          </Button>
                        )}
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={!canEdit}
                          onClick={() => handleCreateKbWithModel(model)}
                        >
                          Create KB
                          <ArrowRight className="size-3" aria-hidden="true" />
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </DataTableShell>

      <AlertDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open && !deletingCache) setDeleteTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Cached Embedding Model</AlertDialogTitle>
            <AlertDialogDescription>
              Remove local Hugging Face cache files for{" "}
              <span className="font-mono font-medium text-foreground">
                {deleteTarget?.model_name}
              </span>{" "}
              to reclaim disk space. Any Knowledge Base using this model will need it
              re-downloaded before indexing or querying (and will fail while Offline Mode is
              enabled).
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deletingCache}>Cancel</AlertDialogCancel>
            <Button
              variant="destructive"
              size="sm"
              disabled={deletingCache}
              onClick={() => void handleConfirmDeleteCache()}
            >
              {deletingCache ? (
                <>
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                  Deleting…
                </>
              ) : (
                "Delete from Storage"
              )}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
