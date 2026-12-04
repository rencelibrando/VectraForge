"use client";

import { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  Cloud,
  Database,
  FolderArchive,
  HardDrive,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Wifi,
  XCircle,
} from "lucide-react";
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
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { apiFetch } from "@/lib/api-client";
import type {
  BackupProviderCatalogItem,
  BackupProviderType,
  BackupRun,
  BackupSnapshot,
  BackupTarget,
} from "@/types/rag-contracts";

function formatBytes(bytes: number): string {
  const val = Number(bytes) || 0;
  if (val < 1024) return `${val} B`;
  if (val < 1024 * 1024) return `${(val / 1024).toFixed(1)} KB`;
  if (val < 1024 * 1024 * 1024) return `${(val / (1024 * 1024)).toFixed(2)} MB`;
  return `${(val / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

const PROVIDER_LABELS: Record<BackupProviderType, string> = {
  cloudflare_r2: "Cloudflare R2",
  aws_s3: "Amazon S3",
  gcs: "Google Cloud Storage",
  backblaze_b2: "Backblaze B2",
  custom_s3: "Custom S3-Compatible",
};

interface TargetFormState {
  id: string | null;
  name: string;
  provider: BackupProviderType;
  bucket: string;
  region: string;
  endpoint_url: string;
  path_prefix: string;
  force_path_style: boolean;
  retention_max_backups: number;
  include_storage_files: boolean;
  schedule_enabled: boolean;
  schedule_interval_hours: number;
  is_default: boolean;
  // Write-only credentials (never pre-populated from backend)
  account_id: string;
  access_key_id: string;
  secret_access_key: string;
  service_account_json: string;
}

const EMPTY_FORM: TargetFormState = {
  id: null,
  name: "",
  provider: "cloudflare_r2",
  bucket: "",
  region: "auto",
  endpoint_url: "",
  path_prefix: "vectraforge-backups",
  force_path_style: true,
  retention_max_backups: 14,
  include_storage_files: true,
  schedule_enabled: false,
  schedule_interval_hours: 24,
  is_default: true,
  account_id: "",
  access_key_id: "",
  secret_access_key: "",
  service_account_json: "",
};

export function CloudBackupsTab() {
  const [providers, setProviders] = useState<BackupProviderCatalogItem[]>([]);
  const [targets, setTargets] = useState<BackupTarget[]>([]);
  const [runs, setRuns] = useState<BackupRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; message: string } | null>(
    null
  );

  // Target modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [form, setForm] = useState<TargetFormState>(EMPTY_FORM);
  const [savingTarget, setSavingTarget] = useState(false);

  // Action busy trackers
  const [testingTargetId, setTestingTargetId] = useState<string | null>(null);
  const [runningTargetId, setRunningTargetId] = useState<string | null>(null);
  const [deletingTargetId, setDeletingTargetId] = useState<string | null>(null);

  // Remote snapshots drawer/panel
  const [snapshotsTarget, setSnapshotsTarget] = useState<BackupTarget | null>(null);
  const [snapshots, setSnapshots] = useState<BackupSnapshot[]>([]);
  const [loadingSnapshots, setLoadingSnapshots] = useState(false);
  const [deletingSnapshotId, setDeletingSnapshotId] = useState<string | null>(null);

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
      setProviders(provRes.providers || []);
      setTargets(tgtRes.targets || []);
      setRuns(runRes.runs || []);
    } catch (err) {
      if (!silent) {
        setFeedback({
          type: "error",
          message: err instanceof Error ? err.message : "Failed to load backup configuration.",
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
        setProviders(provRes.providers || []);
        setTargets(tgtRes.targets || []);
        setRuns(runRes.runs || []);
      } catch (err) {
        if (cancelled) return;
        setFeedback({
          type: "error",
          message: err instanceof Error ? err.message : "Failed to load backup configuration.",
        });
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void init();
    return () => {
      cancelled = true;
    };
  }, []);

  // Poll every 3s while any backup run is actively running.
  const hasRunningBackup = runs.some((r) => r.status === "running");
  useEffect(() => {
    if (!hasRunningBackup) return undefined;
    const timer = setInterval(() => {
      void loadAll(true);
    }, 3000);
    return () => clearInterval(timer);
  }, [hasRunningBackup, loadAll]);

  const openCreateModal = (providerId: BackupProviderType = "cloudflare_r2") => {
    const meta = providers.find((p) => p.id === providerId);
    setForm({
      ...EMPTY_FORM,
      provider: providerId,
      region: meta?.default_region || "auto",
      force_path_style: providerId !== "aws_s3" && providerId !== "gcs",
      is_default: targets.length === 0,
    });
    setModalOpen(true);
  };

  const openEditModal = (target: BackupTarget) => {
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
        setFeedback({ type: "success", message: `Updated backup target '${form.name}'.` });
      } else {
        await apiFetch("/api/admin/backups/targets", {
          method: "POST",
          skipWorkspace: true,
          json: payload,
        });
        setFeedback({ type: "success", message: `Added encrypted backup target '${form.name}'.` });
      }

      setModalOpen(false);
      await loadAll(true);
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to save backup target.",
      });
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
          ? res.message || `Connection verified (${res.latency_ms}ms).`
          : res.error || "Connection test failed.",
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

  const handleBackupNow = async (target: BackupTarget) => {
    setRunningTargetId(target.id);
    setFeedback(null);
    try {
      await apiFetch(`/api/admin/backups/targets/${encodeURIComponent(target.id)}/run`, {
        method: "POST",
        skipWorkspace: true,
      });
      setFeedback({
        type: "success",
        message: `Started live backup to '${target.name}' (${target.bucket}). Polling progress...`,
      });
      await loadAll(true);
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to start backup run.",
      });
    } finally {
      setRunningTargetId(null);
    }
  };

  const handleDeleteTarget = async (target: BackupTarget) => {
    setDeletingTargetId(target.id);
    setFeedback(null);
    try {
      await apiFetch(`/api/admin/backups/targets/${encodeURIComponent(target.id)}`, {
        method: "DELETE",
        skipWorkspace: true,
      });
      if (snapshotsTarget?.id === target.id) {
        setSnapshotsTarget(null);
        setSnapshots([]);
      }
      setFeedback({ type: "success", message: `Removed backup target '${target.name}'.` });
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

  const loadSnapshotsForTarget = async (target: BackupTarget) => {
    setSnapshotsTarget(target);
    setLoadingSnapshots(true);
    setSnapshots([]);
    try {
      const res = await apiFetch<{ snapshots: BackupSnapshot[] }>(
        `/api/admin/backups/targets/${encodeURIComponent(target.id)}/snapshots`,
        { skipWorkspace: true }
      );
      setSnapshots(res.snapshots || []);
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to list remote snapshots.",
      });
    } finally {
      setLoadingSnapshots(false);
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
      setFeedback({ type: "success", message: `Deleted remote snapshot ${snapshotId}.` });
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
      {/* Restore Key Reminder Banner */}
      <div className="rounded-2xl border border-primary/25 bg-primary/5 px-4 py-3 text-xs text-foreground flex items-start gap-2.5">
        <ShieldCheck className="w-4 h-4 text-primary shrink-0 mt-0.5" />
        <div className="space-y-0.5">
          <p className="font-semibold">Encrypted Multi-Cloud Backups &amp; Restore Reminder</p>
          <p className="text-muted-foreground">
            Cloud credentials are encrypted at rest with AES-256-GCM bound to each target ID and are
            never re-exposed. When restoring a snapshot on a new server with{" "}
            <code>scripts/restore-from-r2.sh</code> or <code>psql</code>, ensure you also restore{" "}
            <code>CREDENTIALS_ENCRYPTION_KEY</code> so stored workspace LLM keys remain decryptable.
          </p>
        </div>
      </div>

      {feedback && (
        <div
          className={`rounded-xl border px-3.5 py-2.5 text-xs font-medium ${
            feedback.type === "success"
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
              : "border-destructive/40 bg-destructive/10 text-destructive"
          }`}
        >
          {feedback.message}
        </div>
      )}

      {/* Cloud Provider Selector Strip + Configured Targets */}
      <Card className="bg-card border border-border rounded-2xl shadow-sm">
        <CardHeader className="pb-3 border-b border-border/60 flex flex-row flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2 text-base font-semibold">
              <Cloud className="w-4 h-4 text-primary" />
              Cloud Backup Targets
            </CardTitle>
            <CardDescription className="text-xs">
              Connect Cloudflare R2, Amazon S3, Google Cloud Storage, Backblaze B2, or any
              SSRF-validated custom S3-compatible bucket.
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
              <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${loading ? "animate-spin" : ""}`} />
              Refresh
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => openCreateModal("cloudflare_r2")}
              className="rounded-xl h-8 text-xs cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5 mr-1.5" />
              Add Cloud Target
            </Button>
          </div>
        </CardHeader>

        <CardContent className="pt-4 space-y-4">
          {/* Quick-Add Provider Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
            {providers.map((prov) => (
              <button
                key={prov.id}
                type="button"
                onClick={() => openCreateModal(prov.id)}
                className="text-left rounded-xl border border-border/70 bg-muted/20 hover:border-primary/50 hover:bg-accent/40 p-3 transition-colors cursor-pointer space-y-1"
              >
                <div className="text-xs font-semibold text-foreground">{prov.name}</div>
                <p className="text-[11px] text-muted-foreground line-clamp-2">{prov.description}</p>
              </button>
            ))}
          </div>

          {loading && targets.length === 0 ? (
            <div className="py-8 flex items-center justify-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="w-4 h-4 animate-spin" />
              Loading backup targets...
            </div>
          ) : targets.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
              No cloud backup targets configured yet. Select a provider above to add one.
            </div>
          ) : (
            <div className="space-y-3">
              {targets.map((target) => (
                <div
                  key={target.id}
                  className="rounded-xl border border-border bg-background/60 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-foreground">{target.name}</span>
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
                          className="text-[10px] border-emerald-500/40 text-emerald-700 dark:text-emerald-300"
                        >
                          <CheckCircle2 className="w-3 h-3 mr-1" />
                          Verified
                        </Badge>
                      )}
                      {target.last_test_status === "error" && (
                        <Badge
                          variant="outline"
                          className="text-[10px] border-destructive/40 text-destructive"
                        >
                          <XCircle className="w-3 h-3 mr-1" />
                          Test Failed
                        </Badge>
                      )}
                    </div>
                    <div className="text-xs text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 font-mono">
                      <span>bucket: {target.bucket}</span>
                      <span>prefix: {target.path_prefix}</span>
                      <span>keep: {target.retention_max_backups}</span>
                      {target.credentials_hint && <span>cred: {target.credentials_hint}</span>}
                    </div>
                    <div className="text-[11px] text-muted-foreground">
                      Storage files: {target.include_storage_files ? "Included" : "DB only"} ·
                      Schedule:{" "}
                      {target.schedule_enabled
                        ? `Every ${target.schedule_interval_hours || 24}h`
                        : "Manual only"}
                    </div>
                    {target.last_test_error && (
                      <p className="text-[11px] text-destructive truncate">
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
                        <Loader2 className="w-3.5 h-3.5 mr-1 animate-spin" />
                      ) : (
                        <Wifi className="w-3.5 h-3.5 mr-1" />
                      )}
                      Test
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={runningTargetId === target.id || hasRunningBackup}
                      onClick={() => void handleBackupNow(target)}
                      className="rounded-xl h-8 text-xs cursor-pointer"
                    >
                      {runningTargetId === target.id ? (
                        <Loader2 className="w-3.5 h-3.5 mr-1 animate-spin" />
                      ) : (
                        <Play className="w-3.5 h-3.5 mr-1" />
                      )}
                      Backup Now
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void loadSnapshotsForTarget(target)}
                      className="rounded-xl h-8 text-xs cursor-pointer"
                    >
                      <FolderArchive className="w-3.5 h-3.5 mr-1" />
                      Snapshots
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => openEditModal(target)}
                      className="rounded-xl h-8 text-xs cursor-pointer"
                    >
                      Edit
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={deletingTargetId === target.id}
                      onClick={() => void handleDeleteTarget(target)}
                      className="rounded-xl h-8 text-xs text-destructive hover:text-destructive cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Remote Snapshots Panel */}
      {snapshotsTarget && (
        <Card className="bg-card border border-border rounded-2xl shadow-sm">
          <CardHeader className="pb-3 border-b border-border/60 flex flex-row items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2 text-sm font-semibold">
                <HardDrive className="w-4 h-4 text-primary" />
                Remote Snapshots: {snapshotsTarget.name} ({snapshotsTarget.bucket})
              </CardTitle>
              <CardDescription className="text-xs">
                Prefix: <code>{snapshotsTarget.path_prefix}/</code>
              </CardDescription>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setSnapshotsTarget(null)}
              className="rounded-xl h-8 text-xs cursor-pointer"
            >
              Close
            </Button>
          </CardHeader>
          <CardContent className="pt-4">
            {loadingSnapshots ? (
              <div className="py-6 flex items-center justify-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="w-4 h-4 animate-spin" />
                Listing remote bucket snapshots...
              </div>
            ) : snapshots.length === 0 ? (
              <p className="text-xs text-muted-foreground py-4 text-center">
                No snapshots found under this prefix yet.
              </p>
            ) : (
              <div className="space-y-2">
                {snapshots.map((snap) => (
                  <div
                    key={snap.snapshot_id}
                    className="rounded-xl border border-border/70 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <div className="space-y-0.5">
                      <div className="font-mono font-semibold text-foreground">
                        {snap.snapshot_id}
                      </div>
                      <div className="text-[11px] text-muted-foreground">
                        {snap.file_count} files · {formatBytes(snap.total_bytes)}
                        {snap.created_at ? ` · ${new Date(snap.created_at).toLocaleString()}` : ""}
                      </div>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={deletingSnapshotId === snap.snapshot_id}
                      onClick={() => void handleDeleteSnapshot(snap.snapshot_id)}
                      className="rounded-xl h-8 text-xs text-destructive hover:text-destructive cursor-pointer"
                    >
                      {deletingSnapshotId === snap.snapshot_id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="w-3.5 h-3.5 mr-1" />
                      )}
                      Delete
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Backup Runs History Table */}
      <Card className="bg-card border border-border rounded-2xl shadow-sm">
        <CardHeader className="pb-3 border-b border-border/60">
          <CardTitle className="flex items-center gap-2 text-base font-semibold">
            <Database className="w-4 h-4 text-primary" />
            Backup Runs History
          </CardTitle>
          <CardDescription className="text-xs">
            Tracks schema, data, and private storage archive sizes, retention pruning, and errors.
          </CardDescription>
        </CardHeader>
        <CardContent className="pt-4">
          {runs.length === 0 ? (
            <p className="text-xs text-muted-foreground py-6 text-center">
              No backup runs recorded yet. Trigger a backup from any configured target above.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left border-collapse">
                <thead>
                  <tr className="border-b border-border text-muted-foreground">
                    <th className="py-2 pr-3 font-medium">Status</th>
                    <th className="py-2 pr-3 font-medium">Target</th>
                    <th className="py-2 pr-3 font-medium">Trigger</th>
                    <th className="py-2 pr-3 font-medium">Sizes (Schema / Data / Storage)</th>
                    <th className="py-2 pr-3 font-medium">Pruned</th>
                    <th className="py-2 font-medium">Started</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/50">
                  {runs.map((run) => (
                    <tr key={run.id}>
                      <td className="py-2.5 pr-3 align-top">
                        <Badge
                          variant={
                            run.status === "completed"
                              ? "default"
                              : run.status === "running"
                                ? "secondary"
                                : "destructive"
                          }
                          className="text-[10px]"
                        >
                          {run.status === "running" && (
                            <Loader2 className="w-3 h-3 mr-1 animate-spin" />
                          )}
                          {run.status}
                        </Badge>
                        {run.error_message && (
                          <p className="text-[11px] text-destructive mt-1 max-w-xs break-words">
                            {run.error_message}
                          </p>
                        )}
                      </td>
                      <td className="py-2.5 pr-3 align-top">
                        <div className="font-medium text-foreground">
                          {run.target_name || run.target_id.slice(0, 8)}
                        </div>
                        <div className="text-[11px] text-muted-foreground font-mono">
                          {run.snapshot_prefix || "-"}
                        </div>
                      </td>
                      <td className="py-2.5 pr-3 align-top capitalize text-muted-foreground">
                        {run.trigger_type}
                      </td>
                      <td className="py-2.5 pr-3 align-top font-mono text-[11px]">
                        {formatBytes(run.schema_bytes)} / {formatBytes(run.data_bytes)} /{" "}
                        {formatBytes(run.storage_bytes)}
                        <div className="text-muted-foreground">
                          Total: {formatBytes(run.total_bytes)}
                        </div>
                      </td>
                      <td className="py-2.5 pr-3 align-top text-muted-foreground">
                        {Array.isArray(run.pruned_snapshots) ? run.pruned_snapshots.length : 0}
                      </td>
                      <td className="py-2.5 align-top font-mono text-[11px] text-muted-foreground">
                        {new Date(run.started_at).toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Add / Edit Cloud Backup Target Dialog */}
      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
        <DialogContent className="sm:max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl">
          <DialogHeader>
            <DialogTitle>
              {form.id ? "Edit Cloud Backup Target" : "Add Cloud Backup Target"}
            </DialogTitle>
            <DialogDescription className="text-xs">
              Credentials are encrypted with AES-256-GCM before saving. Leave credential inputs
              blank when editing to keep existing encrypted keys.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3.5 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="font-medium">Display Name</label>
                <Input
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="Production R2 Vault"
                  className="rounded-xl h-9 text-xs"
                />
              </div>
              <div className="space-y-1">
                <label className="font-medium">Cloud Provider</label>
                <select
                  value={form.provider}
                  disabled={Boolean(form.id)}
                  onChange={(e) => {
                    const nextProv = e.target.value as BackupProviderType;
                    const meta = providers.find((p) => p.id === nextProv);
                    setForm({
                      ...form,
                      provider: nextProv,
                      region: meta?.default_region || "auto",
                      force_path_style: nextProv !== "aws_s3" && nextProv !== "gcs",
                    });
                  }}
                  className="w-full h-9 rounded-xl border border-border bg-background px-2.5 text-xs"
                >
                  {(Object.keys(PROVIDER_LABELS) as BackupProviderType[]).map((key) => (
                    <option key={key} value={key}>
                      {PROVIDER_LABELS[key]}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1">
                <label className="font-medium">Bucket Name</label>
                <Input
                  value={form.bucket}
                  onChange={(e) => setForm({ ...form, bucket: e.target.value })}
                  placeholder="vectraforge-backups"
                  className="rounded-xl h-9 text-xs"
                />
              </div>
              <div className="space-y-1">
                <label className="font-medium">Region</label>
                <Input
                  value={form.region}
                  onChange={(e) => setForm({ ...form, region: e.target.value })}
                  placeholder="auto or us-east-1"
                  className="rounded-xl h-9 text-xs"
                />
              </div>
              <div className="space-y-1">
                <label className="font-medium">Path Prefix</label>
                <Input
                  value={form.path_prefix}
                  onChange={(e) => setForm({ ...form, path_prefix: e.target.value })}
                  placeholder="vectraforge-backups"
                  className="rounded-xl h-9 text-xs"
                />
              </div>
            </div>

            {form.provider !== "gcs" && (
              <div className="space-y-1">
                <label className="font-medium">
                  Endpoint URL {form.provider === "aws_s3" ? "(Optional)" : "(Required or Account ID)"}
                </label>
                <Input
                  value={form.endpoint_url}
                  onChange={(e) => setForm({ ...form, endpoint_url: e.target.value })}
                  placeholder={
                    form.provider === "cloudflare_r2"
                      ? "https://<account-id>.r2.cloudflarestorage.com"
                      : form.provider === "backblaze_b2"
                        ? "https://s3.us-west-004.backblazeb2.com"
                        : "https://s3.example.com"
                  }
                  className="rounded-xl h-9 text-xs font-mono"
                />
              </div>
            )}

            {/* Dynamic Provider Credentials */}
            {form.provider === "gcs" ? (
              <div className="space-y-1">
                <label className="font-medium">
                  Service Account JSON {form.id ? "(Leave blank to keep existing)" : "(Required)"}
                </label>
                <textarea
                  rows={4}
                  value={form.service_account_json}
                  onChange={(e) => setForm({ ...form, service_account_json: e.target.value })}
                  placeholder='{"type":"service_account","project_id":"...","client_email":"...","private_key":"..."}'
                  className="w-full rounded-xl border border-border bg-background p-2.5 text-xs font-mono"
                />
              </div>
            ) : (
              <div className="space-y-3">
                {form.provider === "cloudflare_r2" && (
                  <div className="space-y-1">
                    <label className="font-medium">Cloudflare Account ID (Optional if Endpoint URL set)</label>
                    <Input
                      value={form.account_id}
                      onChange={(e) => setForm({ ...form, account_id: e.target.value })}
                      placeholder="f56a273a03c49e1909beee851b97908c"
                      className="rounded-xl h-9 text-xs font-mono"
                    />
                  </div>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="font-medium">
                      Access Key ID {form.id ? "(Leave blank to keep)" : ""}
                    </label>
                    <Input
                      type="password"
                      autoComplete="off"
                      value={form.access_key_id}
                      onChange={(e) => setForm({ ...form, access_key_id: e.target.value })}
                      placeholder="AKIA..."
                      className="rounded-xl h-9 text-xs font-mono"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="font-medium">
                      Secret Access Key {form.id ? "(Leave blank to keep)" : ""}
                    </label>
                    <Input
                      type="password"
                      autoComplete="off"
                      value={form.secret_access_key}
                      onChange={(e) => setForm({ ...form, secret_access_key: e.target.value })}
                      placeholder="Secret key"
                      className="rounded-xl h-9 text-xs font-mono"
                    />
                  </div>
                </div>
              </div>
            )}

            {/* Retention, Storage & Schedule Controls */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-border/60">
              <div className="space-y-1">
                <label className="font-medium">Retention Cap (Max Snapshots)</label>
                <Input
                  type="number"
                  min={1}
                  max={365}
                  value={form.retention_max_backups}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      retention_max_backups: Math.max(1, Math.min(365, Number(e.target.value) || 14)),
                    })
                  }
                  className="rounded-xl h-9 text-xs"
                />
              </div>
              <div className="space-y-1">
                <label className="font-medium">Schedule Interval (Hours)</label>
                <Input
                  type="number"
                  min={1}
                  max={720}
                  disabled={!form.schedule_enabled}
                  value={form.schedule_interval_hours}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      schedule_interval_hours: Math.max(1, Math.min(720, Number(e.target.value) || 24)),
                    })
                  }
                  className="rounded-xl h-9 text-xs"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <label className="flex items-center justify-between gap-2 rounded-xl border border-border/70 px-3 py-2 cursor-pointer">
                <span>Include Storage Files</span>
                <Switch
                  checked={form.include_storage_files}
                  onCheckedChange={(v) => setForm({ ...form, include_storage_files: v })}
                />
              </label>
              <label className="flex items-center justify-between gap-2 rounded-xl border border-border/70 px-3 py-2 cursor-pointer">
                <span>Auto Schedule</span>
                <Switch
                  checked={form.schedule_enabled}
                  onCheckedChange={(v) => setForm({ ...form, schedule_enabled: v })}
                />
              </label>
              <label className="flex items-center justify-between gap-2 rounded-xl border border-border/70 px-3 py-2 cursor-pointer">
                <span>Set as Default</span>
                <Switch
                  checked={form.is_default}
                  onCheckedChange={(v) => setForm({ ...form, is_default: v })}
                />
              </label>
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setModalOpen(false)}
              className="rounded-xl cursor-pointer"
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={savingTarget || !form.name.trim() || !form.bucket.trim()}
              onClick={() => void handleSaveTarget()}
              className="rounded-xl cursor-pointer"
            >
              {savingTarget && <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />}
              {form.id ? "Save Changes" : "Create Backup Target"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
