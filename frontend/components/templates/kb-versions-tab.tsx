"use client";

import React, { useEffect, useState } from "react";
import { GitCompare, History, Loader2, RotateCcw } from "lucide-react";
import { DataTableShell, FilterToolbar } from "@/components/layout/page-shell";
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
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select";
import { ApiError, apiFetch } from "@/lib/api-client";
import { formatConfigDiffValue } from "@/lib/phase14-ops";
import type {
  KbConfigDiffResponse,
  KbConfigVersion,
  KnowledgeBase,
} from "@/types/rag-contracts";

interface KbVersionsTabProps {
  workspaceId: string | null;
  knowledgeBases: KnowledgeBase[];
  canEdit: boolean;
  busy: boolean;
  refreshTick: number;
  onRollback: (kbId: string, version: KbConfigVersion) => Promise<void>;
}

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "--";
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function KbVersionsTab({
  workspaceId,
  knowledgeBases,
  canEdit,
  busy,
  refreshTick,
  onRollback,
}: KbVersionsTabProps) {
  const [selectedKbId, setSelectedKbId] = useState(knowledgeBases[0]?.id || "");
  const effectiveKbId = knowledgeBases.some((k) => k.id === selectedKbId)
    ? selectedKbId
    : knowledgeBases[0]?.id || "";

  const [versions, setVersions] = useState<KbConfigVersion[]>([]);
  const [loadedKbId, setLoadedKbId] = useState<string | null>(null);
  const [loadingVersions, setLoadingVersions] = useState(false);
  const [versionsError, setVersionsError] = useState<string | null>(null);
  const [fromId, setFromId] = useState("");
  const [toId, setToId] = useState("");
  const [diff, setDiff] = useState<KbConfigDiffResponse | null>(null);
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [rollbackTarget, setRollbackTarget] = useState<KbConfigVersion | null>(null);

  useEffect(() => {
    if (!workspaceId || !effectiveKbId) return;
    let cancelled = false;
    const load = async () => {
      setLoadingVersions(true);
      setVersionsError(null);
      try {
        const res = await apiFetch<{ versions: KbConfigVersion[] }>(
          `/api/kbs/${effectiveKbId}/versions?limit=50`,
          { workspaceId }
        );
        if (cancelled) return;
        const rows = res.versions || [];
        setVersions(rows);
        setToId(rows[0]?.id || "");
        setFromId(rows[1]?.id || rows[0]?.id || "");
        setLoadedKbId(effectiveKbId);
      } catch (err) {
        if (!cancelled) {
          setVersions([]);
          setFromId("");
          setToId("");
          setLoadedKbId(effectiveKbId);
          setVersionsError(
            err instanceof ApiError ? err.message : "Failed to load Knowledge Base version history."
          );
        }
      } finally {
        if (!cancelled) setLoadingVersions(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [effectiveKbId, refreshTick, workspaceId]);

  useEffect(() => {
    if (
      !workspaceId ||
      !effectiveKbId ||
      loadedKbId !== effectiveKbId ||
      !fromId ||
      !toId ||
      fromId === toId
    ) {
      return;
    }
    let cancelled = false;
    const loadDiff = async () => {
      setLoadingDiff(true);
      setDiffError(null);
      try {
        const res = await apiFetch<KbConfigDiffResponse>(
          `/api/kbs/${effectiveKbId}/versions/diff?from=${encodeURIComponent(fromId)}&to=${encodeURIComponent(toId)}`,
          { workspaceId }
        );
        if (!cancelled) setDiff(res);
      } catch (err) {
        if (!cancelled) {
          setDiff(null);
          setDiffError(
            err instanceof ApiError ? err.message : "Failed to compute configuration diff."
          );
        }
      } finally {
        if (!cancelled) setLoadingDiff(false);
      }
    };
    void loadDiff();
    return () => {
      cancelled = true;
    };
  }, [effectiveKbId, fromId, loadedKbId, toId, workspaceId]);

  if (knowledgeBases.length === 0) {
    return (
      <DataTableShell
        empty
        emptyState={
          <p className="text-xs text-muted-foreground">
            Create a Knowledge Base to track configuration version history and rollbacks.
          </p>
        }
      />
    );
  }

  return (
    <div className="space-y-4">
      <FilterToolbar className="items-end">
        <div className="grid w-full grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="space-y-1">
            <Label htmlFor="kb-ver-select" className="text-[11px] text-muted-foreground">
              Knowledge Base
            </Label>
            <SelectField
              id="kb-ver-select"
              size="sm"
              value={effectiveKbId}
              onValueChange={(v) => {
                setSelectedKbId(v);
                setLoadedKbId(null);
                setVersions([]);
                setFromId("");
                setToId("");
                setDiff(null);
                setDiffError(null);
                setVersionsError(null);
              }}
              options={knowledgeBases.map((kb) => ({ value: kb.id, label: kb.name }))}
            />
          </div>
          {loadedKbId === effectiveKbId && versions.length >= 2 && (
            <>
              <div className="space-y-1">
                <Label htmlFor="kb-ver-from" className="text-[11px] text-muted-foreground">
                  Compare From
                </Label>
                <SelectField
                  id="kb-ver-from"
                  size="sm"
                  value={fromId}
                  onValueChange={(v) => {
                    setFromId(v);
                    if (v === toId) {
                      setDiff(null);
                      setDiffError(null);
                    }
                  }}
                  options={versions.map((v) => ({
                    value: v.id,
                    label: `v${v.version_number} - ${v.change_summary.slice(0, 36)}`,
                  }))}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="kb-ver-to" className="text-[11px] text-muted-foreground">
                  Compare To
                </Label>
                <SelectField
                  id="kb-ver-to"
                  size="sm"
                  value={toId}
                  onValueChange={(v) => {
                    setToId(v);
                    if (v === fromId) {
                      setDiff(null);
                      setDiffError(null);
                    }
                  }}
                  options={versions.map((v) => ({
                    value: v.id,
                    label: `v${v.version_number} - ${v.change_summary.slice(0, 36)}`,
                  }))}
                />
              </div>
            </>
          )}
        </div>
      </FilterToolbar>

      {loadedKbId === effectiveKbId && versions.length >= 2 && fromId && toId && fromId !== toId && (
        <DataTableShell
          header={
            <>
              <div className="flex items-center gap-2">
                <GitCompare className="size-3.5 text-primary" aria-hidden="true" />
                <span className="text-xs font-semibold text-foreground">Configuration Diff</span>
              </div>
              <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                {diff
                  ? `v${diff.from_version.version_number} -> v${diff.to_version.version_number} (${diff.changes.length} change${diff.changes.length === 1 ? "" : "s"})`
                  : "Inspecting differences"}
              </span>
            </>
          }
          loading={loadingDiff}
          loadingState={
            <div className="flex items-center justify-center gap-2 py-4 text-xs text-muted-foreground">
              <Loader2 className="size-4 animate-spin text-primary" aria-hidden="true" />
              Computing diff…
            </div>
          }
          empty={!loadingDiff && (Boolean(diffError) || !diff || diff.changes.length === 0)}
          emptyState={
            diffError ? (
              <p className="text-xs text-destructive">{diffError}</p>
            ) : (
              <p className="text-xs text-muted-foreground">
                No configuration differences between these two versions.
              </p>
            )
          }
        >
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-border bg-muted/30 text-[11px] font-medium text-muted-foreground">
                <th scope="col" className="px-4 py-2 font-medium">
                  Field Path
                </th>
                <th scope="col" className="px-4 py-2 font-medium">
                  Before
                </th>
                <th scope="col" className="px-4 py-2 font-medium">
                  After
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border font-mono">
              {(diff?.changes || []).map((chg) => (
                <tr key={chg.path}>
                  <td className="px-4 py-2 font-semibold whitespace-nowrap text-foreground">
                    {chg.path}
                  </td>
                  <td className="px-4 py-2 break-all text-destructive">
                    {formatConfigDiffValue(chg.before)}
                  </td>
                  <td className="px-4 py-2 break-all text-green">
                    {formatConfigDiffValue(chg.after)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </DataTableShell>
      )}

      <DataTableShell
        header={
          <>
            <div className="flex items-center gap-2">
              <History className="size-3.5 text-primary" aria-hidden="true" />
              <span className="text-xs font-semibold text-foreground tabular-nums">
                Version Snapshots ({versions.length})
              </span>
            </div>
            <span className="text-[11px] text-muted-foreground">
              Every KB edit, blueprint application, and rollback records an immutable version.
            </span>
          </>
        }
        loading={loadingVersions || loadedKbId !== effectiveKbId}
        loadingState={
          <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
            <Loader2 className="size-4 animate-spin text-primary" aria-hidden="true" />
            Loading version history…
          </div>
        }
        empty={
          !(loadingVersions || loadedKbId !== effectiveKbId) &&
          (Boolean(versionsError) || versions.length === 0)
        }
        emptyState={
          versionsError ? (
            <p className="text-xs text-destructive">{versionsError}</p>
          ) : (
            <p className="text-xs text-muted-foreground">
              No configuration versions recorded for this Knowledge Base yet. Edit KB settings or
              apply a blueprint to create version 1.
            </p>
          )
        }
      >
        <div className="divide-y divide-border">
          {versions.map((ver, idx) => (
            <div
              key={ver.id}
              className="flex flex-col justify-between gap-3 px-4 py-3 transition-colors hover:bg-muted/35 sm:flex-row sm:items-center"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="outline" className="font-mono text-[10px] tabular-nums">
                    v{ver.version_number}
                  </Badge>
                  {idx === 0 && <Badge variant="success">Current</Badge>}
                  {ver.blueprint_name && (
                    <Badge variant="info">Blueprint: {ver.blueprint_name}</Badge>
                  )}
                  <span className="text-xs font-medium text-foreground">{ver.change_summary}</span>
                </div>
                <p className="text-[11px] text-muted-foreground tabular-nums">
                  {ver.creator_name || "Workspace member"} &middot; {formatDateTime(ver.created_at)}
                </p>
              </div>
              {canEdit && idx > 0 && (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={() => setRollbackTarget(ver)}
                  className="shrink-0 cursor-pointer"
                >
                  <RotateCcw aria-hidden="true" />
                  Rollback
                </Button>
              )}
            </div>
          ))}
        </div>
      </DataTableShell>

      <AlertDialog
        open={rollbackTarget !== null}
        onOpenChange={(open) => !open && setRollbackTarget(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Rollback to v{rollbackTarget?.version_number}?</AlertDialogTitle>
            <AlertDialogDescription>
              This restores the Knowledge Base configuration from version{" "}
              {rollbackTarget?.version_number} and creates a new version snapshot so no history is
              lost.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <Button
              size="sm"
              disabled={busy || !rollbackTarget}
              onClick={async () => {
                if (!rollbackTarget) return;
                await onRollback(effectiveKbId, rollbackTarget);
                setRollbackTarget(null);
              }}
              className="cursor-pointer"
            >
              Confirm Rollback
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
