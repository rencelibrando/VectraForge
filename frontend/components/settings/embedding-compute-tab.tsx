"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import {
  Activity,
  CheckCircle2,
  Cpu,
  Edit3,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  Server,
  ShieldAlert,
  Terminal,
  Trash2,
  Wifi,
  XCircle,
} from "lucide-react";
import {
  DataTableShell,
  MetricStrip,
  MetricStripItem,
  SectionGroup,
  SectionRow,
  StatusBanner,
} from "@/components/layout/page-shell";
import {
  AlertDialog,
  AlertDialogAction,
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
import { Label } from "@/components/ui/label";
import { SegmentedControlField } from "@/components/ui/segmented-control";
import { SelectField } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { apiFetch } from "@/lib/api-client";
import { useWorkspace } from "@/context/workspace-context";
import {
  COMPUTE_PROVIDER_LABELS,
  EMBEDDING_COMPUTE_FALLBACK_OPTIONS,
  WORKSPACE_EMBEDDING_COMPUTE_MODE_OPTIONS,
  createEmptyTargetDraft,
  formatComputeModeLabel,
  formatEndpointHost,
  parseJsonObjectString,
  summarizeCircuitHealth,
  targetToDraft,
  type TargetDraftState,
} from "@/lib/embedding-compute";
import type {
  EmbeddingComputeFallbackPolicy,
  EmbeddingComputeProbeResult,
  EmbeddingComputeProviderCatalogItem,
  EmbeddingComputeStateResponse,
  EmbeddingComputeTarget,
  EmbeddingModel,
  WorkspaceEmbeddingComputeMode,
} from "@/types/rag-contracts";

const EmbeddingComputeTargetModal = dynamic(
  () =>
    import("@/components/settings/embedding-compute-target-modal").then(
      (mod) => mod.EmbeddingComputeTargetModal
    ),
  { ssr: false }
);

const EmbeddingWorkerQuickstartDrawer = dynamic(
  () =>
    import("@/components/settings/embedding-worker-quickstart-drawer").then(
      (mod) => mod.EmbeddingWorkerQuickstartDrawer
    ),
  { ssr: false }
);

interface RouteDraftRow {
  target_id: string;
  remote_model_id: string;
}

export function EmbeddingComputeTab() {
  const { activeWorkspaceId } = useWorkspace();
  const [loading, setLoading] = useState(true);
  const [providers, setProviders] = useState<EmbeddingComputeProviderCatalogItem[]>([]);
  const [stateData, setStateData] = useState<EmbeddingComputeStateResponse | null>(null);
  const [modeDraft, setModeDraft] = useState<WorkspaceEmbeddingComputeMode>("inherit_platform");
  const [defaultTargetDraft, setDefaultTargetDraft] = useState<string>("");
  const [fallbackDraft, setFallbackDraft] =
    useState<EmbeddingComputeFallbackPolicy>("fail_closed");
  const [routeDrafts, setRouteDrafts] = useState<Record<string, RouteDraftRow>>({});

  const [savingPolicy, setSavingPolicy] = useState(false);
  const [savingRoutes, setSavingRoutes] = useState(false);
  const [testingTargetId, setTestingTargetId] = useState<string | null>(null);
  const [deletingTarget, setDeletingTarget] = useState<EmbeddingComputeTarget | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);

  const [modalOpen, setModalOpen] = useState(false);
  const [targetDraft, setTargetDraft] = useState<TargetDraftState>(() =>
    createEmptyTargetDraft()
  );
  const [modalSaving, setModalSaving] = useState(false);
  const [modalTesting, setModalTesting] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [modalProbe, setModalProbe] = useState<EmbeddingComputeProbeResult | null>(null);
  const [editingHasSecret, setEditingHasSecret] = useState(false);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  const applyStateSnapshot = useCallback((res: EmbeddingComputeStateResponse) => {
    setStateData(res);
    setModeDraft(res.embedding_compute_mode);
    setDefaultTargetDraft(res.default_embedding_compute_target_id || "");
    setFallbackDraft(res.embedding_compute_fallback_policy);
    const nextRoutes: Record<string, RouteDraftRow> = {};
    for (const r of res.routes || []) {
      nextRoutes[r.model_id] = {
        target_id: r.target_id,
        remote_model_id: r.remote_model_id || "",
      };
    }
    setRouteDrafts(nextRoutes);
  }, []);

  const loadAll = useCallback(
    async (silent = false) => {
      if (!activeWorkspaceId) return;
      if (!silent) setLoading(true);
      const base = `/api/workspaces/${encodeURIComponent(activeWorkspaceId)}/embedding-compute`;
      try {
        const [provRes, stRes] = await Promise.all([
          apiFetch<{ providers: EmbeddingComputeProviderCatalogItem[] }>(`${base}/providers`, {
            workspaceId: activeWorkspaceId,
          }),
          apiFetch<EmbeddingComputeStateResponse>(`${base}/state`, {
            workspaceId: activeWorkspaceId,
          }),
        ]);
        setProviders(Array.isArray(provRes?.providers) ? provRes.providers : []);
        applyStateSnapshot(stRes);
      } catch (err) {
        if (!silent) {
          setFeedback({
            type: "error",
            message:
              err instanceof Error
                ? err.message
                : "Failed to load embedding compute configuration.",
          });
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [activeWorkspaceId, applyStateSnapshot]
  );

  useEffect(() => {
    if (!activeWorkspaceId) return;
    let cancelled = false;
    const base = `/api/workspaces/${encodeURIComponent(activeWorkspaceId)}/embedding-compute`;
    async function init() {
      try {
        const [provRes, stRes] = await Promise.all([
          apiFetch<{ providers: EmbeddingComputeProviderCatalogItem[] }>(`${base}/providers`, {
            workspaceId: activeWorkspaceId,
          }),
          apiFetch<EmbeddingComputeStateResponse>(`${base}/state`, {
            workspaceId: activeWorkspaceId,
          }),
        ]);
        if (cancelled) return;
        setProviders(Array.isArray(provRes?.providers) ? provRes.providers : []);
        applyStateSnapshot(stRes);
      } catch (err) {
        if (cancelled) return;
        setFeedback({
          type: "error",
          message:
            err instanceof Error
              ? err.message
              : "Failed to load embedding compute configuration.",
        });
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void init();
    return () => {
      cancelled = true;
    };
  }, [activeWorkspaceId, applyStateSnapshot]);

  const targets = useMemo(() => stateData?.targets ?? [], [stateData]);
  const localModels: EmbeddingModel[] = useMemo(
    () => stateData?.local_catalog_models ?? [],
    [stateData]
  );

  const circuitSummary = useMemo(
    () => summarizeCircuitHealth(stateData?.live_telemetry ?? null),
    [stateData]
  );

  const latestProbeMs = useMemo(() => {
    const tested = targets
      .filter((t) => typeof t.last_probe_latency_ms === "number")
      .map((t) => t.last_probe_latency_ms as number);
    if (tested.length === 0) return null;
    return Math.min(...tested);
  }, [targets]);

  const handleSavePolicy = async () => {
    if (!activeWorkspaceId) return;
    setSavingPolicy(true);
    setFeedback(null);
    const base = `/api/workspaces/${encodeURIComponent(activeWorkspaceId)}/embedding-compute`;
    try {
      await apiFetch(`${base}/policy`, {
        method: "PATCH",
        workspaceId: activeWorkspaceId,
        json: {
          embedding_compute_mode: modeDraft,
          default_embedding_compute_target_id: defaultTargetDraft || null,
          embedding_compute_fallback_policy: fallbackDraft,
        },
      });
      setFeedback({
        type: "success",
        message: "Workspace embedding compute offload policy saved and applied live.",
      });
      await loadAll(true);
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to save compute offload policy.",
      });
    } finally {
      setSavingPolicy(false);
    }
  };

  const openCreateModal = () => {
    setModalError(null);
    setModalProbe(null);
    setEditingHasSecret(false);
    setTargetDraft(createEmptyTargetDraft(providers[0]));
    setModalOpen(true);
  };

  const openEditModal = (target: EmbeddingComputeTarget) => {
    setModalError(null);
    setModalProbe(null);
    setEditingHasSecret(Boolean(target.credentials_hint));
    setTargetDraft(targetToDraft(target));
    setModalOpen(true);
  };

  const buildTargetPayload = () => {
    const headersParsed = parseJsonObjectString(targetDraft.custom_headers_json, "Custom headers");
    if (!headersParsed.ok) throw new Error(headersParsed.error);
    const overridesParsed = parseJsonObjectString(
      targetDraft.model_overrides_json,
      "Model overrides"
    );
    if (!overridesParsed.ok) throw new Error(overridesParsed.error);

    return {
      name: targetDraft.name.trim(),
      provider: targetDraft.provider,
      endpoint_url: targetDraft.endpoint_url.trim(),
      ...(targetDraft.api_key.trim() ? { api_key: targetDraft.api_key.trim() } : {}),
      ...(targetDraft.clear_api_key ? { clear_api_key: true } : {}),
      auth_header_name: targetDraft.auth_header_name.trim(),
      auth_header_prefix: targetDraft.auth_header_prefix,
      custom_headers: headersParsed.value,
      provider_config: targetDraft.provider_config,
      model_overrides: overridesParsed.value,
      max_batch_size: targetDraft.max_batch_size,
      max_concurrent_requests: targetDraft.max_concurrent_requests,
      connect_timeout_seconds: targetDraft.connect_timeout_seconds,
      read_timeout_seconds: targetDraft.read_timeout_seconds,
      is_enabled: targetDraft.is_enabled,
    };
  };

  const handleModalTest = async (catalogModelId: string) => {
    if (!activeWorkspaceId) return;
    setModalTesting(true);
    setModalError(null);
    setModalProbe(null);
    const base = `/api/workspaces/${encodeURIComponent(activeWorkspaceId)}/embedding-compute`;
    try {
      const payload = {
        ...buildTargetPayload(),
        catalog_model_id: catalogModelId,
      };
      const path = targetDraft.id
        ? `${base}/targets/${targetDraft.id}/test`
        : `${base}/targets/test`;
      const res = await apiFetch<EmbeddingComputeProbeResult>(path, {
        method: "POST",
        workspaceId: activeWorkspaceId,
        json: payload,
      });
      setModalProbe(res);
      if (targetDraft.id) {
        await loadAll(true);
      }
    } catch (err) {
      setModalError(err instanceof Error ? err.message : "Compute target probe failed.");
    } finally {
      setModalTesting(false);
    }
  };

  const handleModalSave = async () => {
    if (!activeWorkspaceId) return;
    setModalSaving(true);
    setModalError(null);
    setFeedback(null);
    const base = `/api/workspaces/${encodeURIComponent(activeWorkspaceId)}/embedding-compute`;
    try {
      const payload = buildTargetPayload();
      if (targetDraft.id) {
        await apiFetch(`${base}/targets/${targetDraft.id}`, {
          method: "PATCH",
          workspaceId: activeWorkspaceId,
          json: payload,
        });
      } else {
        await apiFetch(`${base}/targets`, {
          method: "POST",
          workspaceId: activeWorkspaceId,
          json: payload,
        });
      }
      setModalOpen(false);
      setFeedback({
        type: "success",
        message: targetDraft.id
          ? "Compute target updated and synced live."
          : "Compute target created and encrypted with AES-256-GCM.",
      });
      await loadAll(true);
    } catch (err) {
      setModalError(err instanceof Error ? err.message : "Failed to save compute target.");
    } finally {
      setModalSaving(false);
    }
  };

  const handleQuickTestTarget = async (target: EmbeddingComputeTarget) => {
    if (!activeWorkspaceId) return;
    setTestingTargetId(target.id);
    setFeedback(null);
    const base = `/api/workspaces/${encodeURIComponent(activeWorkspaceId)}/embedding-compute`;
    try {
      const res = await apiFetch<EmbeddingComputeProbeResult>(
        `${base}/targets/${target.id}/test`,
        {
          method: "POST",
          workspaceId: activeWorkspaceId,
          json: { catalog_model_id: localModels[0]?.id || "BAAI/bge-m3" },
        }
      );
      setFeedback({
        type: res.ok ? "success" : "error",
        message: res.ok
          ? `${target.name}: verified ${res.discovered_dimensions}d in ${res.latency_ms}ms.`
          : `${target.name}: ${res.error || "Probe failed."}`,
      });
      await loadAll(true);
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Target probe failed.",
      });
    } finally {
      setTestingTargetId(null);
    }
  };

  const handleConfirmDeleteTarget = async () => {
    if (!deletingTarget || !activeWorkspaceId) return;
    setDeletingBusy(true);
    setFeedback(null);
    const base = `/api/workspaces/${encodeURIComponent(activeWorkspaceId)}/embedding-compute`;
    try {
      await apiFetch(`${base}/targets/${deletingTarget.id}`, {
        method: "DELETE",
        workspaceId: activeWorkspaceId,
      });
      setDeletingTarget(null);
      setFeedback({
        type: "success",
        message: `Removed compute target "${deletingTarget.name}".`,
      });
      await loadAll(true);
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to delete compute target.",
      });
      setDeletingTarget(null);
    } finally {
      setDeletingBusy(false);
    }
  };

  const handleSaveRoutes = async () => {
    if (!activeWorkspaceId) return;
    setSavingRoutes(true);
    setFeedback(null);
    const base = `/api/workspaces/${encodeURIComponent(activeWorkspaceId)}/embedding-compute`;
    try {
      const routesPayload = Object.entries(routeDrafts)
        .filter(([, row]) => Boolean(row.target_id))
        .map(([modelId, row]) => ({
          model_id: modelId,
          target_id: row.target_id,
          ...(row.remote_model_id.trim() ? { remote_model_id: row.remote_model_id.trim() } : {}),
        }));
      await apiFetch(`${base}/routes`, {
        method: "PUT",
        workspaceId: activeWorkspaceId,
        json: { routes: routesPayload },
      });
      setFeedback({
        type: "success",
        message: "Per-model embedding offload routes updated live.",
      });
      await loadAll(true);
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to save per-model routes.",
      });
    } finally {
      setSavingRoutes(false);
    }
  };

  if (loading && !stateData) {
    return (
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-4">
          {Array.from({ length: 4 }).map((_, idx) => (
            <Skeleton key={idx} className="h-20 w-full rounded-lg" />
          ))}
        </div>
        <Skeleton className="h-44 w-full rounded-lg" />
        <Skeleton className="h-56 w-full rounded-lg" />
      </div>
    );
  }

  const targetSelectOptions = [
    { value: "", label: "None selected" },
    ...targets.map((t) => ({
      value: t.id,
      label: `${t.name} (${COMPUTE_PROVIDER_LABELS[t.provider]})${t.is_enabled ? "" : " - Disabled"}`,
    })),
  ];

  const routeTargetOptions = [
    { value: "", label: "On-Prem Local" },
    ...targets.map((t) => ({
      value: t.id,
      label: t.name,
    })),
  ];

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-foreground">
              Remote Embedding Compute Offload
            </h2>
            <p className="text-xs text-muted-foreground">
              Offload heavy open-weight embedding execution to your cloud GPU workers while keeping documents, pgvector, and RAG strictly on-premises.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setDrawerOpen(true)}
            >
              <Terminal className="size-3.5" aria-hidden="true" />
              Deploy GPU Worker Guide
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void loadAll(false)}
              disabled={loading}
            >
              <RefreshCw
                className={`size-3.5 ${loading ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
              Refresh
            </Button>
          </div>
        </div>

        <MetricStrip columns={4}>
          <MetricStripItem
            label="Offload Mode"
            icon={<Cpu className="size-3.5" aria-hidden="true" />}
            value={formatComputeModeLabel(stateData?.embedding_compute_mode)}
            subtext={
              stateData?.embedding_compute_fallback_policy === "fallback_to_local"
                ? "Fallback to local enabled"
                : "Fail-closed OOM protection"
            }
          />
          <MetricStripItem
            label="Active Remote Targets"
            icon={<Server className="size-3.5" aria-hidden="true" />}
            value={targets.filter((t) => t.is_enabled).length}
            subtext={`${targets.length} total configured`}
          />
          <MetricStripItem
            label="Circuit Breaker Health"
            icon={<Activity className="size-3.5" aria-hidden="true" />}
            value={
              <Badge variant={circuitSummary.tone} className="text-xs">
                {circuitSummary.label}
              </Badge>
            }
            subtext={circuitSummary.detail}
          />
          <MetricStripItem
            label="Last Probe Latency"
            icon={<Wifi className="size-3.5" aria-hidden="true" />}
            value={latestProbeMs !== null ? `${latestProbeMs} ms` : "Untested"}
            subtext={`${stateData?.routes?.length || 0} model routes active`}
          />
        </MetricStrip>
      </div>

      {feedback && (
        <StatusBanner variant={feedback.type} onDismiss={() => setFeedback(null)}>
          {feedback.message}
        </StatusBanner>
      )}

      <SectionGroup>
        <SectionRow
          title="Workspace Offload Policy"
          description="Controls where local catalog embedding models execute for this workspace without affecting other workspaces."
        >
          <div className="space-y-4">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label className="text-xs font-medium">Execution Mode</Label>
                {stateData?.platform_default_mode && (
                  <Badge variant="outline" className="text-[10px]">
                    Platform Default: {formatComputeModeLabel(stateData.platform_default_mode)}
                  </Badge>
                )}
              </div>
              <SegmentedControlField
                ariaLabel="Embedding compute offload mode"
                value={modeDraft}
                onValueChange={setModeDraft}
                options={WORKSPACE_EMBEDDING_COMPUTE_MODE_OPTIONS}
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="ec-default-target" className="text-xs font-medium">
                  Default Cloud Compute Target
                </Label>
                <SelectField
                  id="ec-default-target"
                  value={defaultTargetDraft}
                  onValueChange={setDefaultTargetDraft}
                  options={targetSelectOptions}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="ec-fallback-policy" className="text-xs font-medium">
                  Remote Failure Policy
                </Label>
                <SelectField
                  id="ec-fallback-policy"
                  value={fallbackDraft}
                  onValueChange={(v) => setFallbackDraft(v as EmbeddingComputeFallbackPolicy)}
                  options={EMBEDDING_COMPUTE_FALLBACK_OPTIONS}
                />
              </div>
            </div>

            {fallbackDraft === "fallback_to_local" && (
              <StatusBanner variant="warning">
                <div className="flex items-start gap-2 text-xs">
                  <ShieldAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                  <span>
                    Fallback to Local attempts to load multi-GB weights into on-prem RAM if remote compute fails. Keep Fail Closed for CPU-only hosts.
                  </span>
                </div>
              </StatusBanner>
            )}

            <div className="flex justify-end">
              <Button
                type="button"
                size="sm"
                onClick={() => void handleSavePolicy()}
                disabled={savingPolicy}
              >
                {savingPolicy ? (
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Save className="size-3.5" aria-hidden="true" />
                )}
                Save &amp; Apply Policy
              </Button>
            </div>
          </div>
        </SectionRow>
      </SectionGroup>

      <DataTableShell
        header={
          <>
            <span className="text-xs font-medium text-foreground">
              Cloud Compute Targets ({targets.length})
            </span>
            <Button type="button" size="xs" onClick={openCreateModal}>
              <Plus className="size-3.5" aria-hidden="true" />
              Add Compute Target
            </Button>
          </>
        }
        empty={targets.length === 0}
        emptyState={
          <div className="space-y-2 py-4">
            <p className="text-xs text-muted-foreground">
              No remote embedding compute targets configured yet.
            </p>
            <Button type="button" size="xs" variant="outline" onClick={openCreateModal}>
              <Plus className="size-3.5" aria-hidden="true" />
              Add Compute Target
            </Button>
          </div>
        }
      >
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-border bg-muted/30 text-[11px] text-muted-foreground">
              <th className="px-4 py-2.5 font-medium">Target</th>
              <th className="px-3 py-2.5 font-medium">Provider</th>
              <th className="px-3 py-2.5 font-medium">Endpoint</th>
              <th className="px-3 py-2.5 font-medium">Batch / Conc.</th>
              <th className="px-3 py-2.5 font-medium">Status &amp; Probe</th>
              <th className="px-4 py-2.5 text-right font-medium">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {targets.map((target) => {
              const isDefault = stateData?.default_embedding_compute_target_id === target.id;
              return (
                <tr key={target.id} className="hover:bg-muted/20">
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold text-foreground">{target.name}</span>
                      {isDefault && (
                        <Badge variant="outline" className="text-[10px]">
                          Default
                        </Badge>
                      )}
                      {!target.is_enabled && (
                        <Badge variant="secondary" className="text-[10px]">
                          Disabled
                        </Badge>
                      )}
                    </div>
                    {target.credentials_hint && (
                      <p className="mt-0.5 font-mono text-[10px] text-muted-foreground">
                        Token: {target.credentials_hint}
                      </p>
                    )}
                  </td>
                  <td className="px-3 py-3">
                    <Badge variant="outline" className="text-[10px]">
                      {COMPUTE_PROVIDER_LABELS[target.provider]}
                    </Badge>
                  </td>
                  <td className="max-w-[220px] truncate px-3 py-3 font-mono text-[11px] text-muted-foreground">
                    {formatEndpointHost(target.endpoint_url)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-3 font-mono text-[11px] tabular-nums">
                    {target.max_batch_size} / {target.max_concurrent_requests}x
                  </td>
                  <td className="px-3 py-3">
                    {target.last_test_status === "ok" ? (
                      <Badge variant="success" className="text-[10px]">
                        <CheckCircle2 className="size-3" aria-hidden="true" />
                        OK
                        {target.last_probe_latency_ms !== null
                          ? ` (${target.last_probe_latency_ms}ms)`
                          : ""}
                      </Badge>
                    ) : target.last_test_status === "error" ? (
                      <Badge variant="destructive" className="text-[10px]">
                        <XCircle className="size-3" aria-hidden="true" />
                        Error
                      </Badge>
                    ) : (
                      <Badge variant="secondary" className="text-[10px]">
                        Untested
                      </Badge>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="inline-flex items-center justify-end gap-1">
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        title="Test connection and verify dimensions"
                        aria-label={`Test ${target.name}`}
                        disabled={testingTargetId === target.id}
                        onClick={() => void handleQuickTestTarget(target)}
                      >
                        {testingTargetId === target.id ? (
                          <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <Wifi className="size-3.5" aria-hidden="true" />
                        )}
                      </Button>
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        title="Edit target"
                        aria-label={`Edit ${target.name}`}
                        onClick={() => openEditModal(target)}
                      >
                        <Edit3 className="size-3.5" aria-hidden="true" />
                      </Button>
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        className="text-muted-foreground hover:text-destructive"
                        title="Delete target"
                        aria-label={`Delete ${target.name}`}
                        onClick={() => setDeletingTarget(target)}
                      >
                        <Trash2 className="size-3.5" aria-hidden="true" />
                      </Button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </DataTableShell>

      <DataTableShell
        header={
          <>
            <span className="text-xs font-medium text-foreground">
              Per-Model Offload Routing ({localModels.length} Local Catalog Models)
            </span>
            <Button
              type="button"
              size="xs"
              disabled={savingRoutes}
              onClick={() => void handleSaveRoutes()}
            >
              {savingRoutes ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Save className="size-3.5" aria-hidden="true" />
              )}
              Save Model Routes
            </Button>
          </>
        }
        empty={localModels.length === 0}
        emptyState={
          <p className="text-xs text-muted-foreground">No enabled local catalog models found.</p>
        }
      >
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-border bg-muted/30 text-[11px] text-muted-foreground">
              <th className="px-4 py-2.5 font-medium">Catalog Model</th>
              <th className="px-3 py-2.5 font-medium">Dims / Context</th>
              <th className="px-3 py-2.5 font-medium">Execution Target</th>
              <th className="px-4 py-2.5 font-medium">Remote Model ID Override (Optional)</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {localModels.map((model) => {
              const current = routeDrafts[model.id] || { target_id: "", remote_model_id: "" };
              return (
                <tr key={model.id} className="hover:bg-muted/20">
                  <td className="px-4 py-2.5">
                    <p className="font-semibold text-foreground">{model.display_name}</p>
                    <p className="font-mono text-[11px] text-muted-foreground">{model.id}</p>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5 font-mono text-[11px] tabular-nums">
                    {model.dimensions}d &middot; {model.max_tokens.toLocaleString()} tok
                  </td>
                  <td className="w-56 px-3 py-2.5">
                    <SelectField
                      ariaLabel={`Execution target for ${model.display_name}`}
                      size="sm"
                      value={current.target_id}
                      onValueChange={(val) =>
                        setRouteDrafts((prev) => ({
                          ...prev,
                          [model.id]: {
                            target_id: val,
                            remote_model_id: prev[model.id]?.remote_model_id || "",
                          },
                        }))
                      }
                      options={routeTargetOptions}
                    />
                  </td>
                  <td className="w-64 px-4 py-2.5">
                    <Input
                      aria-label={`Remote model ID override for ${model.display_name}`}
                      value={current.remote_model_id}
                      placeholder={model.model_name}
                      disabled={!current.target_id}
                      onChange={(e) =>
                        setRouteDrafts((prev) => ({
                          ...prev,
                          [model.id]: {
                            target_id: prev[model.id]?.target_id || "",
                            remote_model_id: e.target.value,
                          },
                        }))
                      }
                      className="h-8 font-mono text-[11px]"
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </DataTableShell>

      {modalOpen && (
        <EmbeddingComputeTargetModal
          open={modalOpen}
          onOpenChange={setModalOpen}
          draft={targetDraft}
          setDraft={setTargetDraft}
          providers={providers}
          localCatalogModels={localModels}
          saving={modalSaving}
          testing={modalTesting}
          error={modalError}
          probeResult={modalProbe}
          hasExistingSecret={editingHasSecret}
          onTest={handleModalTest}
          onSave={handleModalSave}
        />
      )}

      {drawerOpen && (
        <EmbeddingWorkerQuickstartDrawer open={drawerOpen} onOpenChange={setDrawerOpen} />
      )}

      <AlertDialog
        open={deletingTarget !== null}
        onOpenChange={(next) => {
          if (!next) setDeletingTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Compute Target?</AlertDialogTitle>
            <AlertDialogDescription>
              This permanently removes{" "}
              <span className="font-semibold text-foreground">{deletingTarget?.name}</span> and its encrypted credentials. Targets referenced as default or by per-model routes cannot be deleted until reassigned.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deletingBusy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={deletingBusy}
              onClick={() => void handleConfirmDeleteTarget()}
            >
              {deletingBusy && <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />}
              Delete Target
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
