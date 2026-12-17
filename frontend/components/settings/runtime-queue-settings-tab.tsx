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
import { useWorkspace } from "@/context/workspace-context";
import { apiFetch } from "@/lib/api-client";
import { formatComputeModeLabel } from "@/lib/embedding-compute";
import type {
  WorkspaceRuntimeSettings,
  WorkspaceRuntimeSettingsResponse,
} from "@/types/rag-contracts";

interface FormDraft {
  max_concurrent_ingestion_jobs: number;
  default_max_chunks_per_document: number;
  default_max_ocr_pages: number;
  query_queue_timeout_seconds: number;
}

function toDraft(settings: WorkspaceRuntimeSettings): FormDraft {
  return {
    max_concurrent_ingestion_jobs: settings.max_concurrent_ingestion_jobs,
    default_max_chunks_per_document: settings.default_max_chunks_per_document,
    default_max_ocr_pages: settings.default_max_ocr_pages,
    query_queue_timeout_seconds: settings.query_queue_timeout_seconds,
  };
}

function clampInt(raw: string, min: number, max: number, fallback: number): number {
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

export function RuntimeQueueSettingsTab() {
  const { activeWorkspaceId } = useWorkspace();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [settings, setSettings] = useState<WorkspaceRuntimeSettings | null>(null);
  const [telemetry, setTelemetry] = useState<
    WorkspaceRuntimeSettingsResponse["workspace_telemetry"] | null
  >(null);
  const [draft, setDraft] = useState<FormDraft | null>(null);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; message: string } | null>(
    null
  );
  const [resetDialogOpen, setResetDialogOpen] = useState(false);

  const loadWorkspaceRuntime = useCallback(async () => {
    if (!activeWorkspaceId) return;
    setLoading(true);
    setFeedback(null);
    try {
      const res = await apiFetch<WorkspaceRuntimeSettingsResponse>(
        `/api/workspaces/${encodeURIComponent(activeWorkspaceId)}/runtime`,
        { workspaceId: activeWorkspaceId }
      );
      setSettings(res.settings);
      setTelemetry(res.workspace_telemetry);
      setDraft(toDraft(res.settings));
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to load workspace runtime settings.",
      });
    } finally {
      setLoading(false);
    }
  }, [activeWorkspaceId]);

  useEffect(() => {
    if (!activeWorkspaceId) return;
    let cancelled = false;
    async function init() {
      try {
        const res = await apiFetch<WorkspaceRuntimeSettingsResponse>(
          `/api/workspaces/${encodeURIComponent(activeWorkspaceId!)}/runtime`,
          { workspaceId: activeWorkspaceId! }
        );
        if (cancelled) return;
        setSettings(res.settings);
        setTelemetry(res.workspace_telemetry);
        setDraft(toDraft(res.settings));
      } catch (err) {
        if (cancelled) return;
        setFeedback({
          type: "error",
          message: err instanceof Error ? err.message : "Failed to load workspace runtime settings.",
        });
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void init();
    return () => {
      cancelled = true;
    };
  }, [activeWorkspaceId]);

  const handleSave = async () => {
    if (!draft || !settings || !activeWorkspaceId) return;
    setSaving(true);
    setFeedback(null);
    const ceilings = settings.host_ceilings;
    try {
      const normalized: FormDraft = {
        max_concurrent_ingestion_jobs: Math.max(
          1,
          Math.min(ceilings.ingestion_max_concurrent_ceiling, draft.max_concurrent_ingestion_jobs || 1)
        ),
        default_max_chunks_per_document: Math.max(
          1,
          Math.min(ceilings.max_chunks_per_document_ceiling, draft.default_max_chunks_per_document || 1)
        ),
        default_max_ocr_pages: Math.max(
          0,
          Math.min(ceilings.max_ocr_pages_ceiling, draft.default_max_ocr_pages || 0)
        ),
        query_queue_timeout_seconds: Math.max(
          10,
          Math.min(ceilings.queue_timeout_seconds_ceiling, draft.query_queue_timeout_seconds || 10)
        ),
      };
      const res = await apiFetch<{ settings: WorkspaceRuntimeSettings }>(
        `/api/workspaces/${encodeURIComponent(activeWorkspaceId)}/runtime`,
        {
          method: "PATCH",
          workspaceId: activeWorkspaceId,
          json: normalized,
        }
      );
      setSettings(res.settings);
      setDraft(toDraft(res.settings));
      setFeedback({
        type: "success",
        message: "Workspace runtime quotas saved and enforced.",
      });
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to save workspace runtime settings.",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    if (!activeWorkspaceId) return;
    setResetting(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{ settings: WorkspaceRuntimeSettings }>(
        `/api/workspaces/${encodeURIComponent(activeWorkspaceId)}/runtime/reset`,
        {
          method: "POST",
          workspaceId: activeWorkspaceId,
        }
      );
      setSettings(res.settings);
      setDraft(toDraft(res.settings));
      setResetDialogOpen(false);
      setFeedback({
        type: "success",
        message: "Workspace runtime quotas restored to host defaults.",
      });
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to reset workspace runtime settings.",
      });
    } finally {
      setResetting(false);
    }
  };

  if (loading && !draft) {
    return (
      <div className="flex items-center justify-center gap-2 rounded-lg border border-border bg-card py-12 text-xs text-muted-foreground">
        <Loader2 className="size-4 animate-spin" aria-hidden="true" />
        Loading workspace runtime quotas…
      </div>
    );
  }

  if (!draft || !settings) {
    return (
      <div className="flex flex-col items-center gap-3 rounded-lg border border-border bg-card px-6 py-10 text-center">
        <AlertTriangle className="size-5 text-destructive" aria-hidden="true" />
        <p className="text-sm font-medium text-foreground">
          {feedback?.message || "Workspace runtime settings unavailable."}
        </p>
        <Button type="button" variant="outline" size="sm" onClick={() => void loadWorkspaceRuntime()}>
          <RefreshCw className="size-3.5" aria-hidden="true" />
          Retry
        </Button>
      </div>
    );
  }

  const ceilings = settings.host_ceilings;

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-foreground">
              Workspace Runtime &amp; Ingestion Quotas
            </h2>
            <p className="text-xs text-muted-foreground">
              Applies strictly to the active workspace, bounded by host-wide platform ceilings.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void loadWorkspaceRuntime()}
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
            label="RAG Engine"
            icon={<Activity className="size-3.5" aria-hidden="true" />}
            value={
              <Badge
                variant={telemetry?.python_reachable ? "success" : "destructive"}
                className="text-xs"
              >
                {telemetry?.python_reachable ? "Online" : "Offline"}
              </Badge>
            }
            subtext={`Host device: ${ceilings.embedding_device}`}
          />
          <MetricStripItem
            label="Workspace Ingestion Jobs"
            icon={<Gauge className="size-3.5" aria-hidden="true" />}
            value={`${telemetry?.running_jobs ?? 0} running`}
            subtext={`${telemetry?.queued_jobs ?? 0} queued · ${telemetry?.completed_24h ?? 0} completed (24h)`}
          />
          <MetricStripItem
            label="Workspace Documents"
            icon={<Cpu className="size-3.5" aria-hidden="true" />}
            value={`${telemetry?.ready_documents ?? 0} ready`}
            subtext={`${telemetry?.total_documents ?? 0} total indexed`}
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
          title="Host Environment (Read-Only)"
          description="Global hardware and default compute policies configured by the platform operator."
        >
          <PropertyList>
            <PropertyRow
              label={<span className="text-[13px] font-medium text-foreground">Default Embedding Device</span>}
              description="Host-wide inference hardware target."
              control={
                <Badge variant="outline" className="font-mono text-[11px]">
                  {ceilings.embedding_device}
                </Badge>
              }
            />
            <PropertyRow
              label={<span className="text-[13px] font-medium text-foreground">Ingestion Worker</span>}
              description="Background PostgreSQL ingestion queue status."
              control={
                <Badge variant={ceilings.enable_ingestion_worker ? "success" : "secondary"} className="text-[11px]">
                  {ceilings.enable_ingestion_worker ? "Enabled" : "Paused"}
                </Badge>
              }
            />
            <PropertyRow
              label={<span className="text-[13px] font-medium text-foreground">Workspace Embedding Compute</span>}
              description="Configure dedicated cloud GPU offload or inherit platform defaults."
              control={
                <Link
                  href="/runtime?tab=embedding-compute"
                  className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted"
                >
                  <Badge variant="outline" className="font-mono text-[10px]">
                    {formatComputeModeLabel(ceilings.embedding_compute_mode)}
                  </Badge>
                  Configure
                  <ArrowRight className="size-3" aria-hidden="true" />
                </Link>
              }
            />
          </PropertyList>
        </SectionRow>

        <SectionRow
          title="Workspace Quotas & Guardrails"
          description="Defaults applied to new Knowledge Bases and ingestion jobs inside this workspace."
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="ws-rt-concurrency" className="text-xs font-medium">
                  Max Concurrent Ingestion Jobs
                </Label>
                <span className="font-mono text-[10px] text-muted-foreground">
                  1–{ceilings.ingestion_max_concurrent_ceiling}
                </span>
              </div>
              <Input
                id="ws-rt-concurrency"
                type="number"
                min={1}
                max={ceilings.ingestion_max_concurrent_ceiling}
                value={draft.max_concurrent_ingestion_jobs}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    max_concurrent_ingestion_jobs: Number(e.target.value) || 0,
                  })
                }
                onBlur={(e) =>
                  setDraft({
                    ...draft,
                    max_concurrent_ingestion_jobs: clampInt(
                      e.target.value,
                      1,
                      ceilings.ingestion_max_concurrent_ceiling,
                      ceilings.ingestion_max_concurrent_ceiling
                    ),
                  })
                }
                className="text-xs tabular-nums"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="ws-rt-timeout" className="text-xs font-medium">
                  Query Queue Timeout (s)
                </Label>
                <span className="font-mono text-[10px] text-muted-foreground">
                  10–{ceilings.queue_timeout_seconds_ceiling}
                </span>
              </div>
              <Input
                id="ws-rt-timeout"
                type="number"
                min={10}
                max={ceilings.queue_timeout_seconds_ceiling}
                value={draft.query_queue_timeout_seconds}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    query_queue_timeout_seconds: Number(e.target.value) || 0,
                  })
                }
                onBlur={(e) =>
                  setDraft({
                    ...draft,
                    query_queue_timeout_seconds: clampInt(
                      e.target.value,
                      10,
                      ceilings.queue_timeout_seconds_ceiling,
                      ceilings.queue_timeout_seconds_ceiling
                    ),
                  })
                }
                className="text-xs tabular-nums"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="ws-rt-chunks" className="text-xs font-medium">
                  Default Max Chunks / Doc
                </Label>
                <span className="font-mono text-[10px] text-muted-foreground">
                  Max {ceilings.max_chunks_per_document_ceiling.toLocaleString()}
                </span>
              </div>
              <Input
                id="ws-rt-chunks"
                type="number"
                min={1}
                max={ceilings.max_chunks_per_document_ceiling}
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
                      ceilings.max_chunks_per_document_ceiling,
                      ceilings.default_max_chunks_per_document_host
                    ),
                  })
                }
                className="text-xs tabular-nums"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="ws-rt-ocr" className="text-xs font-medium">
                  Default Max OCR Pages
                </Label>
                <span className="font-mono text-[10px] text-muted-foreground">
                  Max {ceilings.max_ocr_pages_ceiling}
                </span>
              </div>
              <Input
                id="ws-rt-ocr"
                type="number"
                min={0}
                max={ceilings.max_ocr_pages_ceiling}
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
                      ceilings.max_ocr_pages_ceiling,
                      ceilings.default_max_ocr_pages_host
                    ),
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
              Restore Host Defaults
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={saving || resetting}
              onClick={() => void handleSave()}
            >
              {saving ? (
                <>
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                  Saving…
                </>
              ) : (
                <>
                  <Save className="size-3.5" aria-hidden="true" />
                  Save Quotas
                </>
              )}
            </Button>
          </div>
        </SectionRow>
      </SectionGroup>

      <AlertDialog open={resetDialogOpen} onOpenChange={setResetDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Restore Host Defaults</AlertDialogTitle>
            <AlertDialogDescription>
              Clear workspace-level runtime quota overrides and revert to the platform host ceilings.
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
