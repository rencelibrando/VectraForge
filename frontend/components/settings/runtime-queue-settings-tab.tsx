"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Cpu,
  Gauge,
  Loader2,
  RefreshCw,
  RotateCcw,
  Save,
} from "lucide-react";
import {
  MetricStrip,
  MetricStripItem,
  PropertyList,
  PropertyRow,
  SectionGroup,
  SectionRow,
  StatusBanner,
} from "@/components/layout/page-shell";
import { RuntimeLogsPanel } from "@/components/settings/runtime-logs-panel";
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
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { apiFetch } from "@/lib/api-client";
import { formatComputeModeLabel } from "@/lib/embedding-compute";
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
      const res = await apiFetch<PlatformRuntimeSettingsResponse>("/api/admin/runtime-settings");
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
        const res = await apiFetch<PlatformRuntimeSettingsResponse>("/api/admin/runtime-settings");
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
      <div className="flex items-center justify-center gap-2 rounded-lg border border-border bg-card py-12 text-xs text-muted-foreground">
        <Loader2 className="size-4 animate-spin" aria-hidden="true" />
        Loading live Python runtime telemetry…
      </div>
    );
  }

  if (!draft || !settings) {
    return (
      <div className="flex flex-col items-center gap-3 rounded-lg border border-border bg-card px-6 py-10 text-center">
        <AlertTriangle className="size-5 text-destructive" aria-hidden="true" />
        <p className="text-sm font-medium text-foreground">
          {feedback?.message || "Platform runtime controls unavailable."}
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void loadRuntimeSettings()}
        >
          <RefreshCw className="size-3.5" aria-hidden="true" />
          Retry
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-foreground">
              Live Python RAG Runtime Status
            </h2>
            <p className="text-xs text-muted-foreground">
              Changes persist to PostgreSQL and hot-apply immediately without service restarts.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void loadRuntimeSettings()}
            disabled={loading}
          >
            <RefreshCw
              className={`size-3.5 ${loading ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
            Refresh Status
          </Button>
        </div>

        <MetricStrip columns={3}>
          <MetricStripItem
            label="Python Engine Status"
            icon={<Activity className="size-3.5" aria-hidden="true" />}
            value={
              <Badge variant={pythonReachable ? "success" : "destructive"} className="text-xs">
                {pythonReachable ? "Connected & Hot-Apply Ready" : "Offline (DB-Only Save)"}
              </Badge>
            }
          />
          <MetricStripItem
            label="Resolved Compute Device"
            icon={<Cpu className="size-3.5" aria-hidden="true" />}
            value={<span className="font-mono">{settings.resolved_embedding_device}</span>}
            subtext={settings.cuda_available ? "CUDA detected" : "CPU mode"}
          />
          <MetricStripItem
            label="Ingestion Worker Queue"
            icon={<Gauge className="size-3.5" aria-hidden="true" />}
            value={settings.ingestion_worker_running ? "Running" : "Stopped"}
            subtext={`${settings.active_ingestion_jobs} active jobs`}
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
          title="Embeddings Hardware & Offline Execution"
          description="Switching devices evicts cached local models cleanly. Offline flags enforce local model loading (local_files_only=True)."
        >
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="rt-embedding-device" className="text-xs font-medium">
                Embedding Execution Device
              </Label>
              <code className="font-mono text-[10px] text-muted-foreground">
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

          <PropertyList>
            <PropertyRow
              label={
                <Label htmlFor="rt-trust-remote-code" className="cursor-pointer text-[13px] font-medium">
                  Allow Remote Model Code
                </Label>
              }
              description={
                <>
                  Executes custom Hugging Face modeling scripts (
                  <code className="font-mono">ALLOW_TRUST_REMOTE_CODE_MODELS</code>).
                </>
              }
              control={
                <Switch
                  id="rt-trust-remote-code"
                  checked={draft.allow_trust_remote_code_models}
                  onCheckedChange={(checked) =>
                    setDraft({ ...draft, allow_trust_remote_code_models: Boolean(checked) })
                  }
                />
              }
            />
            <PropertyRow
              label={
                <Label htmlFor="rt-hf-offline" className="cursor-pointer text-[13px] font-medium">
                  Hugging Face Hub Offline Mode
                </Label>
              }
              description={
                <>
                  Restrict Hub downloads to local cache (
                  <code className="font-mono">HF_HUB_OFFLINE</code>).
                </>
              }
              control={
                <Switch
                  id="rt-hf-offline"
                  checked={draft.hf_hub_offline}
                  onCheckedChange={(checked) =>
                    setDraft({ ...draft, hf_hub_offline: Boolean(checked) })
                  }
                />
              }
            />
            <PropertyRow
              label={
                <Label htmlFor="rt-transformers-offline" className="cursor-pointer text-[13px] font-medium">
                  Transformers Offline Mode
                </Label>
              }
              description={
                <>
                  Prevent remote weights lookup (
                  <code className="font-mono">TRANSFORMERS_OFFLINE</code>).
                </>
              }
              control={
                <Switch
                  id="rt-transformers-offline"
                  checked={draft.transformers_offline}
                  onCheckedChange={(checked) =>
                    setDraft({ ...draft, transformers_offline: Boolean(checked) })
                  }
                />
              }
            />
            <PropertyRow
              label={
                <span className="text-[13px] font-medium text-foreground">
                  Remote Embedding Compute Offload
                </span>
              }
              description="Route local catalog embedding execution to external cloud GPU workers."
              control={
                <Link
                  href="/runtime?tab=embedding-compute"
                  className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted"
                >
                  <Badge variant="outline" className="font-mono text-[10px]">
                    {formatComputeModeLabel(settings.embedding_compute_mode)}
                  </Badge>
                  Configure
                  <ArrowRight className="size-3" aria-hidden="true" />
                </Link>
              }
            />
          </PropertyList>
        </SectionRow>

        <SectionRow
          title="Ingestion Worker & Guardrail Ceilings"
          description="Control background ingestion worker execution, concurrency, and hard per-document caps."
        >
          <PropertyList>
            <PropertyRow
              label={
                <Label htmlFor="rt-enable-worker" className="cursor-pointer text-[13px] font-medium">
                  Background Ingestion Worker
                </Label>
              }
              description={
                <>
                  Poll PostgreSQL ingestion jobs automatically (
                  <code className="font-mono">ENABLE_INGESTION_WORKER</code>).
                </>
              }
              control={
                <Switch
                  id="rt-enable-worker"
                  checked={draft.enable_ingestion_worker}
                  onCheckedChange={(checked) =>
                    setDraft({ ...draft, enable_ingestion_worker: Boolean(checked) })
                  }
                />
              }
            />
          </PropertyList>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="rt-ingestion-concurrency" className="text-xs font-medium">
                Concurrent Ingestion Jobs (1 to 8)
              </Label>
              <code className="font-mono text-[10px] text-muted-foreground">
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
              className="text-xs tabular-nums"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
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
                className="text-xs tabular-nums"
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
                className="text-xs tabular-nums"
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
                className="text-xs tabular-nums"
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
                className="text-xs tabular-nums"
              />
            </div>
          </div>
        </SectionRow>

        <SectionRow
          title="Shared Local GPU Queue Limits"
          description="Applies to the shared platform GPU endpoint. Cloud and BYOM connections execute independently."
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="rt-gpu-concurrent" className="text-xs font-medium">
                  GPU Concurrency
                </Label>
                <code className="font-mono text-[10px] text-muted-foreground">1–32</code>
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
                className="text-xs tabular-nums"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="rt-queue-size" className="text-xs font-medium">
                  Max Queue Size
                </Label>
                <code className="font-mono text-[10px] text-muted-foreground">1–500</code>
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
                className="text-xs tabular-nums"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="rt-queue-timeout" className="text-xs font-medium">
                  Queue Timeout (s)
                </Label>
                <code className="font-mono text-[10px] text-muted-foreground">10–600</code>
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
                className="text-xs tabular-nums"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={saving || resetting}
              onClick={() => setResetDialogOpen(true)}
            >
              <RotateCcw className="size-3.5" aria-hidden="true" />
              Restore .env Defaults
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={saving || resetting}
              onClick={handleSaveClick}
            >
              {saving ? (
                <>
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                  Applying…
                </>
              ) : (
                <>
                  <Save className="size-3.5" aria-hidden="true" />
                  Save &amp; Apply
                </>
              )}
            </Button>
          </div>
        </SectionRow>
      </SectionGroup>

      <RuntimeLogsPanel liveTelemetry={liveTelemetry} auditLogs={auditLogs} />

      <AlertDialog open={trustDialogOpen} onOpenChange={setTrustDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2 text-gold">
              <AlertTriangle className="size-4" aria-hidden="true" />
              Confirm Remote Model Code Execution
            </AlertDialogTitle>
            <AlertDialogDescription>
              Enabling <code className="font-mono">trust_remote_code=True</code> allows third-party
              Python modeling files fetched from Hugging Face repositories to execute inside the
              worker container. Only enable this when every custom embedding repository configured
              in this platform is audited and trusted.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setTrustDialogOpen(false);
                void submitPatch(true);
              }}
            >
              Enable &amp; Save
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={resetDialogOpen} onOpenChange={setResetDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Restore Environment Defaults</AlertDialogTitle>
            <AlertDialogDescription>
              Clear all PostgreSQL runtime overrides and revert the live Python service to process{" "}
              <code className="font-mono">.env</code> defaults.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={resetting}>Cancel</AlertDialogCancel>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={resetting}
              onClick={() => void handleReset()}
            >
              {resetting ? (
                <>
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                  Restoring…
                </>
              ) : (
                "Restore Defaults"
              )}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
