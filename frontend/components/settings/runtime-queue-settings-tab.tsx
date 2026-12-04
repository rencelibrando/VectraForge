"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Cpu,
  Gauge,
  Loader2,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  Sliders,
} from "lucide-react";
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
import { apiFetch } from "@/lib/api-client";
import type {
  EmbeddingDeviceOption,
  PlatformAuditLogRecord,
  PlatformRuntimeSettings,
  PlatformRuntimeSettingsResponse,
} from "@/types/rag-contracts";

interface FormDraft {
  embedding_device: EmbeddingDeviceOption;
  allow_trust_remote_code_models: boolean;
  hf_hub_offline: boolean;
  transformers_offline: boolean;
  enable_ingestion_worker: boolean;
  ingestion_max_concurrent: number;
  default_max_chunks_per_document: number;
  max_chunks_per_document_ceiling: number;
  default_max_ocr_pages: number;
  max_ocr_pages_ceiling: number;
  max_local_gpu_concurrent: number;
  max_queue_size: number;
  queue_timeout_seconds: number;
}

function toDraft(settings: PlatformRuntimeSettings): FormDraft {
  return {
    embedding_device: settings.embedding_device,
    allow_trust_remote_code_models: settings.allow_trust_remote_code_models,
    hf_hub_offline: settings.hf_hub_offline,
    transformers_offline: settings.transformers_offline,
    enable_ingestion_worker: settings.enable_ingestion_worker,
    ingestion_max_concurrent: settings.ingestion_max_concurrent,
    default_max_chunks_per_document: settings.default_max_chunks_per_document,
    max_chunks_per_document_ceiling: settings.max_chunks_per_document_ceiling,
    default_max_ocr_pages: settings.default_max_ocr_pages,
    max_ocr_pages_ceiling: settings.max_ocr_pages_ceiling,
    max_local_gpu_concurrent: settings.max_local_gpu_concurrent,
    max_queue_size: settings.max_queue_size,
    queue_timeout_seconds: settings.queue_timeout_seconds,
  };
}

export function RuntimeQueueSettingsTab() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [settings, setSettings] = useState<PlatformRuntimeSettings | null>(null);
  const [draft, setDraft] = useState<FormDraft | null>(null);
  const [pythonReachable, setPythonReachable] = useState(false);
  const [liveTelemetry, setLiveTelemetry] = useState<Record<string, unknown> | null>(null);
  const [auditLogs, setAuditLogs] = useState<PlatformAuditLogRecord[]>([]);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; message: string } | null>(
    null
  );

  // High-risk confirmation dialog for ALLOW_TRUST_REMOTE_CODE_MODELS
  const [remoteCodeDialogOpen, setRemoteCodeDialogOpen] = useState(false);
  const [remoteCodeConfirmed, setRemoteCodeConfirmed] = useState(false);
  const [resetDialogOpen, setResetDialogOpen] = useState(false);

  const loadRuntimeSettings = useCallback(async () => {
    setLoading(true);
    setFeedback(null);
    try {
      const res = await apiFetch<PlatformRuntimeSettingsResponse>("/api/admin/runtime-settings", {
        skipWorkspace: true,
      });
      setSettings(res.settings);
      setDraft(toDraft(res.settings));
      setPythonReachable(Boolean(res.python_reachable));
      setLiveTelemetry(res.live_telemetry || null);
      setAuditLogs(Array.isArray(res.recent_audit_logs) ? res.recent_audit_logs : []);
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to load platform runtime settings.",
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        const res = await apiFetch<PlatformRuntimeSettingsResponse>("/api/admin/runtime-settings", {
          skipWorkspace: true,
        });
        if (cancelled) return;
        setSettings(res.settings);
        setDraft(toDraft(res.settings));
        setPythonReachable(Boolean(res.python_reachable));
        setLiveTelemetry(res.live_telemetry || null);
        setAuditLogs(Array.isArray(res.recent_audit_logs) ? res.recent_audit_logs : []);
      } catch (err) {
        if (cancelled) return;
        setFeedback({
          type: "error",
          message: err instanceof Error ? err.message : "Failed to load platform runtime settings.",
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

  const submitPatch = async (confirmTrustRemoteCode: boolean) => {
    if (!draft) return;
    setSaving(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{
        settings: PlatformRuntimeSettings;
        live_applied: boolean;
      }>("/api/admin/runtime-settings", {
        method: "PATCH",
        skipWorkspace: true,
        json: {
          ...draft,
          ...(confirmTrustRemoteCode ? { confirm_trust_remote_code: true } : {}),
        },
      });
      setSettings(res.settings);
      setDraft(toDraft(res.settings));
      setFeedback({
        type: "success",
        message: res.live_applied
          ? "Runtime settings persisted and hot-applied live to the Python RAG engine."
          : "Runtime settings saved to PostgreSQL (Python engine offline; will apply on boot).",
      });
      void loadRuntimeSettings();
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to apply runtime settings.",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleSaveClick = () => {
    if (!draft || !settings) return;
    const enablingRemoteCode =
      draft.allow_trust_remote_code_models && !settings.allow_trust_remote_code_models;
    if (enablingRemoteCode) {
      setRemoteCodeConfirmed(false);
      setRemoteCodeDialogOpen(true);
      return;
    }
    void submitPatch(false);
  };

  const handleResetToDefaults = async () => {
    setResetting(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{
        settings: PlatformRuntimeSettings;
        live_applied: boolean;
      }>("/api/admin/runtime-settings/reset", {
        method: "POST",
        skipWorkspace: true,
      });
      setSettings(res.settings);
      setDraft(toDraft(res.settings));
      setResetDialogOpen(false);
      setFeedback({
        type: "success",
        message: res.live_applied
          ? "Cleared all overrides and restored process .env defaults live."
          : "Cleared DB overrides back to .env defaults.",
      });
      void loadRuntimeSettings();
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to reset runtime settings.",
      });
    } finally {
      setResetting(false);
    }
  };

  if (loading && !draft) {
    return (
      <Card className="bg-card border border-border rounded-2xl">
        <CardContent className="py-12 flex items-center justify-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="w-4 h-4 animate-spin" />
          Loading live Python runtime telemetry...
        </CardContent>
      </Card>
    );
  }

  if (!draft || !settings) {
    return (
      <Card className="bg-card border border-border rounded-2xl">
        <CardContent className="py-8 space-y-3">
          <p className="text-sm text-destructive">
            {feedback?.message || "Unable to load platform runtime settings."}
          </p>
          <Button type="button" variant="outline" size="sm" onClick={() => void loadRuntimeSettings()}>
            <RefreshCw className="w-3.5 h-3.5 mr-1.5" />
            Retry
          </Button>
        </CardContent>
      </Card>
    );
  }

  const ocrEngine =
    typeof liveTelemetry?.ocr_engine === "string" ? liveTelemetry.ocr_engine : "paddleocr_onnx";
  const activeGpuQueries = Number(liveTelemetry?.active_queries ?? 0);
  const queuedGpuQueries = Number(liveTelemetry?.queued_queries ?? 0);

  return (
    <div className="space-y-5">
      {/* Live Telemetry Summary Strip */}
      <Card className="bg-card border border-border rounded-2xl shadow-sm">
        <CardHeader className="pb-3 border-b border-border/60 flex flex-row flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2 text-base font-semibold">
              <Activity className="w-4 h-4 text-primary" />
              Live Python RAG Runtime Telemetry
            </CardTitle>
            <CardDescription className="text-xs">
              Platform Owner controls apply immediately without restarting services and persist
              across container reboots.
            </CardDescription>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void loadRuntimeSettings()}
            disabled={loading}
            className="rounded-xl h-8 text-xs cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${loading ? "animate-spin" : ""}`} />
            Refresh Telemetry
          </Button>
        </CardHeader>
        <CardContent className="pt-4 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
          <div className="rounded-xl border border-border/70 bg-muted/20 p-3 space-y-1">
            <span className="text-muted-foreground">RAG Engine Link</span>
            <div className="font-semibold flex items-center gap-1.5">
              <Badge variant={pythonReachable ? "default" : "destructive"} className="text-[10px]">
                {pythonReachable ? "Connected" : "Offline"}
              </Badge>
            </div>
          </div>
          <div className="rounded-xl border border-border/70 bg-muted/20 p-3 space-y-1">
            <span className="text-muted-foreground">Active Device / OCR</span>
            <div className="font-semibold font-mono text-foreground">
              {settings.resolved_embedding_device} / {ocrEngine}
            </div>
            <span className="text-[11px] text-muted-foreground">
              CUDA: {settings.cuda_available ? "Available" : "CPU-only host"}
            </span>
          </div>
          <div className="rounded-xl border border-border/70 bg-muted/20 p-3 space-y-1">
            <span className="text-muted-foreground">Ingestion Worker</span>
            <div className="font-semibold text-foreground">
              {settings.ingestion_worker_running ? "Running" : "Stopped"} ({settings.active_ingestion_jobs}/
              {settings.ingestion_max_concurrent})
            </div>
          </div>
          <div className="rounded-xl border border-border/70 bg-muted/20 p-3 space-y-1">
            <span className="text-muted-foreground">Shared Local GPU Queue</span>
            <div className="font-semibold text-foreground">
              Active {activeGpuQueries}/{settings.max_local_gpu_concurrent} · Wait {queuedGpuQueries}/
              {settings.max_queue_size}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Section 1: Embeddings & Offline Mode */}
      <Card className="bg-card border border-border rounded-2xl shadow-sm">
        <CardHeader className="pb-3 border-b border-border/60">
          <CardTitle className="flex items-center gap-2 text-base font-semibold">
            <Cpu className="w-4 h-4 text-primary" />
            Embeddings Hardware &amp; Offline Mode
          </CardTitle>
          <CardDescription className="text-xs">
            Switching device evicts cached local models automatically. Enabling offline flags passes{" "}
            <code>local_files_only=True</code> on subsequent model loads without restart.
          </CardDescription>
        </CardHeader>
        <CardContent className="pt-4 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">
                EMBEDDING_DEVICE
              </label>
              <select
                value={draft.embedding_device}
                onChange={(e) =>
                  setDraft({ ...draft, embedding_device: e.target.value as EmbeddingDeviceOption })
                }
                className="w-full h-9 rounded-xl border border-border bg-background px-3 text-xs text-foreground"
              >
                <option value="cpu">cpu (Default, preserves GPU VRAM)</option>
                <option value="auto">auto (Use CUDA if present, else CPU)</option>
                <option value="cuda" disabled={!settings.cuda_available}>
                  cuda {!settings.cuda_available ? "(Unavailable on this host)" : "(Dedicated GPU)"}
                </option>
                <option value="mps">mps (Apple Silicon)</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <label className="flex items-center justify-between gap-3 rounded-xl border border-border/70 p-3 cursor-pointer">
              <div className="space-y-0.5">
                <div className="text-xs font-medium text-foreground">HF_HUB_OFFLINE</div>
                <div className="text-[11px] text-muted-foreground">
                  Restrict HuggingFace Hub to locally cached weights only.
                </div>
              </div>
              <Switch
                checked={draft.hf_hub_offline}
                onCheckedChange={(checked) => setDraft({ ...draft, hf_hub_offline: checked })}
              />
            </label>

            <label className="flex items-center justify-between gap-3 rounded-xl border border-border/70 p-3 cursor-pointer">
              <div className="space-y-0.5">
                <div className="text-xs font-medium text-foreground">TRANSFORMERS_OFFLINE</div>
                <div className="text-[11px] text-muted-foreground">
                  Enforce air-gapped local loading for transformers and cross-encoders.
                </div>
              </div>
              <Switch
                checked={draft.transformers_offline}
                onCheckedChange={(checked) => setDraft({ ...draft, transformers_offline: checked })}
              />
            </label>
          </div>

          <label className="flex items-center justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-500/5 p-3.5 cursor-pointer">
            <div className="space-y-0.5">
              <div className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                <ShieldAlert className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                ALLOW_TRUST_REMOTE_CODE_MODELS
                <Badge variant="outline" className="text-[10px] border-amber-500/50 text-amber-700 dark:text-amber-300">
                  High Risk
                </Badge>
              </div>
              <div className="text-[11px] text-muted-foreground">
                Allows executing custom Python code from HuggingFace repos (required by nomic/gte
                local models). Enabling triggers an explicit security confirmation and audit log.
              </div>
            </div>
            <Switch
              checked={draft.allow_trust_remote_code_models}
              onCheckedChange={(checked) =>
                setDraft({ ...draft, allow_trust_remote_code_models: checked })
              }
            />
          </label>
        </CardContent>
      </Card>

      {/* Section 2: Ingestion Worker & Default Guardrails */}
      <Card className="bg-card border border-border rounded-2xl shadow-sm">
        <CardHeader className="pb-3 border-b border-border/60">
          <CardTitle className="flex items-center gap-2 text-base font-semibold">
            <Sliders className="w-4 h-4 text-primary" />
            Ingestion Worker &amp; Platform Guardrail Ceilings
          </CardTitle>
          <CardDescription className="text-xs">
            Start/stop the bounded in-process asyncio ingestion worker live and configure default
            chunk/OCR caps plus hard ceilings enforced on workspace KBs.
          </CardDescription>
        </CardHeader>
        <CardContent className="pt-4 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
            <label className="flex items-center justify-between gap-3 rounded-xl border border-border/70 p-3 cursor-pointer">
              <div className="space-y-0.5">
                <div className="text-xs font-medium text-foreground">ENABLE_INGESTION_WORKER</div>
                <div className="text-[11px] text-muted-foreground">
                  Toggle background PostgreSQL job polling live.
                </div>
              </div>
              <Switch
                checked={draft.enable_ingestion_worker}
                onCheckedChange={(checked) =>
                  setDraft({ ...draft, enable_ingestion_worker: checked })
                }
              />
            </label>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">
                INGESTION_MAX_CONCURRENT (1 to 8)
              </label>
              <Input
                type="number"
                min={1}
                max={8}
                value={draft.ingestion_max_concurrent}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    ingestion_max_concurrent: Math.max(1, Math.min(8, Number(e.target.value) || 1)),
                  })
                }
                className="rounded-xl h-9 text-xs"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
            <div className="space-y-1">
              <label className="text-xs font-medium text-foreground">
                Default Max Chunks / Doc
              </label>
              <Input
                type="number"
                min={1}
                max={draft.max_chunks_per_document_ceiling}
                value={draft.default_max_chunks_per_document}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    default_max_chunks_per_document: Math.max(1, Number(e.target.value) || 1),
                  })
                }
                className="rounded-xl h-9 text-xs"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-foreground">
                Platform Ceiling (Chunks)
              </label>
              <Input
                type="number"
                min={100}
                max={250000}
                value={draft.max_chunks_per_document_ceiling}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    max_chunks_per_document_ceiling: Math.max(100, Number(e.target.value) || 100),
                  })
                }
                className="rounded-xl h-9 text-xs"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-foreground">
                Default Max OCR Pages
              </label>
              <Input
                type="number"
                min={0}
                max={draft.max_ocr_pages_ceiling}
                value={draft.default_max_ocr_pages}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    default_max_ocr_pages: Math.max(0, Number(e.target.value) || 0),
                  })
                }
                className="rounded-xl h-9 text-xs"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-foreground">
                Platform Ceiling (OCR Pages)
              </label>
              <Input
                type="number"
                min={1}
                max={1000}
                value={draft.max_ocr_pages_ceiling}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    max_ocr_pages_ceiling: Math.max(1, Number(e.target.value) || 1),
                  })
                }
                className="rounded-xl h-9 text-xs"
              />
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Section 3: Shared Local GPU Queue */}
      <Card className="bg-card border border-border rounded-2xl shadow-sm">
        <CardHeader className="pb-3 border-b border-border/60">
          <CardTitle className="flex items-center gap-2 text-base font-semibold">
            <Gauge className="w-4 h-4 text-primary" />
            Shared Local GPU Queue Limits
          </CardTitle>
          <CardDescription className="text-xs">
            Applies only to the shared platform local GPU endpoint (cloud and external BYOM
            connections run concurrently). Raising concurrency immediately promotes queued requests.
          </CardDescription>
        </CardHeader>
        <CardContent className="pt-4 grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">
              MAX_LOCAL_GPU_CONCURRENT
            </label>
            <Input
              type="number"
              min={1}
              max={32}
              value={draft.max_local_gpu_concurrent}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  max_local_gpu_concurrent: Math.max(1, Math.min(32, Number(e.target.value) || 1)),
                })
              }
              className="rounded-xl h-9 text-xs"
            />
            <p className="text-[11px] text-muted-foreground">
              Unified with legacy alias MAX_CONCURRENT_QUERIES.
            </p>
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">
              MAX_QUEUE_SIZE (1 to 500)
            </label>
            <Input
              type="number"
              min={1}
              max={500}
              value={draft.max_queue_size}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  max_queue_size: Math.max(1, Math.min(500, Number(e.target.value) || 1)),
                })
              }
              className="rounded-xl h-9 text-xs"
            />
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">
              QUEUE_TIMEOUT_SECONDS (10 to 600)
            </label>
            <Input
              type="number"
              min={10}
              max={600}
              value={draft.queue_timeout_seconds}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  queue_timeout_seconds: Math.max(10, Math.min(600, Number(e.target.value) || 10)),
                })
              }
              className="rounded-xl h-9 text-xs"
            />
          </div>
        </CardContent>

        <CardFooter className="border-t border-border/60 py-3.5 flex flex-wrap items-center justify-between gap-3 bg-muted/15">
          <div className="text-xs">
            {feedback ? (
              <span
                className={
                  feedback.type === "success"
                    ? "text-emerald-600 dark:text-emerald-400 font-medium"
                    : "text-destructive font-medium"
                }
              >
                {feedback.message}
              </span>
            ) : (
              <span className="text-muted-foreground">
                Changes are validated, persisted to PostgreSQL, and applied live.
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={saving || resetting}
              onClick={() => setResetDialogOpen(true)}
              className="rounded-xl h-9 text-xs cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5 mr-1.5" />
              Reset to Env Defaults
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={saving || resetting}
              onClick={handleSaveClick}
              className="rounded-xl h-9 px-4 text-xs cursor-pointer"
            >
              {saving ? (
                <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
              ) : (
                <Save className="w-3.5 h-3.5 mr-1.5" />
              )}
              Save &amp; Apply Live
            </Button>
          </div>
        </CardFooter>
      </Card>

      {/* Recent Runtime Audit Trail */}
      {auditLogs.length > 0 && (
        <Card className="bg-card border border-border rounded-2xl shadow-sm">
          <CardHeader className="pb-2 border-b border-border/60">
            <CardTitle className="text-sm font-semibold">Recent Runtime Change Audit Log</CardTitle>
          </CardHeader>
          <CardContent className="pt-3 space-y-2">
            {auditLogs.slice(0, 6).map((entry) => (
              <div
                key={entry.id}
                className="flex flex-wrap items-center justify-between gap-2 text-xs border-b border-border/40 last:border-0 pb-2 last:pb-0"
              >
                <div className="flex items-center gap-2">
                  <Badge variant="outline" className="text-[10px] font-mono">
                    {entry.action}
                  </Badge>
                  <span className="text-muted-foreground">{entry.actor_email || "Platform Owner"}</span>
                </div>
                <span className="text-[11px] text-muted-foreground font-mono">
                  {new Date(entry.created_at).toLocaleString()}
                </span>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {/* Security Confirmation Dialog for ALLOW_TRUST_REMOTE_CODE_MODELS */}
      <Dialog open={remoteCodeDialogOpen} onOpenChange={setRemoteCodeDialogOpen}>
        <DialogContent className="sm:max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-amber-600 dark:text-amber-400">
              <AlertTriangle className="w-5 h-5" />
              Confirm Remote Code Execution Policy
            </DialogTitle>
            <DialogDescription className="text-xs leading-relaxed">
              Enabling <code>ALLOW_TRUST_REMOTE_CODE_MODELS</code> permits SentenceTransformers to
              execute arbitrary Python modules shipped inside third-party HuggingFace repositories
              (such as nomic or gte embedding models). Only enable this if you trust the configured
              model catalog repositories.
            </DialogDescription>
          </DialogHeader>
          <label className="flex items-start gap-2.5 text-xs text-foreground cursor-pointer py-2">
            <input
              type="checkbox"
              checked={remoteCodeConfirmed}
              onChange={(e) => setRemoteCodeConfirmed(e.target.checked)}
              className="mt-0.5"
            />
            <span>
              I understand the security impact and want to enable remote-code model loading on this
              host.
            </span>
          </label>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setRemoteCodeDialogOpen(false)}
              className="rounded-xl cursor-pointer"
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={!remoteCodeConfirmed || saving}
              onClick={() => {
                setRemoteCodeDialogOpen(false);
                void submitPatch(true);
              }}
              className="rounded-xl cursor-pointer"
            >
              Confirm &amp; Apply Live
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Reset to Env Defaults Confirmation Dialog */}
      <Dialog open={resetDialogOpen} onOpenChange={setResetDialogOpen}>
        <DialogContent className="sm:max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle>Reset Runtime Settings to Env Defaults?</DialogTitle>
            <DialogDescription className="text-xs">
              Clears all persisted runtime overrides in PostgreSQL and restores the Python RAG
              service to its startup environment defaults immediately.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setResetDialogOpen(false)}
              className="rounded-xl cursor-pointer"
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={resetting}
              onClick={() => void handleResetToDefaults()}
              className="rounded-xl cursor-pointer"
            >
              {resetting && <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />}
              Reset Now
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
