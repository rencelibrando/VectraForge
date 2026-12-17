"use client";

import React from "react";
import { CheckCircle2, Loader2, XCircle } from "lucide-react";
import { DataTableShell } from "@/components/layout/page-shell";
import { formatBackupBytes } from "@/components/settings/remote-snapshots-card";
import { Badge } from "@/components/ui/badge";
import type { BackupRun } from "@/types/rag-contracts";

function RunStatusBadge({ status }: { status: BackupRun["status"] }) {
  if (status === "completed") {
    return (
      <Badge variant="success" className="text-[10px]">
        <CheckCircle2 className="size-3" aria-hidden="true" />
        Completed
      </Badge>
    );
  }
  if (status === "running") {
    return (
      <Badge variant="info" className="text-[10px]">
        <Loader2 className="size-3 animate-spin" aria-hidden="true" />
        Running
      </Badge>
    );
  }
  return (
    <Badge variant="destructive" className="text-[10px]">
      <XCircle className="size-3" aria-hidden="true" />
      Failed
    </Badge>
  );
}

export function BackupRunsCard({ runs }: { runs: BackupRun[] }) {
  return (
    <DataTableShell
      header={
        <>
          <div>
            <span className="text-xs font-medium text-foreground">Recent Backup Runs</span>
            <p className="text-[11px] text-muted-foreground">
              Immutable log of manual and scheduled cloud backup snapshots.
            </p>
          </div>
          <span className="text-xs text-muted-foreground tabular-nums">
            {runs.length} {runs.length === 1 ? "run" : "runs"}
          </span>
        </>
      }
      empty={runs.length === 0}
      emptyState={
        <p className="text-xs text-muted-foreground">No backup runs recorded yet.</p>
      }
    >
      <div className="divide-y divide-border sm:hidden">
        {runs.map((run) => (
          <div key={run.id} className="space-y-1.5 px-4 py-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate font-medium text-foreground">
                {run.target_name || run.target_bucket || run.target_id}
              </span>
              <RunStatusBadge status={run.status} />
            </div>
            <div className="flex items-center justify-between text-[11px] text-muted-foreground">
              <span className="capitalize">{run.trigger_type} trigger</span>
              <span className="font-mono tabular-nums">
                Total: {formatBackupBytes(run.total_bytes)}
              </span>
            </div>
            <div className="text-[11px] text-muted-foreground tabular-nums">
              {new Date(run.started_at).toLocaleString()} &middot; Pruned:{" "}
              {Array.isArray(run.pruned_snapshots) ? run.pruned_snapshots.length : 0}
            </div>
            {run.error_message && (
              <p className="break-words text-[11px] text-destructive">{run.error_message}</p>
            )}
          </div>
        ))}
      </div>

      <div className="hidden sm:block">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-border bg-muted/30 text-[11px] text-muted-foreground">
              <th className="px-4 py-2.5 font-medium">Started</th>
              <th className="px-3 py-2.5 font-medium">Target</th>
              <th className="px-3 py-2.5 font-medium">Status</th>
              <th className="px-3 py-2.5 font-medium">Trigger</th>
              <th className="px-3 py-2.5 font-medium">Payload (Schema / Data / Files)</th>
              <th className="px-4 py-2.5 text-right font-medium">Pruned</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {runs.map((run) => (
              <tr key={run.id} className="transition-colors hover:bg-muted/25">
                <td className="whitespace-nowrap px-4 py-2.5 align-top text-muted-foreground tabular-nums">
                  {new Date(run.started_at).toLocaleString()}
                </td>
                <td className="px-3 py-2.5 align-top font-medium text-foreground">
                  {run.target_name || run.target_bucket || run.target_id}
                  {run.snapshot_prefix && (
                    <div className="max-w-[200px] truncate font-mono text-[10px] text-muted-foreground">
                      {run.snapshot_prefix}
                    </div>
                  )}
                </td>
                <td className="px-3 py-2.5 align-top">
                  <RunStatusBadge status={run.status} />
                  {run.error_message && (
                    <p className="mt-1 max-w-[220px] break-words text-[11px] text-destructive">
                      {run.error_message}
                    </p>
                  )}
                </td>
                <td className="px-3 py-2.5 align-top capitalize text-muted-foreground">
                  {run.trigger_type}
                </td>
                <td className="px-3 py-2.5 align-top font-mono text-[11px] tabular-nums">
                  {formatBackupBytes(run.schema_bytes ?? 0)} / {formatBackupBytes(run.data_bytes)} /{" "}
                  {formatBackupBytes(run.storage_bytes)}
                  <div className="text-muted-foreground">
                    Total: {formatBackupBytes(run.total_bytes)}
                  </div>
                </td>
                <td className="px-4 py-2.5 text-right align-top text-muted-foreground tabular-nums">
                  {Array.isArray(run.pruned_snapshots) ? run.pruned_snapshots.length : 0}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </DataTableShell>
  );
}
