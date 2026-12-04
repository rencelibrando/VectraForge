"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Cpu,
  Gauge,
  Loader2,
  RefreshCw,
  RotateCcw,
  Save,
  Sliders,
} from "lucide-react";
import { StatusBanner } from "@/components/layout/page-shell";
import { RuntimeLogsPanel } from "@/components/settings/runtime-logs-panel";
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
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select";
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

const DEVICE_OPTIONS: Array<{ value: EmbeddingDeviceOption; label: string }> = [
  { value: "auto", label: "Auto (CUDA / MPS / CPU)" },
  { value: "cpu", label: "CPU" },
  { value: "cuda", label: "CUDA GPU" },
  { value: "mps", label: "Apple Silicon (MPS)" },
];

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

function clampInt(raw: string, min: number, max: number, fallback: number): number {
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

/**
 * Platform-owner Runtime & Queue control tab for live device selection,
 * ingestion concurrency caps, GPU queue bounds, and audit logs.
 */
export function RuntimeQueueSettingsTab() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [pythonReachable, setPythonReachable] = useState(false);
  const [settings, setSettings] = useState<PlatformRuntimeSettings | null>(null);
  const [draft, setDraft] = useState<FormDraft | null>(null);
  const [liveTelemetry, setLiveTelemetry] = useState<Record<string, unknown> | null>(null);
  const [auditLogs, setAuditLogs] = useState<PlatformAuditLogRecord[]>([]);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; message: string } | null>(
    null
  );
  const [trustDialogOpen, setTrustDialogOpen] = useState(false);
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

  const submitPatch = async (confirmTrustRemoteCode = false) => {
    if (!draft) return;
    setSaving(true);
    setFeedback(null);
    try {
      const normalized: FormDraft = {
        ...draft,
        ingestion_max_concurrent: Math.max(1, Math.min(8, draft.ingestion_max_concurrent || 1)),
        max_chunks_per_document_ceiling: Math.max(
          100,
          Math.min(250000, draft.max_chunks_per_document_ceiling || 100)
        ),
        default_max_chunks_per_document: Math.max(
          1,
          Math.min(
            Math.max(100, draft.max_chunks_per_document_ceiling || 100),
            draft.default_max_chunks_per_document || 1
          )
        ),
        max_ocr_pages_ceiling: Math.max(1, Math.min(1000, draft.max_ocr_pages_ceiling || 1)),
        default_max_ocr_pages: Math.max(
          0,
          Math.min(Math.max(1, draft.max_ocr_pages_ceiling || 1), draft.default_max_ocr_pages || 0)
        ),
        max_local_gpu_concurrent: Math.max(1, Math.min(32, draft.max_local_gpu_concurrent || 1)),
        max_queue_size: Math.max(1, Math.min(500, draft.max_queue_size || 1)),
        queue_timeout_seconds: Math.max(10, Math.min(600, draft.queue_timeout_seconds || 10)),
      };
      const res = await apiFetch<{
        settings: PlatformRuntimeSettings;
        live_applied: boolean;
      }>("/api/admin/runtime-settings", {
        method: "PATCH",
        skipWorkspace: true,
        json: {
          ...normalized,
          ...(confirmTrustRemoteCode ? { confirm_trust_remote_code: true } : {}),
        },
      });
      setSettings(res.settings);
      setDraft(toDraft(res.settings));
      setFeedback({
        type: "success",
        message: res.live_applied
          ? "Runtime settings saved and hot-applied to the Python RAG engine."
          : "Runtime settings saved to PostgreSQL (Python engine offline; applies on boot).",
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
    if (draft.allow_trust_remote_code_models && !settings.allow_trust_remote_code_models) {
      setTrustDialogOpen(true);
      return;
    }
    void submitPatch(false);
  };

  const handleReset = async () => {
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
          <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
          Loading live Python runtime telemetry…
        </CardContent>
      </Card>
    );
  }

  if (!draft || !settings) {
    return (
      <Card className="bg-card border border-border rounded-2xl">
        <CardContent className="py-8 flex flex-col items-center gap-3 text-center">
          <AlertTriangle className="w-6 h-6 text-destructive" aria-hidden="true" />
          <p className="text-sm font-medium text-foreground">
            {feedback?.message || "Platform runtime controls unavailable."}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void loadRuntimeSettings()}
            className="rounded-xl cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
            Retry
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      <Card className="bg-card border border-border rounded-2xl shadow-sm">
        <CardHeader className="pb-4 border-b border-border/60 flex flex-row flex-wrap items-center justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2 text-base font-semibold">
              <Activity className="w-4 h-4 text-primary" aria-hidden="true" />
              Live Python RAG Runtime Status
            </CardTitle>
            <CardDescription className="text-xs mt-1">
              Changes persist to PostgreSQL and hot-apply immediately without service restarts.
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
            <RefreshCw
              className={`w-3.5 h-3.5 mr-1.5 ${loading ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
            Refresh Status
          </Button>
        </CardHeader>
        <CardContent className="pt-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="rounded-xl border border-border/70 bg-muted/20 p-3 space-y-1">
            <span className="text-[11px] font-medium text-muted-foreground">
              Python Engine Status
            </span>
            <div>
              <Badge
                variant="outline"
                className={
                  pythonReachable
                    ? "border-green/30 bg-green-soft text-green"
                    : "border-destructive/30 bg-destructive-soft text-destructive"
                }
              >
                {pythonReachable ? "Connected & Hot-Apply Ready" : "Offline (DB-Only Save)"}
              </Badge>
            </div>
          </div>

          <div className="rounded-xl border border-border/70 bg-muted/20 p-3 space-y-1">
            <span className="text-[11px] font-medium text-muted-foreground">
              Resolved Compute Device
            </span>
            <p className="text-sm font-semibold font-mono text-foreground">
              {settings.resolved_embedding_device}
              <span className="ml-2 text-xs font-sans font-normal text-muted-foreground">
                ({settings.cuda_available ? "CUDA detected" : "CPU mode"})
              </span>
            </p>
          </div>

          <div className="rounded-xl border border-border/70 bg-muted/20 p-3 space-y-1">
            <span className="text-[11px] font-medium text-muted-foreground">
              Ingestion Worker Queue
            </span>
            <p className="text-sm font-semibold text-foreground">
              {settings.ingestion_worker_running ? "Running" : "Stopped"}{" "}
              <span className="text-xs font-normal text-muted-foreground">
                ({settings.active_ingestion_jobs} active jobs)
              </span>
            </p>
          </div>
        </CardContent>
      </Card>

      <Card className="bg-card border border-border rounded-2xl shadow-sm">
        <CardHeader className="pb-4 border-b border-border/60">
          <CardTitle className="flex items-center gap-2 text-base font-semibold">
            <Cpu className="w-4 h-4 text-primary" aria-hidden="true" />
            Embeddings Hardware &amp; Offline Execution
          </CardTitle>
          <CardDescription className="text-xs">
            Switching devices evicts cached local models cleanly. Offline flags enforce local model
            loading (<code className="font-mono">local_files_only=True</code>).
          </CardDescription>
        </CardHeader>
        <CardContent className="pt-5 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-end">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="rt-embedding-device" className="text-xs font-medium">
                  Embedding Execution Device
                </Label>
                <code className="text-[10px] font-mono text-muted-foreground">
                  EMBEDDING_DEVICE
                </code>
              </div>
              <SelectField
                id="rt-embedding-device"
                value={draft.embedding_device}
                onValueChange={(v) =>
                  setDraft({ ...draft, embedding_device: v as EmbeddingDeviceOption })
                }
                options={DEVICE_OPTIONS}
              />
            </div>

            <div className="flex items-center justify-between gap-3 rounded-xl border border-border/70 p-3">
              <div className="space-y-0.5 min-w-0">
                <Label
                  htmlFor="rt-trust-remote-code"
                  className="text-xs font-medium text-foreground cursor-pointer"
                >
                  Allow Remote Model Code
                </Label>
                <p className="text-[11px] text-muted-foreground">
                  Executes custom Hugging Face modeling scripts (
                  <code className="font-mono">ALLOW_TRUST_REMOTE_CODE_MODELS</code>).
                </p>
              </div>
              <Switch
                id="rt-trust-remote-code"
                checked={draft.allow_trust_remote_code_models}
                onCheckedChange={(checked) =>
                  setDraft({ ...draft, allow_trust_remote_code_models: Boolean(checked) })
                }
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="flex items-center justify-between gap-3 rounded-xl border border-border/70 p-3">
              <div className="space-y-0.5 min-w-0">
                <Label
                  htmlFor="rt-hf-offline"
                  className="text-xs font-medium text-foreground cursor-pointer"
                >
                  Hugging Face Hub Offline Mode
                </Label>
                <p className="text-[11px] text-muted-foreground">
                  Restrict Hub downloads to local cache (<code className="font-mono">HF_HUB_OFFLINE</code>).
                </p>
              </div>
              <Switch
                id="rt-hf-offline"
                checked={draft.hf_hub_offline}
                onCheckedChange={(checked) =>
                  setDraft({ ...draft, hf_hub_offline: Boolean(checked) })
                }
              />
            </div>

            <div className="flex items-center justify-between gap-3 rounded-xl border border-border/70 p-3">
              <div className="space-y-0.5 min-w-0">
                <Label
                  htmlFor="rt-transformers-offline"
                  className="text-xs font-medium text-foreground cursor-pointer"
                >
                  Transformers Offline Mode
                </Label>
                <p className="text-[11px] text-muted-foreground">
                  Prevent remote weights lookup (<code className="font-mono">TRANSFORMERS_OFFLINE</code>).
                </p>
              </div>
              <Switch
                id="rt-transformers-offline"
                checked={draft.transformers_offline}
                onCheckedChange={(checked) =>
                  setDraft({ ...draft, transformers_offline: Boolean(checked) })
                }
              />
            </div>
          </div>
        </CardContent>
      </Card>

      <Card className="bg-card border border-border rounded-2xl shadow-sm">
        <CardHeader className="pb-4 border-b border-border/60">
          <CardTitle className="flex items-center gap-2 text-base font-semibold">
            <Sliders className="w-4 h-4 text-primary" aria-hidden="true" />
            Ingestion Worker &amp; Guardrail Ceilings
          </CardTitle>
          <CardDescription className="text-xs">
            Control background ingestion worker execution, concurrency, and hard per-document caps.
          </CardDescription>
        </CardHeader>
        <CardContent className="pt-5 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-center">
            <div className="flex items-center justify-between gap-3 rounded-xl border border-border/70 p-3">
              <div className="space-y-0.5 min-w-0">
                <Label
                  htmlFor="rt-enable-worker"
                  className="text-xs font-medium text-foreground cursor-pointer"
                >
                  Background Ingestion Worker
                </Label>
                <p className="text-[11px] text-muted-foreground">
                  Poll PostgreSQL ingestion jobs automatically (
                  <code className="font-mono">ENABLE_INGESTION_WORKER</code>).
                </p>
              </div>
              <Switch
                id="rt-enable-worker"
                checked={draft.enable_ingestion_worker}
                onCheckedChange={(checked) =>
                  setDraft({ ...draft, enable_ingestion_worker: Boolean(checked) })
                }
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="rt-ingestion-concurrency" className="text-xs font-medium">
                  Concurrent Ingestion Jobs (1 to 8)
                </Label>
                <code className="text-[10px] font-mono text-muted-foreground">
                  INGESTION_MAX_CONCURRENT
                </code>
              </div>
              <Input
                id="rt-ingestion-concurrency"
                type="number"
                min={1}
                max={8}
                value={draft.ingestion_max_concurrent}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    ingestion_max_concurrent: Number(e.target.value) || 0,
                  })
                }
                onBlur={(e) =>
                  setDraft({
                    ...draft,
                    ingestion_max_concurrent: clampInt(e.target.value, 1, 8, 2),
                  })
                }
                className="rounded-xl h-9 text-xs"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
            <div className="space-y-1.5">
              <Label htmlFor="rt-default-chunks" className="text-xs font-medium">
                Default Max Chunks / Doc
              </Label>
              <Input
                id="rt-default-chunks"
                type="number"
                min={1}
                max={draft.max_chunks_per_document_ceiling}
                value={draft.default_max_chunks_per_document}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    default_max_chunks_per_document: Number(e.target.value) || 0,
                  })
                }
                onBlur={(e) =>
                  setDraft({
                    ...draft,
                    default_max_chunks_per_document: clampInt(
                      e.target.value,
                      1,
                      draft.max_chunks_per_document_ceiling,
                      2000
                    ),
                  })
                }
                className="rounded-xl h-9 text-xs"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="rt-ceiling-chunks" className="text-xs font-medium">
                Chunk Ceiling (Platform)
              </Label>
              <Input
                id="rt-ceiling-chunks"
                type="number"
                min={100}
                max={250000}
                value={draft.max_chunks_per_document_ceiling}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    max_chunks_per_document_ceiling: Number(e.target.value) || 0,
                  })
                }
                onBlur={(e) =>
                  setDraft({
                    ...draft,
                    max_chunks_per_document_ceiling: clampInt(e.target.value, 100, 250000, 10000),
                  })
                }
                className="rounded-xl h-9 text-xs"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="rt-default-ocr" className="text-xs font-medium">
                Default Max OCR Pages
              </Label>
              <Input
                id="rt-default-ocr"
                type="number"
                min={0}
                max={draft.max_ocr_pages_ceiling}
                value={draft.default_max_ocr_pages}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    default_max_ocr_pages: Number(e.target.value) || 0,
                  })
                }
                onBlur={(e) =>
                  setDraft({
                    ...draft,
                    default_max_ocr_pages: clampInt(
                      e.target.value,
                      0,
                      draft.max_ocr_pages_ceiling,
                      50
                    ),
                  })
                }
                className="rounded-xl h-9 text-xs"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="rt-ceiling-ocr" className="text-xs font-medium">
                OCR Page Ceiling
              </Label>
              <Input
                id="rt-ceiling-ocr"
                type="number"
                min={1}
                max={1000}
                value={draft.max_ocr_pages_ceiling}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    max_ocr_pages_ceiling: Number(e.target.value) || 0,
                  })
                }
                onBlur={(e) =>
                  setDraft({
                    ...draft,
                    max_ocr_pages_ceiling: clampInt(e.target.value, 1, 1000, 200),
                  })
                }
                className="rounded-xl h-9 text-xs"
              />
            </div>
          </div>
        </CardContent>
      </Card>

      <Card className="bg-card border border-border rounded-2xl shadow-sm">
        <CardHeader className="pb-4 border-b border-border/60">
          <CardTitle className="flex items-center gap-2 text-base font-semibold">
            <Gauge className="w-4 h-4 text-primary" aria-hidden="true" />
            Shared Local GPU Queue Limits
          </CardTitle>
          <CardDescription className="text-xs">
            Applies to the shared platform GPU endpoint. Cloud and BYOM connections execute
            independently.
          </CardDescription>
        </CardHeader>
        <CardContent className="pt-5 grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="rt-gpu-concurrent" className="text-xs font-medium">
                Local GPU Concurrency
              </Label>
              <code className="text-[10px] font-mono text-muted-foreground">1 to 32</code>
            </div>
            <Input
              id="rt-gpu-concurrent"
              type="number"
              min={1}
              max={32}
              value={draft.max_local_gpu_concurrent}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  max_local_gpu_concurrent: Number(e.target.value) || 0,
                })
              }
              onBlur={(e) =>
                setDraft({
                  ...draft,
                  max_local_gpu_concurrent: clampInt(e.target.value, 1, 32, 4),
                })
              }
              className="rounded-xl h-9 text-xs"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="rt-queue-size" className="text-xs font-medium">
                Maximum Queue Size
              </Label>
              <code className="text-[10px] font-mono text-muted-foreground">1 to 500</code>
            </div>
            <Input
              id="rt-queue-size"
              type="number"
              min={1}
              max={500}
              value={draft.max_queue_size}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  max_queue_size: Number(e.target.value) || 0,
                })
              }
              onBlur={(e) =>
                setDraft({
                  ...draft,
                  max_queue_size: clampInt(e.target.value, 1, 500, 100),
                })
              }
              className="rounded-xl h-9 text-xs"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="rt-queue-timeout" className="text-xs font-medium">
                Queue Timeout (Seconds)
              </Label>
              <code className="text-[10px] font-mono text-muted-foreground">10 to 600</code>
            </div>
            <Input
              id="rt-queue-timeout"
              type="number"
              min={10}
              max={600}
              value={draft.queue_timeout_seconds}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  queue_timeout_seconds: Number(e.target.value) || 0,
                })
              }
              onBlur={(e) =>
                setDraft({
                  ...draft,
                  queue_timeout_seconds: clampInt(e.target.value, 10, 600, 60),
                })
              }
              className="rounded-xl h-9 text-xs"
            />
          </div>
        </CardContent>
        <CardFooter className="border-t border-border/60 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-muted/15">
          <div className="min-w-0 flex-1">
            {feedback && (
              <StatusBanner variant={feedback.type}>{feedback.message}</StatusBanner>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={saving || resetting}
              onClick={() => setResetDialogOpen(true)}
              className="rounded-xl text-xs cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
              Restore .env Defaults
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={saving || resetting}
              onClick={handleSaveClick}
              className="rounded-xl text-xs cursor-pointer"
            >
              {saving ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" aria-hidden="true" />
                  Applying…
                </>
              ) : (
                <>
                  <Save className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
                  Save &amp; Apply
                </>
              )}
            </Button>
          </div>
        </CardFooter>
      </Card>

      <RuntimeLogsPanel liveTelemetry={liveTelemetry} auditLogs={auditLogs} />

      <Dialog open={trustDialogOpen} onOpenChange={setTrustDialogOpen}>
        <DialogContent className="sm:max-w-md p-0 flex flex-col overflow-hidden bg-card border-border rounded-2xl">
          <DialogHeader className="p-5 pb-4 border-b border-border/60">
            <DialogTitle className="text-base font-semibold flex items-center gap-2 text-gold">
              <AlertTriangle className="h-4 w-4" aria-hidden="true" />
              Confirm Remote Model Code Execution
            </DialogTitle>
            <DialogDescription className="text-xs mt-1">
              Enabling <code className="font-mono">trust_remote_code=True</code> allows third-party
              Python modeling files fetched from Hugging Face repositories to execute inside the
              worker container.
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="p-5 text-xs text-muted-foreground">
            Only enable this when every custom embedding repository configured in this platform is
            explicitly audited and trusted.
          </DialogBody>
          <DialogFooter className="mx-0 mb-0 p-4 bg-muted/30 border-t border-border">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setTrustDialogOpen(false)}
              className="rounded-xl cursor-pointer"
            >
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setTrustDialogOpen(false);
                void submitPatch(true);
              }}
              className="rounded-xl cursor-pointer"
            >
              Enable &amp; Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={resetDialogOpen} onOpenChange={setResetDialogOpen}>
        <DialogContent className="sm:max-w-md p-0 flex flex-col overflow-hidden bg-card border-border rounded-2xl">
          <DialogHeader className="p-5 pb-4 border-b border-border/60">
            <DialogTitle className="text-base font-semibold">
              Restore Environment Defaults
            </DialogTitle>
            <DialogDescription className="text-xs mt-1">
              Clear all PostgreSQL runtime overrides and revert the live Python service to process{" "}
              <code className="font-mono">.env</code> defaults.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="mx-0 mb-0 p-4 bg-muted/30 border-t border-border">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setResetDialogOpen(false)}
              disabled={resetting}
              className="rounded-xl cursor-pointer"
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={resetting}
              onClick={() => void handleReset()}
              className="rounded-xl cursor-pointer"
            >
              {resetting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" aria-hidden="true" />
                  Restoring…
                </>
              ) : (
                "Restore Defaults"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
