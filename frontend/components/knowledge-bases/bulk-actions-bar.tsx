"use client";

import React, { useState } from "react";
import { Archive, CheckCircle2, Loader2, RotateCcw, Tag, Trash2, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { BulkDocumentActionType } from "@/types/rag-contracts";

interface BulkActionsBarProps {
  selectedCount: number;
  busy: boolean;
  isReindexing: boolean;
  onClear: () => void;
  onAction: (action: BulkDocumentActionType, tags?: Record<string, unknown>) => Promise<void>;
}

/**
 * Action toolbar shown when one or more KB documents are checked for bulk operations.
 */
export function BulkActionsBar({
  selectedCount,
  busy,
  isReindexing,
  onClear,
  onAction,
}: BulkActionsBarProps) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [tagPanelOpen, setTagPanelOpen] = useState(false);
  const [tagKey, setTagKey] = useState("");
  const [tagValue, setTagValue] = useState("");

  if (selectedCount === 0) return null;

  const handleApplyTag = async (e: React.FormEvent) => {
    e.preventDefault();
    const k = tagKey.trim();
    if (!k) return;
    await onAction("tag", { [k]: tagValue.trim() });
    setTagKey("");
    setTagValue("");
    setTagPanelOpen(false);
  };

  return (
    <div className="sticky top-2 z-20 space-y-2.5 rounded-lg border border-primary/35 bg-card/95 px-3.5 py-2.5 backdrop-blur-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Badge variant="default" className="tabular-nums">
            {selectedCount} selected
          </Badge>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={busy}
            onClick={onClear}
            className="cursor-pointer text-muted-foreground"
          >
            <X aria-hidden="true" />
            Clear
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={busy}
            onClick={() => void onAction("retry")}
            className="cursor-pointer"
          >
            <RotateCcw aria-hidden="true" />
            Retry Failed
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={busy}
            onClick={() => setTagPanelOpen((prev) => !prev)}
            className="cursor-pointer"
          >
            <Tag aria-hidden="true" />
            Tag
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={busy}
            onClick={() => void onAction("archive")}
            className="cursor-pointer"
          >
            <Archive aria-hidden="true" />
            Archive
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={busy}
            onClick={() => void onAction("activate")}
            className="cursor-pointer"
          >
            <CheckCircle2 aria-hidden="true" />
            Activate
          </Button>

          {confirmDelete ? (
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant="destructive"
                size="xs"
                disabled={busy || isReindexing}
                onClick={() => {
                  setConfirmDelete(false);
                  void onAction("delete");
                }}
                className="cursor-pointer"
              >
                Confirm Delete ({selectedCount})
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={busy}
                onClick={() => setConfirmDelete(false)}
                className="cursor-pointer"
              >
                Cancel
              </Button>
            </div>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={busy || isReindexing}
              onClick={() => setConfirmDelete(true)}
              className="cursor-pointer border-destructive/30 text-destructive hover:bg-destructive-soft"
            >
              <Trash2 aria-hidden="true" />
              Delete
            </Button>
          )}

          {busy && (
            <Loader2 className="ml-1 size-3.5 animate-spin text-primary" aria-hidden="true" />
          )}
        </div>
      </div>

      {tagPanelOpen && (
        <form
          onSubmit={handleApplyTag}
          className="flex flex-wrap items-center gap-2 border-t border-border pt-2.5"
        >
          <Input
            aria-label="Bulk tag key"
            value={tagKey}
            onChange={(e) => setTagKey(e.target.value)}
            placeholder="Tag key (e.g. department)"
            className="w-44"
          />
          <Input
            aria-label="Bulk tag value"
            value={tagValue}
            onChange={(e) => setTagValue(e.target.value)}
            placeholder="Tag value (e.g. legal)"
            className="w-44"
          />
          <Button
            type="submit"
            size="sm"
            disabled={busy || !tagKey.trim()}
            className="cursor-pointer"
          >
            Apply to {selectedCount}
          </Button>
        </form>
      )}
    </div>
  );
}
