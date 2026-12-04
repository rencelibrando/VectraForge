"use client";

import React, { useState } from "react";
import { FolderArchive, Loader2, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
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

/**
 * Displays remote backup snapshots for the selected target with confirmation
 * before permanent remote deletion.
 */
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
    <Card className="bg-card border border-border rounded-2xl shadow-sm">
      <CardHeader className="pb-3 border-b border-border/60 flex flex-row items-center justify-between gap-2">
        <div className="min-w-0">
          <CardTitle className="flex items-center gap-2 text-sm font-semibold">
            <FolderArchive className="w-4 h-4 text-primary shrink-0" aria-hidden="true" />
            <span className="truncate">Remote Snapshots: {target.name}</span>
          </CardTitle>
          <CardDescription className="text-xs truncate">
            Listing objects inside {target.bucket}/{target.path_prefix || "vectraforge-backups"}
          </CardDescription>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onClose}
          className="rounded-xl h-8 text-xs cursor-pointer shrink-0"
        >
          <X className="w-3.5 h-3.5 mr-1" aria-hidden="true" />
          Close
        </Button>
      </CardHeader>
      <CardContent className="pt-4">
        {loading ? (
          <div className="py-6 flex items-center justify-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            Querying remote bucket snapshots…
          </div>
        ) : snapshots.length === 0 ? (
          <p className="py-4 text-xs text-muted-foreground">
            No remote backup snapshots found in this bucket prefix yet.
          </p>
        ) : (
          <div className="space-y-2">
            {snapshots.map((snap) => (
              <div
                key={snap.snapshot_id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/60 px-3 py-2.5 text-xs"
              >
                <div className="space-y-0.5 min-w-0">
                  <div className="font-mono font-semibold text-foreground truncate">
                    {snap.snapshot_id}
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {snap.file_count} files &middot; {formatBackupBytes(snap.total_bytes)}
                    {snap.created_at ? ` · ${new Date(snap.created_at).toLocaleString()}` : ""}
                  </div>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={deletingSnapshotId === snap.snapshot_id}
                  onClick={() => setConfirmSnap(snap)}
                  className="rounded-xl h-7 px-2.5 text-destructive hover:text-destructive hover:bg-destructive/10 cursor-pointer"
                >
                  {deletingSnapshotId === snap.snapshot_id ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  <span className="sr-only sm:not-sr-only sm:ml-1">Delete</span>
                </Button>
              </div>
            ))}
          </div>
        )}
      </CardContent>

      <Dialog
        open={Boolean(confirmSnap)}
        onOpenChange={(open) => {
          if (!open) setConfirmSnap(null);
        }}
      >
        <DialogContent className="sm:max-w-md p-0 flex flex-col overflow-hidden bg-card border-border rounded-2xl">
          <DialogHeader className="p-5 pb-4 border-b border-border/60">
            <DialogTitle className="text-base font-semibold text-destructive">
              Delete Remote Snapshot
            </DialogTitle>
            <DialogDescription className="text-xs mt-1">
              Permanently remove snapshot{" "}
              <span className="font-mono font-semibold text-foreground">
                {confirmSnap?.snapshot_id}
              </span>{" "}
              ({confirmSnap ? formatBackupBytes(confirmSnap.total_bytes) : ""}) from{" "}
              <span className="font-mono">{target.bucket}</span>?
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="p-5 text-xs text-muted-foreground">
            Deleted snapshots cannot be recovered from cloud storage.
          </DialogBody>
          <DialogFooter className="mx-0 mb-0 p-4 bg-muted/30 border-t border-border">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setConfirmSnap(null)}
              disabled={Boolean(deletingSnapshotId)}
              className="rounded-xl cursor-pointer"
            >
              Cancel
            </Button>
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
              className="rounded-xl cursor-pointer"
            >
              Delete Snapshot
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
