"use client";

import React, { useState } from "react";
import { Loader2, Trash2, X } from "lucide-react";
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
import type { BackupSnapshot, BackupTarget } from "@/types/rag-contracts";

export function formatBackupBytes(bytes: number): string {
  const val = Number(bytes) || 0;
  if (val < 1024) return `${val} B`;
  if (val < 1024 * 1024) return `${(val / 1024).toFixed(1)} KB`;
  if (val < 1024 * 1024 * 1024) return `${(val / (1024 * 1024)).toFixed(2)} MB`;
  return `${(val / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

interface RemoteSnapshotsCardProps {
  target: BackupTarget;
  snapshots: BackupSnapshot[];
  loading: boolean;
  deletingSnapshotId: string | null;
  onClose: () => void;
  onDeleteSnapshot: (snapshotId: string) => Promise<void>;
}

export function RemoteSnapshotsCard({
  target,
  snapshots,
  loading,
  deletingSnapshotId,
  onClose,
  onDeleteSnapshot,
}: RemoteSnapshotsCardProps) {
  const [confirmSnap, setConfirmSnap] = useState<BackupSnapshot | null>(null);

  return (
    <>
      <DataTableShell
        header={
          <>
            <div className="min-w-0">
              <span className="block truncate text-xs font-medium text-foreground">
                Remote Snapshots: {target.name}
              </span>
              <p className="truncate font-mono text-[11px] text-muted-foreground">
                {target.bucket}/{target.path_prefix || "vectraforge-backups"}
              </p>
            </div>
            <Button type="button" variant="ghost" size="xs" onClick={onClose} className="shrink-0">
              <X className="size-3.5" aria-hidden="true" />
              Close
            </Button>
          </>
        }
        loading={loading}
        loadingState={
          <div className="flex items-center justify-center gap-2 py-6 text-xs text-muted-foreground">
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            Querying remote bucket snapshots…
          </div>
        }
        empty={!loading && snapshots.length === 0}
        emptyState={
          <p className="text-xs text-muted-foreground">
            No remote backup snapshots found in this bucket prefix yet.
          </p>
        }
      >
        <div className="divide-y divide-border">
          {snapshots.map((snap) => (
            <div
              key={snap.snapshot_id}
              className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs transition-colors hover:bg-muted/25"
            >
              <div className="min-w-0 space-y-0.5">
                <div className="truncate font-mono font-semibold text-foreground">
                  {snap.snapshot_id}
                </div>
                <div className="text-[11px] text-muted-foreground tabular-nums">
                  {snap.file_count} files &middot; {formatBackupBytes(snap.total_bytes)}
                  {snap.created_at ? ` · ${new Date(snap.created_at).toLocaleString()}` : ""}
                </div>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={deletingSnapshotId === snap.snapshot_id}
                onClick={() => setConfirmSnap(snap)}
                className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
              >
                {deletingSnapshotId === snap.snapshot_id ? (
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Trash2 className="size-3.5" aria-hidden="true" />
                )}
                <span className="sr-only sm:not-sr-only">Delete</span>
              </Button>
            </div>
          ))}
        </div>
      </DataTableShell>

      <AlertDialog
        open={Boolean(confirmSnap)}
        onOpenChange={(open) => {
          if (!open && !deletingSnapshotId) setConfirmSnap(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Remote Snapshot</AlertDialogTitle>
            <AlertDialogDescription>
              Permanently remove snapshot{" "}
              <span className="font-mono font-semibold text-foreground">
                {confirmSnap?.snapshot_id}
              </span>{" "}
              ({confirmSnap ? formatBackupBytes(confirmSnap.total_bytes) : ""}) from{" "}
              <span className="font-mono">{target.bucket}</span>? Deleted snapshots cannot be
              recovered from cloud storage.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={Boolean(deletingSnapshotId)}>Cancel</AlertDialogCancel>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={Boolean(deletingSnapshotId)}
              onClick={async () => {
                if (!confirmSnap) return;
                const id = confirmSnap.snapshot_id;
                setConfirmSnap(null);
                await onDeleteSnapshot(id);
              }}
            >
              Delete Snapshot
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
