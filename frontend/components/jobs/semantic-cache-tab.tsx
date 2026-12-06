"use client";

import React, { useState } from "react";
import { Loader2, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
      <Card className="border-border bg-card">
        <CardHeader className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-4">
          <div>
            <CardTitle className="text-base">Workspace Semantic Cache</CardTitle>
            <CardDescription>
              Inspect active cached RAG answers per Knowledge Base and flush stale entries immediately.
            </CardDescription>
          </div>
          {canEdit && (
            <Button
              variant="destructive"
              size="sm"
              disabled={flushingKbId !== null || !cacheSummary || cacheSummary.total_active_entries + cacheSummary.total_expired_entries === 0}
              onClick={() => setConfirmFlushAll(true)}
              className="rounded-xl cursor-pointer shrink-0"
            >
              {flushingKbId === "ALL" ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" aria-hidden="true" />
              ) : (
                <Trash2 className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
              )}
              Flush All Workspace Cache
            </Button>
          )}
        </CardHeader>
        <CardContent className="p-0">
          {loading && !cacheSummary ? (
            <div className="py-12 flex items-center justify-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="w-4 h-4 animate-spin text-primary" aria-hidden="true" />
              Loading semantic cache breakdown...
            </div>
          ) : !cacheSummary || cacheSummary.kbs.length === 0 ? (
            <div className="py-12 text-center px-4 text-sm text-muted-foreground">
              No Knowledge Bases in this workspace yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-y border-border bg-muted/40 text-left text-xs font-medium text-muted-foreground">
                    <th className="py-3 px-4">Knowledge Base</th>
                    <th className="py-3 px-4 text-right">Active Entries</th>
                    <th className="py-3 px-4 text-right">Expired</th>
                    <th className="py-3 px-4 text-right">Total Hits</th>
                    <th className="py-3 px-4">Last Hit</th>
                    <th className="py-3 px-4 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {cacheSummary.kbs.map((row) => {
                    const totalEntries = row.active_entries + row.expired_entries;
                    const busy = flushingKbId === row.kb_id;
                    return (
                      <tr key={row.kb_id} className="hover:bg-accent/20 transition-colors">
                        <td className="py-3 px-4 font-medium text-foreground">{row.kb_name}</td>
                        <td className="py-3 px-4 text-right tabular-nums text-foreground">
                          {row.active_entries}
                        </td>
                        <td className="py-3 px-4 text-right tabular-nums text-muted-foreground">
                          {row.expired_entries}
                        </td>
                        <td className="py-3 px-4 text-right tabular-nums text-foreground">
                          {row.total_hits}
                        </td>
                        <td className="py-3 px-4 text-xs text-muted-foreground">
                          {formatHitTime(row.last_hit_at)}
                        </td>
                        <td className="py-3 px-4 text-right">
                          {canEdit ? (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={busy || totalEntries === 0}
                              onClick={() => onFlushCache(row.kb_id)}
                              className="h-7 px-2.5 text-xs rounded-lg cursor-pointer"
                            >
                              {busy ? (
                                <Loader2 className="w-3 h-3 animate-spin mr-1" aria-hidden="true" />
                              ) : (
                                <Trash2 className="w-3 h-3 mr-1" aria-hidden="true" />
                              )}
                              Flush Cache
                            </Button>
                          ) : (
                            <span className="text-xs text-muted-foreground">--</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={confirmFlushAll} onOpenChange={setConfirmFlushAll}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Flush All Semantic Cache?</DialogTitle>
            <DialogDescription>
              This deletes all cached retrieval and chat responses across every Knowledge Base in this
              workspace. Subsequent queries will run fresh retrieval and generation.
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <p className="text-xs text-muted-foreground">
              Currently stored: {cacheSummary?.total_active_entries ?? 0} active and{" "}
              {cacheSummary?.total_expired_entries ?? 0} expired cache entries.
            </p>
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setConfirmFlushAll(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              size="sm"
              disabled={flushingKbId === "ALL"}
              onClick={handleConfirmFlushAll}
            >
              {flushingKbId === "ALL" && (
                <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" aria-hidden="true" />
              )}
              Flush All
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
