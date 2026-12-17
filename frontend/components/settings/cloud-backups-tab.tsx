"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  Edit3,
  FolderArchive,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Trash2,
  Wifi,
  XCircle,
} from "lucide-react";
import { DataTableShell, StatusBanner } from "@/components/layout/page-shell";
import { useWorkspace } from "@/context/workspace-context";
import { BackupRunsCard } from "@/components/settings/backup-runs-card";
import {
  BackupTargetModal,
  EMPTY_BACKUP_FORM,
  PROVIDER_LABELS,
  type TargetFormState,
} from "@/components/settings/backup-target-modal";
import { RemoteSnapshotsCard } from "@/components/settings/remote-snapshots-card";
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
import { apiFetch } from "@/lib/api-client";
import type {
  BackupProviderCatalogItem,
  BackupRun,
  BackupSnapshot,
  BackupTarget,
} from "@/types/rag-contracts";

export function CloudBackupsTab() {
  const { activeWorkspaceId } = useWorkspace();
  const [providers, setProviders] = useState<BackupProviderCatalogItem[]>([]);
  const [targets, setTargets] = useState<BackupTarget[]>([]);
  const [runs, setRuns] = useState<BackupRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; message: string } | null>(
    null
  );

  const [modalOpen, setModalOpen] = useState(false);
  const [form, setForm] = useState<TargetFormState>(EMPTY_BACKUP_FORM);
  const [savingTarget, setSavingTarget] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const [testingTargetId, setTestingTargetId] = useState<string | null>(null);
  const [runningTargetId, setRunningTargetId] = useState<string | null>(null);
  const [confirmDeleteTarget, setConfirmDeleteTarget] = useState<BackupTarget | null>(null);
  const [deletingTargetId, setDeletingTargetId] = useState<string | null>(null);

  const [snapshotsTarget, setSnapshotsTarget] = useState<BackupTarget | null>(null);
  const [snapshots, setSnapshots] = useState<BackupSnapshot[]>([]);
  const [loadingSnapshots, setLoadingSnapshots] = useState(false);
  const [deletingSnapshotId, setDeletingSnapshotId] = useState<string | null>(null);
  const snapshotsAbortRef = useRef<AbortController | null>(null);

  const loadAll = useCallback(
    async (silent = false) => {
      if (!activeWorkspaceId) return;
      if (!silent) setLoading(true);
      const base = `/api/workspaces/${encodeURIComponent(activeWorkspaceId)}/backups`;
      try {
        const [provRes, tgtRes, runRes] = await Promise.all([
          apiFetch<{ providers: BackupProviderCatalogItem[] }>(`${base}/providers`, {
            workspaceId: activeWorkspaceId,
          }),
          apiFetch<{ targets: BackupTarget[] }>(`${base}/targets`, {
            workspaceId: activeWorkspaceId,
          }),
          apiFetch<{ runs: BackupRun[] }>(`${base}/runs?limit=25`, {
            workspaceId: activeWorkspaceId,
          }),
        ]);
        setProviders(Array.isArray(provRes?.providers) ? provRes.providers : []);
        setTargets(Array.isArray(tgtRes?.targets) ? tgtRes.targets : []);
        setRuns(Array.isArray(runRes?.runs) ? runRes.runs : []);
      } catch (err) {
        if (!silent) {
          setFeedback({
            type: "error",
            message: err instanceof Error ? err.message : "Failed to load cloud backup targets.",
          });
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [activeWorkspaceId]
  );

  useEffect(() => {
    if (!activeWorkspaceId) return;
    let cancelled = false;
    const base = `/api/workspaces/${encodeURIComponent(activeWorkspaceId)}/backups`;
    async function init() {
      try {
        const [provRes, tgtRes, runRes] = await Promise.all([
          apiFetch<{ providers: BackupProviderCatalogItem[] }>(`${base}/providers`, {
            workspaceId: activeWorkspaceId,
          }),
          apiFetch<{ targets: BackupTarget[] }>(`${base}/targets`, {
            workspaceId: activeWorkspaceId,
          }),
          apiFetch<{ runs: BackupRun[] }>(`${base}/runs?limit=25`, {
            workspaceId: activeWorkspaceId,
          }),
        ]);
        if (cancelled) return;
        setProviders(Array.isArray(provRes?.providers) ? provRes.providers : []);
        setTargets(Array.isArray(tgtRes?.targets) ? tgtRes.targets : []);
        setRuns(Array.isArray(runRes?.runs) ? runRes.runs : []);
      } catch (err) {
        if (!cancelled) {
          setFeedback({
            type: "error",
            message: err instanceof Error ? err.message : "Failed to load cloud backup targets.",
          });
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void init();
    return () => {
      cancelled = true;
      snapshotsAbortRef.current?.abort();
    };
  }, [activeWorkspaceId]);

  const hasRunningBackup = runs.some((r) => r.status === "running");
  useEffect(() => {
    if (!hasRunningBackup) return;
    const timer = setInterval(() => {
      void loadAll(true);
    }, 3000);
    return () => clearInterval(timer);
  }, [hasRunningBackup, loadAll]);

  const openCreateModal = () => {
    const defaultProv = providers[0]?.id || "cloudflare_r2";
    const meta = providers.find((p) => p.id === defaultProv);
    setModalError(null);
    setForm({
      ...EMPTY_BACKUP_FORM,
      provider: defaultProv,
      region: meta?.default_region || "auto",
      force_path_style: defaultProv !== "aws_s3" && defaultProv !== "gcs",
      is_default: targets.length === 0,
    });
    setModalOpen(true);
  };

  const openEditModal = (target: BackupTarget) => {
    setModalError(null);
    setForm({
      id: target.id,
      name: target.name,
      provider: target.provider,
      bucket: target.bucket,
      region: target.region,
      endpoint_url: target.endpoint_url || "",
      path_prefix: target.path_prefix,
      force_path_style: target.force_path_style,
      retention_max_backups: target.retention_max_backups,
      include_storage_files: target.include_storage_files,
      schedule_enabled: target.schedule_enabled,
      schedule_interval_hours: target.schedule_interval_hours || 24,
      is_default: target.is_default,
      account_id: "",
      access_key_id: "",
      secret_access_key: "",
      service_account_json: "",
    });
    setModalOpen(true);
  };

  const handleSaveTarget = async () => {
    setSavingTarget(true);
    setModalError(null);
    setFeedback(null);
    try {
      const credentials: Record<string, string> = {};
      if (form.provider === "gcs") {
        if (form.service_account_json.trim()) {
          credentials.service_account_json = form.service_account_json.trim();
        }
      } else {
        if (form.account_id.trim()) credentials.account_id = form.account_id.trim();
        if (form.access_key_id.trim()) credentials.access_key_id = form.access_key_id.trim();
        if (form.secret_access_key.trim()) {
          credentials.secret_access_key = form.secret_access_key.trim();
        }
      }

      const base = `/api/workspaces/${encodeURIComponent(activeWorkspaceId || "")}/backups`;
      const payload: Record<string, unknown> = {
        name: form.name.trim(),
        provider: form.provider,
        bucket: form.bucket.trim(),
        region: form.region.trim() || "auto",
        endpoint_url: form.endpoint_url.trim() || null,
        path_prefix: form.path_prefix.trim() || "vectraforge-workspace-backups",
        force_path_style: form.force_path_style,
        retention_max_backups: form.retention_max_backups,
        include_storage_files: form.include_storage_files,
        schedule_enabled: form.schedule_enabled,
        schedule_interval_hours: form.schedule_enabled ? form.schedule_interval_hours : null,
        is_default: form.is_default,
      };
      if (Object.keys(credentials).length > 0 || !form.id) {
        payload.credentials = credentials;
      }

      if (form.id) {
        await apiFetch(`${base}/targets/${encodeURIComponent(form.id)}`, {
          method: "PATCH",
          workspaceId: activeWorkspaceId,
          json: payload,
        });
        setFeedback({ type: "success", message: `Updated backup target "${form.name}".` });
      } else {
        await apiFetch(`${base}/targets`, {
          method: "POST",
          workspaceId: activeWorkspaceId,
          json: payload,
        });
        setFeedback({
          type: "success",
          message: `Added encrypted backup target "${form.name}".`,
        });
      }

      setModalOpen(false);
      await loadAll(true);
    } catch (err) {
      setModalError(err instanceof Error ? err.message : "Failed to save backup target.");
    } finally {
      setSavingTarget(false);
    }
  };

  const handleTestConnection = async (target: BackupTarget) => {
    if (!activeWorkspaceId) return;
    setTestingTargetId(target.id);
    setFeedback(null);
    const base = `/api/workspaces/${encodeURIComponent(activeWorkspaceId)}/backups`;
    try {
      const res = await apiFetch<{
        ok: boolean;
        latency_ms: number;
        message?: string;
        error?: string;
      }>(`${base}/targets/${encodeURIComponent(target.id)}/test`, {
        method: "POST",
        workspaceId: activeWorkspaceId,
      });
      setFeedback({
        type: res.ok ? "success" : "error",
        message: res.ok
          ? `${target.name}: Connected in ${res.latency_ms}ms (${res.message || "Bucket reachable"}).`
          : `${target.name}: ${res.error || "Connection test failed."}`,
      });
      await loadAll(true);
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Connection test failed.",
      });
    } finally {
      setTestingTargetId(null);
    }
  };

  const handleTriggerRun = async (target: BackupTarget) => {
    if (!activeWorkspaceId) return;
    setRunningTargetId(target.id);
    setFeedback(null);
    const base = `/api/workspaces/${encodeURIComponent(activeWorkspaceId)}/backups`;
    try {
      await apiFetch(`${base}/targets/${encodeURIComponent(target.id)}/run`, {
        method: "POST",
        workspaceId: activeWorkspaceId,
      });
      setFeedback({
        type: "success",
        message: `Workspace backup snapshot started for "${target.name}". Status updates automatically.`,
      });
      await loadAll(true);
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to trigger backup run.",
      });
    } finally {
      setRunningTargetId(null);
    }
  };

  const handleConfirmDeleteTarget = async () => {
    if (!confirmDeleteTarget || !activeWorkspaceId) return;
    setDeletingTargetId(confirmDeleteTarget.id);
    setFeedback(null);
    const base = `/api/workspaces/${encodeURIComponent(activeWorkspaceId)}/backups`;
    try {
      await apiFetch(`${base}/targets/${encodeURIComponent(confirmDeleteTarget.id)}`, {
        method: "DELETE",
        workspaceId: activeWorkspaceId,
      });
      if (snapshotsTarget?.id === confirmDeleteTarget.id) {
        snapshotsAbortRef.current?.abort();
        setSnapshotsTarget(null);
      }
      setFeedback({
        type: "success",
        message: `Deleted backup target "${confirmDeleteTarget.name}". Remote snapshots remain untouched.`,
      });
      setConfirmDeleteTarget(null);
      await loadAll(true);
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to delete backup target.",
      });
    } finally {
      setDeletingTargetId(null);
    }
  };

  const handleLoadSnapshots = async (target: BackupTarget) => {
    if (!activeWorkspaceId) return;
    snapshotsAbortRef.current?.abort();
    const controller = new AbortController();
    snapshotsAbortRef.current = controller;
    const base = `/api/workspaces/${encodeURIComponent(activeWorkspaceId)}/backups`;

    setSnapshotsTarget(target);
    setLoadingSnapshots(true);
    setSnapshots([]);
    try {
      const res = await apiFetch<{ snapshots: BackupSnapshot[] }>(
        `${base}/targets/${encodeURIComponent(target.id)}/snapshots`,
        { signal: controller.signal, workspaceId: activeWorkspaceId }
      );
      if (controller.signal.aborted) return;
      setSnapshots(Array.isArray(res?.snapshots) ? res.snapshots : []);
    } catch (err) {
      if (controller.signal.aborted) return;
      setFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to list remote snapshots.",
      });
    } finally {
      if (!controller.signal.aborted) {
        setLoadingSnapshots(false);
      }
    }
  };

  const handleDeleteSnapshot = async (snapshotId: string) => {
    if (!snapshotsTarget || !activeWorkspaceId) return;
    setDeletingSnapshotId(snapshotId);
    const base = `/api/workspaces/${encodeURIComponent(activeWorkspaceId)}/backups`;
    try {
      await apiFetch(
        `${base}/targets/${encodeURIComponent(snapshotsTarget.id)}/snapshots/${encodeURIComponent(snapshotId)}`,
        { method: "DELETE", workspaceId: activeWorkspaceId }
      );
      setSnapshots((prev) => prev.filter((s) => s.snapshot_id !== snapshotId));
      setFeedback({ type: "success", message: `Deleted remote snapshot "${snapshotId}".` });
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to delete remote snapshot.",
      });
    } finally {
      setDeletingSnapshotId(null);
    }
  };

  return (
    <div className="space-y-5">
      <StatusBanner variant="info" title="Workspace-Scoped Encrypted Snapshots (BYOB)">
        Workspace Cloud Backups export only the active workspace&apos;s knowledge bases, document
        chunks, chat sessions, evaluations, non-secret settings, and uploaded documents. Other
        workspaces, user accounts, and encrypted API keys are never included. Target credentials are
        encrypted with AES-256-GCM bound to your workspace and target ID, and custom endpoints must
        use public HTTPS URLs.
      </StatusBanner>

      {feedback && (
        <StatusBanner variant={feedback.type} onDismiss={() => setFeedback(null)}>
          {feedback.message}
        </StatusBanner>
      )}

      <DataTableShell
        header={
          <>
            <div>
              <span className="text-xs font-medium text-foreground">
                Cloud Backup Destinations
              </span>
              <p className="text-[11px] text-muted-foreground">
                Cloudflare R2, Amazon S3, Google Cloud Storage, Backblaze B2, and custom
                S3-compatible object stores.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => void loadAll()}
                disabled={loading}
              >
                <RefreshCw
                  className={`size-3.5 ${loading ? "animate-spin" : ""}`}
                  aria-hidden="true"
                />
                Refresh
              </Button>
              <Button type="button" size="xs" onClick={openCreateModal}>
                <Plus className="size-3.5" aria-hidden="true" />
                Add Target
              </Button>
            </div>
          </>
        }
        loading={loading}
        loadingState={
          <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            Loading configured backup destinations…
          </div>
        }
        empty={!loading && targets.length === 0}
        emptyState={
          <div className="space-y-1.5">
            <p className="text-sm font-medium text-foreground">
              No cloud backup destinations configured yet.
            </p>
            <p className="mx-auto max-w-md text-xs text-muted-foreground">
              Add a Cloudflare R2, Amazon S3, GCS, Backblaze B2, or custom S3 bucket to run
              encrypted database and storage snapshots.
            </p>
          </div>
        }
      >
        <div className="divide-y divide-border">
          {targets.map((target) => (
            <div
              key={target.id}
              className="flex flex-col justify-between gap-4 px-4 py-3.5 transition-colors hover:bg-muted/25 lg:flex-row lg:items-center"
            >
              <div className="min-w-0 space-y-1.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[13px] font-semibold text-foreground">{target.name}</span>
                  <Badge variant="outline" className="text-[10px]">
                    {PROVIDER_LABELS[target.provider] || target.provider}
                  </Badge>
                  {target.is_default && (
                    <Badge variant="secondary" className="text-[10px]">
                      Default
                    </Badge>
                  )}
                  {target.last_test_status === "ok" && (
                    <Badge variant="success" className="text-[10px]">
                      <CheckCircle2 className="size-3" aria-hidden="true" />
                      Verified
                    </Badge>
                  )}
                  {target.last_test_status === "error" && (
                    <Badge variant="destructive" className="text-[10px]">
                      <XCircle className="size-3" aria-hidden="true" />
                      Test Failed
                    </Badge>
                  )}
                </div>

                <div className="flex flex-wrap gap-x-3 gap-y-1 font-mono text-[11px] text-muted-foreground">
                  <span>bucket: {target.bucket}</span>
                  <span>prefix: {target.path_prefix || "/"}</span>
                  <span>region: {target.region}</span>
                  <span className="tabular-nums">retain: {target.retention_max_backups}</span>
                  {target.credentials_hint && <span>cred: {target.credentials_hint}</span>}
                </div>
                <div className="text-[11px] text-muted-foreground">
                  Storage files: {target.include_storage_files ? "Included" : "DB only"}{" "}
                  &middot; Schedule:{" "}
                  {target.schedule_enabled
                    ? `Every ${target.schedule_interval_hours || 24}h`
                    : "Manual only"}
                </div>
                {target.last_test_error && (
                  <p className="break-words text-[11px] text-destructive">
                    Last test error: {target.last_test_error}
                  </p>
                )}
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={testingTargetId === target.id}
                  onClick={() => void handleTestConnection(target)}
                >
                  {testingTargetId === target.id ? (
                    <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Wifi className="size-3.5" aria-hidden="true" />
                  )}
                  Test
                </Button>

                <Button
                  type="button"
                  size="xs"
                  disabled={runningTargetId === target.id}
                  onClick={() => void handleTriggerRun(target)}
                >
                  {runningTargetId === target.id ? (
                    <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Play className="size-3.5" aria-hidden="true" />
                  )}
                  Backup Now
                </Button>

                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => void handleLoadSnapshots(target)}
                >
                  <FolderArchive className="size-3.5" aria-hidden="true" />
                  Snapshots
                </Button>

                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Edit backup target ${target.name}`}
                  onClick={() => openEditModal(target)}
                >
                  <Edit3 className="size-3.5" aria-hidden="true" />
                </Button>

                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  disabled={deletingTargetId === target.id}
                  aria-label={`Delete backup target ${target.name}`}
                  onClick={() => setConfirmDeleteTarget(target)}
                  className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                >
                  {deletingTargetId === target.id ? (
                    <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Trash2 className="size-3.5" aria-hidden="true" />
                  )}
                </Button>
              </div>
            </div>
          ))}
        </div>
      </DataTableShell>

      {snapshotsTarget && (
        <RemoteSnapshotsCard
          target={snapshotsTarget}
          snapshots={snapshots}
          loading={loadingSnapshots}
          deletingSnapshotId={deletingSnapshotId}
          onClose={() => {
            snapshotsAbortRef.current?.abort();
            setSnapshotsTarget(null);
          }}
          onDeleteSnapshot={handleDeleteSnapshot}
        />
      )}

      <BackupRunsCard runs={runs} />

      <BackupTargetModal
        open={modalOpen}
        onOpenChange={setModalOpen}
        form={form}
        setForm={setForm}
        providers={providers}
        saving={savingTarget}
        error={modalError}
        onSave={handleSaveTarget}
      />

      <AlertDialog
        open={Boolean(confirmDeleteTarget)}
        onOpenChange={(open) => {
          if (!open && !deletingTargetId) setConfirmDeleteTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Backup Destination</AlertDialogTitle>
            <AlertDialogDescription>
              Remove destination{" "}
              <span className="font-semibold text-foreground">{confirmDeleteTarget?.name}</span> (
              <span className="font-mono">{confirmDeleteTarget?.bucket}</span>)? Existing snapshots
              already stored inside your cloud bucket remain untouched and can still be restored
              manually.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={Boolean(deletingTargetId)}>Cancel</AlertDialogCancel>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={Boolean(deletingTargetId)}
              onClick={() => void handleConfirmDeleteTarget()}
            >
              {deletingTargetId ? (
                <>
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                  Deleting…
                </>
              ) : (
                "Delete Destination"
              )}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
