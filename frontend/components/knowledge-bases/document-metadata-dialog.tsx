"use client";

import React, { useState } from "react";
import { Loader2, Plus, Trash2 } from "lucide-react";
import { StatusBanner } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select";
import type {
  DocumentLifecycleStatus,
  DocumentMetadataPatch,
  KBDocument,
} from "@/types/rag-contracts";

const INTERNAL_DOC_META_KEYS = new Set([
  "warnings",
  "segment_count",
  "segments_preview",
  "embedding_model_id",
  "embedding_dim",
  "index_version",
  "chunking_strategy",
  "ocr_engine",
  "ocr_confidence",
  "ocr_page_count",
  "ocr_source",
  "doc_title",
  "keywords",
  "sections",
  "detected_language",
  "fts_language",
  "quality_metrics",
  "segments_storage_path",
  "allowed_groups",
]);

const LIFECYCLE_OPTIONS: Array<{ value: DocumentLifecycleStatus; label: string }> = [
  { value: "active", label: "Active (Retrievable)" },
  { value: "archived", label: "Archived (Excluded)" },
];

function formatIsoToLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

function extractUserTagDrafts(doc: KBDocument): Array<{ key: string; value: string }> {
  const meta = doc.metadata || {};
  const pairs: Array<{ key: string; value: string }> = [];
  for (const [k, v] of Object.entries(meta)) {
    if (INTERNAL_DOC_META_KEYS.has(k) || v === undefined || v === null) continue;
    const text = Array.isArray(v) ? v.join(", ") : typeof v === "object" ? JSON.stringify(v) : String(v);
    pairs.push({ key: k, value: text });
  }
  return pairs;
}

function parseScalarTagValue(raw: string): string | number | boolean {
  const trimmed = raw.trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isFinite(num)) return num;
  }
  return trimmed;
}

interface DocumentMetadataDialogFormProps {
  doc: KBDocument;
  saving: boolean;
  onClose: () => void;
  onSave: (docId: string, patch: DocumentMetadataPatch) => Promise<void>;
}

function DocumentMetadataDialogForm({
  doc,
  saving,
  onClose,
  onSave,
}: DocumentMetadataDialogFormProps) {
  const initialGroups = Array.isArray(doc.metadata?.allowed_groups)
    ? doc.metadata.allowed_groups.map((g) => String(g)).join(", ")
    : "";

  const [lifecycleStatus, setLifecycleStatus] = useState<DocumentLifecycleStatus>(
    doc.lifecycle_status === "archived" ? "archived" : "active"
  );
  const [effectiveDate, setEffectiveDate] = useState<string>(doc.effective_date || "");
  const [expiresAtLocal, setExpiresAtLocal] = useState<string>(() =>
    formatIsoToLocalInput(doc.expires_at)
  );
  const [allowedGroupsText, setAllowedGroupsText] = useState<string>(initialGroups);
  const [tagDrafts, setTagDrafts] = useState<Array<{ key: string; value: string }>>(() =>
    extractUserTagDrafts(doc)
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const nextTags: Record<string, unknown> = {};
    for (const pair of tagDrafts) {
      const k = pair.key.trim();
      if (!k) continue;
      if (INTERNAL_DOC_META_KEYS.has(k)) {
        setErrorMsg(`Tag key '${k}' is reserved by the indexing pipeline.`);
        return;
      }
      nextTags[k] = parseScalarTagValue(pair.value);
    }

    const groups = allowedGroupsText
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (groups.length > 0) {
      nextTags.allowed_groups = groups;
    }

    let nextExpiresAt: string | null = null;
    if (expiresAtLocal.trim()) {
      const ms = Date.parse(expiresAtLocal);
      if (Number.isNaN(ms)) {
        setErrorMsg("Expires At must be a valid date and time.");
        return;
      }
      nextExpiresAt = new Date(ms).toISOString();
    }

    try {
      await onSave(doc.id, {
        lifecycle_status: lifecycleStatus,
        effective_date: effectiveDate.trim() ? effectiveDate.trim() : null,
        expires_at: nextExpiresAt,
        tags: nextTags,
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to save document metadata.");
    }
  };

  return (
    <form onSubmit={handleSubmit} className="flex flex-col flex-1 min-h-0">
      <DialogBody className="space-y-4">
        {errorMsg && <StatusBanner variant="error">{errorMsg}</StatusBanner>}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="space-y-1.5">
            <Label className="text-xs font-medium">Lifecycle Status</Label>
            <SelectField
              ariaLabel="Document lifecycle status"
              size="sm"
              value={lifecycleStatus}
              onValueChange={(v) =>
                setLifecycleStatus((v === "archived" ? "archived" : "active") as DocumentLifecycleStatus)
              }
              options={LIFECYCLE_OPTIONS}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="doc-meta-effective-date" className="text-xs font-medium">
              Effective Date
            </Label>
            <Input
              id="doc-meta-effective-date"
              type="date"
              value={effectiveDate}
              onChange={(e) => setEffectiveDate(e.target.value)}
              className="h-9 rounded-xl text-xs"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="doc-meta-expires-at" className="text-xs font-medium">
              Expires At
            </Label>
            <Input
              id="doc-meta-expires-at"
              type="datetime-local"
              value={expiresAtLocal}
              onChange={(e) => setExpiresAtLocal(e.target.value)}
              className="h-9 rounded-xl text-xs"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="doc-meta-acl-groups" className="text-xs font-medium">
            ACL Allowed Groups (comma-separated)
          </Label>
          <Input
            id="doc-meta-acl-groups"
            value={allowedGroupsText}
            onChange={(e) => setAllowedGroupsText(e.target.value)}
            placeholder="e.g. legal, sec-admins, engineering"
            className="h-9 rounded-xl text-xs"
          />
          <p className="text-[11px] text-muted-foreground">
            Restricts retrieval when callers supply <code className="font-mono">acl_groups</code>.
            Leave empty for unrestricted workspace access.
          </p>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <Label className="text-xs font-medium">Custom Metadata Tags (Zero Re-embedding)</Label>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setTagDrafts((prev) => [...prev, { key: "", value: "" }])}
              className="h-7 px-2.5 text-xs rounded-lg cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5 mr-1" aria-hidden="true" />
              Add tag
            </Button>
          </div>

          {tagDrafts.length === 0 ? (
            <p className="text-xs text-muted-foreground border border-dashed border-border rounded-xl px-3 py-2.5">
              No custom tags set. Changes apply immediately to document and chunk metadata without
              re-embedding vectors.
            </p>
          ) : (
            <div className="space-y-2">
              {tagDrafts.map((pair, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <Input
                    aria-label={`Tag key ${idx + 1}`}
                    value={pair.key}
                    onChange={(e) =>
                      setTagDrafts((prev) =>
                        prev.map((row, i) => (i === idx ? { ...row, key: e.target.value } : row))
                      )
                    }
                    placeholder="Key (e.g. department)"
                    className="h-8 rounded-lg text-xs flex-1"
                  />
                  <Input
                    aria-label={`Tag value ${idx + 1}`}
                    value={pair.value}
                    onChange={(e) =>
                      setTagDrafts((prev) =>
                        prev.map((row, i) => (i === idx ? { ...row, value: e.target.value } : row))
                      )
                    }
                    placeholder="Value (e.g. compliance)"
                    className="h-8 rounded-lg text-xs flex-1"
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setTagDrafts((prev) => prev.filter((_, i) => i !== idx))}
                    aria-label={`Remove tag row ${idx + 1}`}
                    className="h-8 px-2 text-muted-foreground hover:text-destructive cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      </DialogBody>

      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          disabled={saving}
          onClick={onClose}
          className="cursor-pointer"
        >
          Cancel
        </Button>
        <Button type="submit" disabled={saving} className="cursor-pointer">
          {saving ? (
            <>
              <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" aria-hidden="true" />
              Saving…
            </>
          ) : (
            "Save Metadata & Lifecycle"
          )}
        </Button>
      </DialogFooter>
    </form>
  );
}

interface DocumentMetadataDialogProps {
  doc: KBDocument | null;
  saving: boolean;
  onClose: () => void;
  onSave: (docId: string, patch: DocumentMetadataPatch) => Promise<void>;
}

/**
 * Dialog for live editing of document lifecycle, expiry dates, ACL groups, and metadata tags.
 */
export function DocumentMetadataDialog({
  doc,
  saving,
  onClose,
  onSave,
}: DocumentMetadataDialogProps) {
  return (
    <Dialog open={Boolean(doc)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Edit Metadata & Lifecycle</DialogTitle>
          <DialogDescription className="truncate">
            {doc?.filename || "Selected document"}
          </DialogDescription>
        </DialogHeader>
        {doc && (
          <DocumentMetadataDialogForm
            key={doc.id}
            doc={doc}
            saving={saving}
            onClose={onClose}
            onSave={onSave}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
