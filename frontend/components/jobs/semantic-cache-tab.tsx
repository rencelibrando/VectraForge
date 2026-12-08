"use client";

import React, { useState } from "react";
import { Loader2, Trash2 } from "lucide-react";
import { DataTableShell } from "@/components/layout/page-shell";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import type { SemanticCacheSummaryResponse } from "@/types/rag-contracts";

interface SemanticCacheTabProps {
  cacheSummary: SemanticCacheSummaryResponse | null;
  loading: boolean;
  canEdit: boolean;
  flushingKbId: string | null;
  onFlushCache: (kbId?: string | null) => Promise<void>;
}

function formatHitTime(iso: string | null): string {
  if (!iso) return "Never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Never";
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function SemanticCacheTab({
  cacheSummary,
  loading,
  canEdit,
  flushingKbId,
  onFlushCache,
}: SemanticCacheTabProps) {
  const [confirmFlushAll, setConfirmFlushAll] = useState(false);

  const handleConfirmFlushAll = async () => {
    await onFlushCache(null);
    setConfirmFlushAll(false);
  };

  return (
    <div className="space-y-4">
      <DataTableShell
        header={
          <>
            <div>
              <h2 className="text-xs font-semibold text-foreground">Workspace Semantic Cache</h2>
              <p className="text-[11px] text-muted-foreground">
                Inspect active cached RAG answers per Knowledge Base and flush stale entries
                immediately.
              </p>
            </div>
            {canEdit && (
              <Button
                variant="destructive"
                size="xs"
                disabled={
                  flushingKbId !== null ||
                  !cacheSummary ||
                  cacheSummary.total_active_entries + cacheSummary.total_expired_entries === 0
                }
                onClick={() => setConfirmFlushAll(true)}
                className="shrink-0 cursor-pointer"
              >
                {flushingKbId === "ALL" ? (
                  <Loader2 className="animate-spin" aria-hidden="true" />
                ) : (
                  <Trash2 aria-hidden="true" />
                )}
                Flush All Workspace Cache
              </Button>
            )}
          </>
        }
        loading={loading && !cacheSummary}
        loadingState={
          <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
            <Loader2 className="size-4 animate-spin text-primary" aria-hidden="true" />
            Loading semantic cache breakdown…
          </div>
        }
        empty={!loading && (!cacheSummary || cacheSummary.kbs.length === 0)}
        emptyState={
          <p className="text-xs text-muted-foreground">
            No Knowledge Bases in this workspace yet.
          </p>
        }
      >
        <table className="w-full min-w-[640px] border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-border bg-muted/30 text-[11px] font-medium text-muted-foreground">
              <th scope="col" className="px-4 py-2.5 font-medium">
                Knowledge Base
              </th>
              <th scope="col" className="px-4 py-2.5 text-right font-medium">
                Active Entries
              </th>
              <th scope="col" className="px-4 py-2.5 text-right font-medium">
                Expired
              </th>
              <th scope="col" className="px-4 py-2.5 text-right font-medium">
                Total Hits
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                Last Hit
              </th>
              <th scope="col" className="px-4 py-2.5 text-right font-medium">
                Action
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {(cacheSummary?.kbs || []).map((row) => {
              const totalEntries = row.active_entries + row.expired_entries;
              const busy = flushingKbId === row.kb_id;
              return (
                <tr key={row.kb_id} className="transition-colors hover:bg-muted/40">
                  <td className="px-4 py-3 font-medium text-foreground">{row.kb_name}</td>
                  <td className="px-4 py-3 text-right font-mono text-foreground tabular-nums">
                    {row.active_entries.toLocaleString()}
                  </td>
                  <td className="px-4 py-3 text-right font-mono text-muted-foreground tabular-nums">
                    {row.expired_entries.toLocaleString()}
                  </td>
                  <td className="px-4 py-3 text-right font-mono text-foreground tabular-nums">
                    {row.total_hits.toLocaleString()}
                  </td>
                  <td className="px-4 py-3 text-muted-foreground tabular-nums">
                    {formatHitTime(row.last_hit_at)}
                  </td>
                  <td className="px-4 py-3 text-right">
                    {canEdit ? (
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={busy || totalEntries === 0}
                        onClick={() => onFlushCache(row.kb_id)}
                        className="cursor-pointer"
                      >
                        {busy ? (
                          <Loader2 className="animate-spin" aria-hidden="true" />
                        ) : (
                          <Trash2 aria-hidden="true" />
                        )}
                        Flush Cache
                      </Button>
                    ) : (
                      <span className="text-muted-foreground">--</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </DataTableShell>

      <AlertDialog open={confirmFlushAll} onOpenChange={setConfirmFlushAll}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Flush All Semantic Cache?</AlertDialogTitle>
            <AlertDialogDescription>
              This deletes all cached retrieval and chat responses across every Knowledge Base in
              this workspace ({cacheSummary?.total_active_entries ?? 0} active,{" "}
              {cacheSummary?.total_expired_entries ?? 0} expired). Subsequent queries will run fresh
              retrieval and generation.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={flushingKbId === "ALL"}>Cancel</AlertDialogCancel>
            <Button
              variant="destructive"
              size="sm"
              disabled={flushingKbId === "ALL"}
              onClick={handleConfirmFlushAll}
              className="cursor-pointer"
            >
              {flushingKbId === "ALL" && <Loader2 className="animate-spin" aria-hidden="true" />}
              Flush All
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
