"use client";

import React, { useEffect, useState } from "react";
import { GitCompare, History, Loader2, RotateCcw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
      <Card className="border-border bg-card">
        <CardContent className="py-12 text-center text-sm text-muted-foreground">
          Create a Knowledge Base to track configuration version history and rollbacks.
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <Card className="border-border bg-card">
        <CardContent className="p-4 flex flex-col sm:flex-row sm:items-end gap-3">
          <div className="w-full sm:max-w-xs space-y-1.5">
            <Label htmlFor="kb-ver-select" className="text-xs font-medium">
              Knowledge Base
            </Label>
            <SelectField
              id="kb-ver-select"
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
              <div className="w-full sm:max-w-xs space-y-1.5">
                <Label htmlFor="kb-ver-from" className="text-xs font-medium">
                  Compare From
                </Label>
                <SelectField
                  id="kb-ver-from"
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
              <div className="w-full sm:max-w-xs space-y-1.5">
                <Label htmlFor="kb-ver-to" className="text-xs font-medium">
                  Compare To
                </Label>
                <SelectField
                  id="kb-ver-to"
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
        </CardContent>
      </Card>

      {loadedKbId === effectiveKbId && versions.length >= 2 && fromId && toId && fromId !== toId && (
        <Card className="border-border bg-card overflow-hidden">
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2">
              <GitCompare className="w-4 h-4 text-primary" aria-hidden="true" />
              Configuration Diff
            </CardTitle>
            <CardDescription>
              {diff
                ? `Comparing v${diff.from_version.version_number} -> v${diff.to_version.version_number} (${diff.changes.length} change${diff.changes.length === 1 ? "" : "s"})`
                : "Inspecting differences between selected snapshots."}
            </CardDescription>
          </CardHeader>
          <CardContent className="p-0">
            {loadingDiff ? (
              <div className="py-8 flex items-center justify-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="w-4 h-4 animate-spin text-primary" aria-hidden="true" />
                Computing diff...
              </div>
            ) : diffError ? (
              <p className="py-8 text-center text-xs text-destructive">{diffError}</p>
            ) : !diff || diff.changes.length === 0 ? (
              <p className="py-8 text-center text-xs text-muted-foreground">
                No configuration differences between these two versions.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-y border-border bg-muted/40 text-left font-medium text-muted-foreground">
                      <th className="py-2.5 px-4">Field Path</th>
                      <th className="py-2.5 px-4">Before</th>
                      <th className="py-2.5 px-4">After</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/70 font-mono">
                    {diff.changes.map((chg) => (
                      <tr key={chg.path}>
                        <td className="py-2.5 px-4 text-foreground font-semibold whitespace-nowrap">
                          {chg.path}
                        </td>
                        <td className="py-2.5 px-4 text-destructive/90 break-all">
                          {formatConfigDiffValue(chg.before)}
                        </td>
                        <td className="py-2.5 px-4 text-green break-all">
                          {formatConfigDiffValue(chg.after)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <Card className="border-border bg-card overflow-hidden">
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <History className="w-4 h-4 text-primary" aria-hidden="true" />
            Version Snapshots ({versions.length})
          </CardTitle>
          <CardDescription>
            Every KB settings edit, blueprint application, and rollback records an immutable
            version.
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {loadingVersions || loadedKbId !== effectiveKbId ? (
            <div className="py-12 flex items-center justify-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="w-4 h-4 animate-spin text-primary" aria-hidden="true" />
              Loading version history...
            </div>
          ) : versionsError ? (
            <p className="py-12 text-center text-xs text-destructive">{versionsError}</p>
          ) : versions.length === 0 ? (
            <p className="py-12 text-center text-xs text-muted-foreground">
              No configuration versions recorded for this Knowledge Base yet. Edit KB settings or
              apply a blueprint to create version 1.
            </p>
          ) : (
            <div className="divide-y divide-border/70">
              {versions.map((ver, idx) => (
                <div
                  key={ver.id}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 hover:bg-accent/20"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <Badge variant="outline" className="text-[11px] font-mono">
                        v{ver.version_number}
                      </Badge>
                      {idx === 0 && (
                        <Badge
                          variant="outline"
                          className="text-[10px] bg-green-soft text-green border-green/30"
                        >
                          Current
                        </Badge>
                      )}
                      {ver.blueprint_name && (
                        <Badge
                          variant="outline"
                          className="text-[10px] bg-gold-soft text-primary border-primary/25"
                        >
                          Blueprint: {ver.blueprint_name}
                        </Badge>
                      )}
                      <span className="text-sm font-medium text-foreground">
                        {ver.change_summary}
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {ver.creator_name || "Workspace member"} · {formatDateTime(ver.created_at)}
                    </p>
                  </div>
                  {canEdit && idx > 0 && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => setRollbackTarget(ver)}
                      className="h-7 px-2.5 text-xs rounded-lg shrink-0 cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3 mr-1" aria-hidden="true" />
                      Rollback
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={rollbackTarget !== null} onOpenChange={(open) => !open && setRollbackTarget(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Rollback to v{rollbackTarget?.version_number}?</DialogTitle>
            <DialogDescription>
              This restores the Knowledge Base configuration from version{" "}
              {rollbackTarget?.version_number} and creates a new version snapshot so no history is
              lost.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setRollbackTarget(null)}>
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={busy || !rollbackTarget}
              onClick={async () => {
                if (!rollbackTarget) return;
                await onRollback(effectiveKbId, rollbackTarget);
                setRollbackTarget(null);
              }}
            >
              Confirm Rollback
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
