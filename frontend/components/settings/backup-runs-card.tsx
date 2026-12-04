"use client";

import React from "react";
import { CheckCircle2, Clock, Loader2, XCircle } from "lucide-react";
import { formatBackupBytes } from "@/components/settings/remote-snapshots-card";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { BackupRun } from "@/types/rag-contracts";

function RunStatusBadge({ status }: { status: BackupRun["status"] }) {
  if (status === "completed") {
    return (
      <Badge variant="outline" className="text-[10px] border-green/40 bg-green-soft text-green">
        <CheckCircle2 className="w-3 h-3 mr-1" aria-hidden="true" />
        Completed
      </Badge>
    );
  }
  if (status === "running") {
    return (
      <Badge
        variant="outline"
        className="text-[10px] border-blue-text/40 bg-blue-soft text-blue-text"
      >
        <Loader2 className="w-3 h-3 mr-1 animate-spin" aria-hidden="true" />
        Running
      </Badge>
    );
  }
  return (
    <Badge
      variant="outline"
      className="text-[10px] border-destructive/40 bg-destructive-soft text-destructive"
    >
      <XCircle className="w-3 h-3 mr-1" aria-hidden="true" />
      Failed
    </Badge>
  );
}

/**
 * Backup execution history card with a desktop table and stacked mobile cards.
 */
export function BackupRunsCard({ runs }: { runs: BackupRun[] }) {
  return (
    <Card className="bg-card border border-border rounded-2xl shadow-sm">
      <CardHeader className="pb-4 border-b border-border/60">
        <CardTitle className="flex items-center gap-2 text-base font-semibold">
          <Clock className="w-4 h-4 text-primary" aria-hidden="true" />
          Recent Backup Runs
        </CardTitle>
        <CardDescription className="text-xs">
          Immutable log of manual and scheduled cloud backup snapshots.
        </CardDescription>
      </CardHeader>
      <CardContent className="pt-4">
        {runs.length === 0 ? (
          <p className="py-6 text-center text-xs text-muted-foreground">
            No backup runs recorded yet.
          </p>
        ) : (
          <>
            <div className="space-y-3 sm:hidden">
              {runs.map((run) => (
                <div
                  key={run.id}
                  className="rounded-xl border border-border/70 p-3 space-y-2 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-foreground truncate">
                      {run.target_name || run.target_bucket || run.target_id}
                    </span>
                    <RunStatusBadge status={run.status} />
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                    <span className="capitalize">{run.trigger_type} trigger</span>
                    <span className="font-mono">Total: {formatBackupBytes(run.total_bytes)}</span>
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {new Date(run.started_at).toLocaleString()} &middot; Pruned:{" "}
                    {Array.isArray(run.pruned_snapshots) ? run.pruned_snapshots.length : 0}
                  </div>
                  {run.error_message && (
                    <p className="text-[11px] text-destructive break-words">{run.error_message}</p>
                  )}
                </div>
              ))}
            </div>

            <div className="hidden sm:block overflow-x-auto">
              <table className="w-full text-xs text-left border-collapse">
                <thead>
                  <tr className="border-b border-border/70 text-[11px] text-muted-foreground">
                    <th className="py-2 pr-3 font-medium">Started</th>
                    <th className="py-2 pr-3 font-medium">Target</th>
                    <th className="py-2 pr-3 font-medium">Status</th>
                    <th className="py-2 pr-3 font-medium">Trigger</th>
                    <th className="py-2 pr-3 font-medium">Payload (Schema / Data / Files)</th>
                    <th className="py-2 font-medium">Pruned</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/50">
                  {runs.map((run) => (
                    <tr key={run.id}>
                      <td className="py-2.5 pr-3 align-top text-muted-foreground whitespace-nowrap">
                        {new Date(run.started_at).toLocaleString()}
                      </td>
                      <td className="py-2.5 pr-3 align-top font-medium text-foreground">
                        {run.target_name || run.target_bucket || run.target_id}
                        {run.snapshot_prefix && (
                          <div className="text-[10px] font-mono text-muted-foreground truncate max-w-[200px]">
                            {run.snapshot_prefix}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 pr-3 align-top">
                        <RunStatusBadge status={run.status} />
                        {run.error_message && (
                          <p className="text-[11px] text-destructive mt-1 max-w-[220px] break-words">
                            {run.error_message}
                          </p>
                        )}
                      </td>
                      <td className="py-2.5 pr-3 align-top capitalize text-muted-foreground">
                        {run.trigger_type}
                      </td>
                      <td className="py-2.5 pr-3 align-top font-mono text-[11px]">
                        {formatBackupBytes(run.schema_bytes)} /{" "}
                        {formatBackupBytes(run.data_bytes)} /{" "}
                        {formatBackupBytes(run.storage_bytes)}
                        <div className="text-muted-foreground">
                          Total: {formatBackupBytes(run.total_bytes)}
                        </div>
                      </td>
                      <td className="py-2.5 align-top text-muted-foreground">
                        {Array.isArray(run.pruned_snapshots) ? run.pruned_snapshots.length : 0}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
