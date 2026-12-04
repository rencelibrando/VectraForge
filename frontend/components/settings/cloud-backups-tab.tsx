"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  Cloud,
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
import { StatusBanner } from "@/components/layout/page-shell";
import { BackupRunsCard } from "@/components/settings/backup-runs-card";
import {
  BackupTargetModal,
  EMPTY_BACKUP_FORM,
  PROVIDER_LABELS,
  type TargetFormState,
} from "@/components/settings/backup-target-modal";
import { RemoteSnapshotsCard } from "@/components/settings/remote-snapshots-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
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
import { apiFetch } from "@/lib/api-client";
import type {
  BackupProviderCatalogItem,
  BackupRun,
  BackupSnapshot,
  BackupTarget,
} from "@/types/rag-contracts";

/**
 * Platform-owner Multi-Cloud Backups management tab.
 */
export function CloudBackupsTab() {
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

  const loadAll = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [provRes, tgtRes, runRes] = await Promise.all([
        apiFetch<{ providers: BackupProviderCatalogItem[] }>("/api/admin/backups/providers", {
          skipWorkspace: true,
        }),
        apiFetch<{ targets: BackupTarget[] }>("/api/admin/backups/targets", {
          skipWorkspace: true,
        }),
        apiFetch<{ runs: BackupRun[] }>("/api/admin/backups/runs?limit=25", {
          skipWorkspace: true,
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
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        const [provRes, tgtRes, runRes] = await Promise.all([
          apiFetch<{ providers: BackupProviderCatalogItem[] }>("/api/admin/backups/providers", {
            skipWorkspace: true,
          }),
          apiFetch<{ targets: BackupTarget[] }>("/api/admin/backups/targets", {
            skipWorkspace: true,
          }),
          apiFetch<{ runs: BackupRun[] }>("/api/admin/backups/runs?limit=25", {
            skipWorkspace: true,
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
  }, []);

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

      const payload: Record<string, unknown> = {
        name: form.name.trim(),
        provider: form.provider,
        bucket: form.bucket.trim(),
        region: form.region.trim() || "auto",
        endpoint_url: form.endpoint_url.trim() || null,
        path_prefix: form.path_prefix.trim() || "vectraforge-backups",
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
        await apiFetch(`/api/admin/backups/targets/${encodeURIComponent(form.id)}`, {
          method: "PATCH",
          skipWorkspace: true,
          json: payload,
        });
        setFeedback({ type: "success", message: `Updated backup target "${form.name}".` });
      } else {
        await apiFetch("/api/admin/backups/targets", {
          method: "POST",
          skipWorkspace: true,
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
    setTestingTargetId(target.id);
    setFeedback(null);
    try {
      const res = await apiFetch<{
        ok: boolean;
        latency_ms: number;
        message?: string;
        error?: string;
      }>(`/api/admin/backups/targets/${encodeURIComponent(target.id)}/test`, {
        method: "POST",
        skipWorkspace: true,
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
    setRunningTargetId(target.id);
    setFeedback(null);
    try {
      await apiFetch(`/api/admin/backups/targets/${encodeURIComponent(target.id)}/run`, {
        method: "POST",
        skipWorkspace: true,
      });
      setFeedback({
        type: "success",
        message: `Backup snapshot started for "${target.name}". Status updates automatically.`,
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
    if (!confirmDeleteTarget) return;
    setDeletingTargetId(confirmDeleteTarget.id);
    setFeedback(null);
    try {
      await apiFetch(`/api/admin/backups/targets/${encodeURIComponent(confirmDeleteTarget.id)}`, {
        method: "DELETE",
        skipWorkspace: true,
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
    snapshotsAbortRef.current?.abort();
    const controller = new AbortController();
    snapshotsAbortRef.current = controller;

    setSnapshotsTarget(target);
    setLoadingSnapshots(true);
    setSnapshots([]);
    try {
      const res = await apiFetch<{ snapshots: BackupSnapshot[] }>(
        `/api/admin/backups/targets/${encodeURIComponent(target.id)}/snapshots`,
        { skipWorkspace: true, signal: controller.signal }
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
    if (!snapshotsTarget) return;
    setDeletingSnapshotId(snapshotId);
    try {
      await apiFetch(
        `/api/admin/backups/targets/${encodeURIComponent(snapshotsTarget.id)}/snapshots/${encodeURIComponent(snapshotId)}`,
        { method: "DELETE", skipWorkspace: true }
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
    <div className="space-y-6">
      <StatusBanner variant="info" title="Encrypted Multi-Cloud Snapshots (BYOB)">
        Cloud credentials are encrypted at rest with AES-256-GCM bound to each target ID and are
        never re-exposed. When restoring a snapshot via{" "}
        <code className="font-mono">scripts/restore-from-r2.sh</code> or{" "}
        <code className="font-mono">psql</code>, restore{" "}
        <code className="font-mono">CREDENTIALS_ENCRYPTION_KEY</code> as well so stored workspace
        LLM credentials remain decryptable.
      </StatusBanner>

      {feedback && <StatusBanner variant={feedback.type}>{feedback.message}</StatusBanner>}

      <Card className="bg-card border border-border rounded-2xl shadow-sm">
        <CardHeader className="pb-4 border-b border-border/60 flex flex-row flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2 text-base font-semibold">
              <Cloud className="w-4 h-4 text-primary" aria-hidden="true" />
              Cloud Backup Destinations
            </CardTitle>
            <CardDescription className="text-xs mt-1">
              Supports Cloudflare R2, Amazon S3, Google Cloud Storage, Backblaze B2, and custom
              S3-compatible object stores.
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void loadAll()}
              disabled={loading}
              className="rounded-xl h-8 text-xs cursor-pointer"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 mr-1 ${loading ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
              Refresh
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={openCreateModal}
              className="rounded-xl h-8 text-xs cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5 mr-1" aria-hidden="true" />
              Add Target
            </Button>
          </div>
        </CardHeader>

        <CardContent className="pt-4 space-y-3">
          {loading ? (
            <div className="py-8 flex items-center justify-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              Loading configured backup destinations…
            </div>
          ) : targets.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border py-10 px-6 text-center space-y-2">
              <p className="text-sm font-medium text-foreground">
                No cloud backup destinations configured yet.
              </p>
              <p className="text-xs text-muted-foreground max-w-md mx-auto">
                Add a Cloudflare R2, Amazon S3, GCS, Backblaze B2, or custom S3 bucket to run
                encrypted database and storage snapshots.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {targets.map((target) => (
                <div
                  key={target.id}
                  className="rounded-xl border border-border/80 bg-background/60 p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                >
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-sm text-foreground">{target.name}</span>
                      <Badge variant="outline" className="text-[10px]">
                        {PROVIDER_LABELS[target.provider] || target.provider}
                      </Badge>
                      {target.is_default && (
                        <Badge variant="secondary" className="text-[10px]">
                          Default
                        </Badge>
                      )}
                      {target.last_test_status === "ok" && (
                        <Badge
                          variant="outline"
                          className="text-[10px] border-green/40 bg-green-soft text-green"
                        >
                          <CheckCircle2 className="w-3 h-3 mr-1" aria-hidden="true" />
                          Verified
                        </Badge>
                      )}
                      {target.last_test_status === "error" && (
                        <Badge
                          variant="outline"
                          className="text-[10px] border-destructive/40 bg-destructive-soft text-destructive"
                        >
                          <XCircle className="w-3 h-3 mr-1" aria-hidden="true" />
                          Test Failed
                        </Badge>
                      )}
                    </div>

                    <div className="text-xs text-muted-foreground font-mono flex flex-wrap gap-x-3 gap-y-1">
                      <span>bucket: {target.bucket}</span>
                      <span>prefix: {target.path_prefix || "/"}</span>
                      <span>region: {target.region}</span>
                      <span>retain: {target.retention_max_backups}</span>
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
                      <p className="text-[11px] text-destructive break-words">
                        Last test error: {target.last_test_error}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={testingTargetId === target.id}
                      onClick={() => void handleTestConnection(target)}
                      className="rounded-xl h-8 text-xs cursor-pointer"
                    >
                      {testingTargetId === target.id ? (
                        <Loader2 className="w-3.5 h-3.5 mr-1 animate-spin" aria-hidden="true" />
                      ) : (
                        <Wifi className="w-3.5 h-3.5 mr-1" aria-hidden="true" />
                      )}
                      Test
                    </Button>

                    <Button
                      type="button"
                      size="sm"
                      disabled={runningTargetId === target.id}
                      onClick={() => void handleTriggerRun(target)}
                      className="rounded-xl h-8 text-xs cursor-pointer"
                    >
                      {runningTargetId === target.id ? (
                        <Loader2 className="w-3.5 h-3.5 mr-1 animate-spin" aria-hidden="true" />
                      ) : (
                        <Play className="w-3.5 h-3.5 mr-1" aria-hidden="true" />
                      )}
                      Backup Now
                    </Button>

                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => void handleLoadSnapshots(target)}
                      className="rounded-xl h-8 text-xs cursor-pointer"
                    >
                      <FolderArchive className="w-3.5 h-3.5 mr-1" aria-hidden="true" />
                      Snapshots
                    </Button>

                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Edit backup target ${target.name}`}
                      onClick={() => openEditModal(target)}
                      className="rounded-xl cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5" aria-hidden="true" />
                    </Button>

                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      disabled={deletingTargetId === target.id}
                      aria-label={`Delete backup target ${target.name}`}
                      onClick={() => setConfirmDeleteTarget(target)}
                      className="rounded-xl text-destructive hover:text-destructive hover:bg-destructive/10 cursor-pointer"
                    >
                      {deletingTargetId === target.id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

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

      <Dialog
        open={Boolean(confirmDeleteTarget)}
        onOpenChange={(open) => {
          if (!open) setConfirmDeleteTarget(null);
        }}
      >
        <DialogContent className="sm:max-w-md p-0 flex flex-col overflow-hidden bg-card border-border rounded-2xl">
          <DialogHeader className="p-5 pb-4 border-b border-border/60">
            <DialogTitle className="text-base font-semibold text-destructive">
              Delete Backup Destination
            </DialogTitle>
            <DialogDescription className="text-xs mt-1">
              Remove destination{" "}
              <span className="font-semibold text-foreground">{confirmDeleteTarget?.name}</span> (
              <span className="font-mono">{confirmDeleteTarget?.bucket}</span>)?
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="p-5 text-xs text-muted-foreground">
            Existing snapshots already stored inside your cloud bucket remain untouched and can
            still be restored manually.
          </DialogBody>
          <DialogFooter className="mx-0 mb-0 p-4 bg-muted/30 border-t border-border">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setConfirmDeleteTarget(null)}
              disabled={Boolean(deletingTargetId)}
              className="rounded-xl cursor-pointer"
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={Boolean(deletingTargetId)}
              onClick={() => void handleConfirmDeleteTarget()}
              className="rounded-xl cursor-pointer"
            >
              {deletingTargetId ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" aria-hidden="true" />
                  Deleting…
                </>
              ) : (
                "Delete Destination"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
