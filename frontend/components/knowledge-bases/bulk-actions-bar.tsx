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
    <div className="sticky top-2 z-20 rounded-2xl border border-primary/30 bg-card/95 backdrop-blur-sm p-3 shadow-sm space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Badge variant="default" className="text-xs font-medium">
            {selectedCount} selected
          </Badge>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={onClear}
            className="h-7 px-2 text-xs text-muted-foreground cursor-pointer"
          >
            <X className="w-3.5 h-3.5 mr-1" aria-hidden="true" />
            Clear
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => void onAction("retry")}
            className="h-8 px-2.5 text-xs rounded-lg cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5 mr-1" aria-hidden="true" />
            Retry Failed
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => setTagPanelOpen((prev) => !prev)}
            className="h-8 px-2.5 text-xs rounded-lg cursor-pointer"
          >
            <Tag className="w-3.5 h-3.5 mr-1" aria-hidden="true" />
            Tag
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => void onAction("archive")}
            className="h-8 px-2.5 text-xs rounded-lg cursor-pointer"
          >
            <Archive className="w-3.5 h-3.5 mr-1" aria-hidden="true" />
            Archive
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => void onAction("activate")}
            className="h-8 px-2.5 text-xs rounded-lg cursor-pointer"
          >
            <CheckCircle2 className="w-3.5 h-3.5 mr-1" aria-hidden="true" />
            Activate
          </Button>

          {confirmDelete ? (
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant="destructive"
                size="sm"
                disabled={busy || isReindexing}
                onClick={() => {
                  setConfirmDelete(false);
                  void onAction("delete");
                }}
                className="h-8 px-2.5 text-xs rounded-lg cursor-pointer"
              >
                Confirm Delete ({selectedCount})
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => setConfirmDelete(false)}
                className="h-8 px-2 text-xs rounded-lg cursor-pointer"
              >
                Cancel
              </Button>
            </div>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy || isReindexing}
              onClick={() => setConfirmDelete(true)}
              className="h-8 px-2.5 text-xs rounded-lg text-destructive border-destructive/30 hover:bg-destructive-soft cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5 mr-1" aria-hidden="true" />
              Delete
            </Button>
          )}

          {busy && <Loader2 className="w-4 h-4 animate-spin text-primary ml-1" aria-hidden="true" />}
        </div>
      </div>

      {tagPanelOpen && (
        <form onSubmit={handleApplyTag} className="flex flex-wrap items-center gap-2 pt-1 border-t border-border/70">
          <Input
            aria-label="Bulk tag key"
            value={tagKey}
            onChange={(e) => setTagKey(e.target.value)}
            placeholder="Tag key (e.g. department)"
            className="h-8 w-44 rounded-lg text-xs"
          />
          <Input
            aria-label="Bulk tag value"
            value={tagValue}
            onChange={(e) => setTagValue(e.target.value)}
            placeholder="Tag value (e.g. legal)"
            className="h-8 w-44 rounded-lg text-xs"
          />
          <Button type="submit" size="sm" disabled={busy || !tagKey.trim()} className="h-8 rounded-lg text-xs cursor-pointer">
            Apply to {selectedCount}
          </Button>
        </form>
      )}
    </div>
  );
}
