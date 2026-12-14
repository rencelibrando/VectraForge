"use client";

import React, { useRef } from "react";
import {
  AlertTriangle,
  Archive,
  Calendar,
  CheckCircle2,
  Clock,
  Eye,
  FileText,
  Layers,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Shield,
  SlidersHorizontal,
  Tag,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { BulkActionsBar } from "@/components/knowledge-bases/bulk-actions-bar";
import { DataTableShell, FilterToolbar, StatusBanner } from "@/components/layout/page-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select";
import { SegmentedControlField } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import { formatQualityMetricBadges } from "@/lib/processing-config";
import type { UploadProgressState } from "@/lib/upload-batch";
import type {
  BulkDocumentActionType,
  FreshnessStatus,
  KBDocument,
  KbContentProfile,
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
  "profile_id",
  "profile_slug",
]);

const FRESHNESS_FILTER_PILLS: Array<{ value: "all" | FreshnessStatus; label: string }> = [
  { value: "all", label: "All" },
  { value: "active", label: "Active" },
  { value: "expiring_soon", label: "Expiring Soon" },
  { value: "expired", label: "Expired" },
  { value: "archived", label: "Archived" },
];

const ACCEPTED_FILE_EXTENSIONS =
  ".pdf,.docx,.txt,.md,.csv,.xlsx,.pptx,.html,.json,.png,.jpg,.jpeg";

const IN_PROGRESS_STATUSES = new Set([
  "queued",
  "extracting",
  "chunking",
  "embedding",
]);

function formatDocBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / Math.pow(1024, idx);
  return `${val >= 10 || idx === 0 ? Math.round(val) : val.toFixed(1)} ${units[idx]}`;
}

function DocumentStatusBadge({ status, progress }: { status: string; progress: number }) {
  if (status === "ready") {
    return (
      <Badge variant="success">
        <CheckCircle2 aria-hidden="true" />
        Ready
      </Badge>
    );
  }
  if (status === "error") {
    return (
      <Badge variant="destructive">
        <AlertTriangle aria-hidden="true" />
        Error
      </Badge>
    );
  }
  return (
    <Badge variant="info" className="capitalize tabular-nums">
      <Loader2 className="animate-spin" aria-hidden="true" />
      {status} ({progress}%)
    </Badge>
  );
}

function FreshnessBadge({ doc }: { doc: KBDocument }) {
  const freshness =
    doc.freshness_status || (doc.lifecycle_status === "archived" ? "archived" : "active");
  if (freshness === "archived") {
    return (
      <Badge variant="secondary">
        <Archive aria-hidden="true" />
        Archived
      </Badge>
    );
  }
  if (freshness === "expired") {
    return (
      <Badge variant="destructive">
        <Clock aria-hidden="true" />
        Expired
      </Badge>
    );
  }
  if (freshness === "expiring_soon") {
    return (
      <Badge variant="warning">
        <Clock aria-hidden="true" />
        Expiring Soon
      </Badge>
    );
  }
  return null;
}

interface KbDocumentsTabProps {
  canEdit: boolean;
  isReindexing: boolean;
  documents: KBDocument[];
  filteredDocuments: KBDocument[];
  freshnessFilter: "all" | FreshnessStatus;
  onFreshnessFilterChange: (next: "all" | FreshnessStatus) => void;
  freshnessCounts: Record<"all" | FreshnessStatus, number>;
  selectedDocIds: string[];
  onToggleSelectDoc: (docId: string) => void;
  onToggleSelectAllFiltered: (filteredIds: string[]) => void;
  onClearSelectedDocs: () => void;
  bulkActionBusy: boolean;
  onBulkAction: (action: BulkDocumentActionType, tags?: Record<string, unknown>) => Promise<void>;
  onEditMetadata: (doc: KBDocument) => void;
  loadingDocs: boolean;
  docSearch: string;
  onDocSearchChange: (val: string) => void;
  uploading: boolean;
  uploadProgress: UploadProgressState | null;
  uploadFeedback: { type: "success" | "error" | "info"; message: string } | null;
  isDragActive: boolean;
  onDragActiveChange: (active: boolean) => void;
  replaceDuplicates: boolean;
  onReplaceDuplicatesChange: (val: boolean) => void;
  profiles?: KbContentProfile[];
  uploadProfileRef?: string;
  onUploadProfileRefChange?: (val: string) => void;
  metadataTags: Array<{ key: string; value: string }>;
  onMetadataTagsChange: React.Dispatch<
    React.SetStateAction<Array<{ key: string; value: string }>>
  >;
  expandedWarningDocId: string | null;
  onToggleWarningDocId: (docId: string | null) => void;
  onUploadFiles: (files: FileList | File[]) => Promise<void>;
  onRefreshDocuments: () => Promise<void>;
  onPreviewDoc: (doc: KBDocument) => void;
  onInspectChunks: (docId: string) => void;
  onDeleteDoc: (doc: KBDocument) => void;
}

/**
 * Knowledge Base Documents & Bulk Ingestion tab.
 */
export function KbDocumentsTab({
  canEdit,
  isReindexing,
  documents,
  filteredDocuments,
  freshnessFilter,
  onFreshnessFilterChange,
  freshnessCounts,
  selectedDocIds,
  onToggleSelectDoc,
  onToggleSelectAllFiltered,
  onClearSelectedDocs,
  bulkActionBusy,
  onBulkAction,
  onEditMetadata,
  loadingDocs,
  docSearch,
  onDocSearchChange,
  uploading,
  uploadProgress,
  uploadFeedback,
  isDragActive,
  onDragActiveChange,
  replaceDuplicates,
  onReplaceDuplicatesChange,
  profiles = [],
  uploadProfileRef = "",
  onUploadProfileRefChange,
  metadataTags,
  onMetadataTagsChange,
  expandedWarningDocId,
  onToggleWarningDocId,
  onUploadFiles,
  onRefreshDocuments,
  onPreviewDoc,
  onInspectChunks,
  onDeleteDoc,
}: KbDocumentsTabProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const selectedSet = new Set(selectedDocIds);
  const filteredIds = filteredDocuments.map((d) => d.id);
  const allFilteredSelected =
    filteredIds.length > 0 && filteredIds.every((id) => selectedSet.has(id));

  const freshnessOptions = FRESHNESS_FILTER_PILLS.map((pill) => ({
    value: pill.value,
    label: (
      <span className="inline-flex items-center gap-1.5">
        <span>{pill.label}</span>
        <span className="font-mono text-[10px] opacity-75 tabular-nums">
          {freshnessCounts[pill.value] ?? 0}
        </span>
      </span>
    ),
  }));

  return (
    <div className="space-y-4">
      {canEdit && (
        <div className="overflow-hidden rounded-lg border border-border bg-card">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              if (!isReindexing) onDragActiveChange(true);
            }}
            onDragLeave={() => onDragActiveChange(false)}
            onDrop={(e) => {
              e.preventDefault();
              onDragActiveChange(false);
              if (!isReindexing && e.dataTransfer.files?.length) {
                void onUploadFiles(e.dataTransfer.files);
              }
            }}
            className={`flex flex-col items-start justify-between gap-4 px-5 py-4 transition-colors sm:flex-row sm:items-center ${
              isReindexing
                ? "cursor-not-allowed bg-muted/20 opacity-60"
                : isDragActive
                  ? "bg-primary/5"
                  : "hover:bg-muted/20"
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept={ACCEPTED_FILE_EXTENSIONS}
              disabled={uploading || isReindexing}
              aria-label="Select files to upload to knowledge base"
              onChange={(e) => {
                if (e.target.files?.length) {
                  void onUploadFiles(e.target.files).finally(() => {
                    if (fileInputRef.current) fileInputRef.current.value = "";
                  });
                }
              }}
              className="hidden"
            />

            <div className="flex min-w-0 items-start gap-3">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-md border border-border bg-muted/40 text-foreground">
                {uploading ? (
                  <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Upload className="size-4" aria-hidden="true" />
                )}
              </div>
              <div className="min-w-0 space-y-0.5">
                <p className="text-[13px] font-semibold text-foreground">
                  {isReindexing
                    ? "Uploads paused during re-indexing"
                    : uploading && uploadProgress
                      ? uploadProgress.totalBatches > 1
                        ? `Uploading batch ${uploadProgress.currentBatch} of ${uploadProgress.totalBatches} (${uploadProgress.completedFiles}/${uploadProgress.totalFiles} files processed)…`
                        : `Uploading ${uploadProgress.totalFiles} file(s) & enqueueing ingestion jobs…`
                      : uploading
                        ? "Uploading & enqueueing ingestion jobs…"
                        : "Drop files here or upload documents"}
                </p>
                <p className="text-xs text-muted-foreground">
                  Auto-batched up to 50 MB per file: PDF, DOCX, TXT, MD, CSV, XLSX, PPTX, HTML,
                  JSON, PNG, JPG.{" "}
                  <span className="font-medium text-gold">Legacy .doc unsupported in v1.</span>
                </p>
              </div>
            </div>

            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={uploading || isReindexing}
              onClick={() => fileInputRef.current?.click()}
              className="shrink-0 cursor-pointer"
            >
              <Upload aria-hidden="true" />
              Select Files
            </Button>
          </div>

          <div className="flex flex-col justify-between gap-3 border-t border-border bg-muted/20 px-4 py-2.5 sm:flex-row sm:items-center">
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => onMetadataTagsChange((prev) => [...prev, { key: "", value: "" }])}
                className="cursor-pointer"
              >
                <Plus aria-hidden="true" />
                Add Metadata Tag
              </Button>
              {metadataTags.map((tag, idx) => (
                <div
                  key={idx}
                  className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-1.5 py-0.5"
                >
                  <input
                    value={tag.key}
                    aria-label={`Metadata key ${idx + 1}`}
                    onChange={(e) =>
                      onMetadataTagsChange((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, key: e.target.value } : item))
                      )
                    }
                    placeholder="key (e.g. dept)"
                    className="w-24 bg-transparent px-1 text-[11px] focus:outline-none"
                  />
                  <span className="text-xs text-muted-foreground">:</span>
                  <input
                    value={tag.value}
                    aria-label={`Metadata value ${idx + 1}`}
                    onChange={(e) =>
                      onMetadataTagsChange((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, value: e.target.value } : item
                        )
                      )
                    }
                    placeholder="value (e.g. HR)"
                    className="w-24 bg-transparent px-1 text-[11px] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      onMetadataTagsChange((prev) => prev.filter((_, i) => i !== idx))
                    }
                    className="cursor-pointer text-muted-foreground hover:text-destructive"
                    aria-label="Remove metadata tag"
                  >
                    <X className="size-3" aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              {profiles.length > 0 && onUploadProfileRefChange && (
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground">Content Profile:</span>
                  <SelectField
                    size="sm"
                    aria-label="Upload content profile"
                    value={uploadProfileRef}
                    onValueChange={onUploadProfileRefChange}
                    options={[
                      { value: "", label: "Auto-match metadata / KB Default" },
                      ...profiles
                        .filter((p) => p.is_enabled)
                        .map((p) => ({
                          value: p.slug,
                          label: p.is_default ? `${p.name} (Default)` : p.name,
                        })),
                    ]}
                  />
                </div>
              )}

              <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-muted-foreground select-none">
                <Switch
                  checked={replaceDuplicates}
                  onCheckedChange={onReplaceDuplicatesChange}
                  size="sm"
                />
                <span>Replace SHA-256 duplicates</span>
              </label>
            </div>
          </div>
        </div>
      )}

      {uploadFeedback && (
        <StatusBanner variant={uploadFeedback.type}>{uploadFeedback.message}</StatusBanner>
      )}

      {canEdit && selectedDocIds.length > 0 && (
        <BulkActionsBar
          selectedCount={selectedDocIds.length}
          busy={bulkActionBusy}
          isReindexing={isReindexing}
          onClear={onClearSelectedDocs}
          onAction={onBulkAction}
        />
      )}

      <FilterToolbar>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-56">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              value={docSearch}
              onChange={(e) => onDocSearchChange(e.target.value)}
              aria-label="Filter uploaded filenames"
              placeholder="Filter filenames…"
              className="bg-card pl-8"
            />
          </div>
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            aria-label="Refresh document list"
            onClick={() => void onRefreshDocuments()}
            className="cursor-pointer"
          >
            <RefreshCw className={loadingDocs ? "animate-spin" : undefined} aria-hidden="true" />
          </Button>
        </div>

        <div className="overflow-x-auto">
          <SegmentedControlField
            ariaLabel="Filter documents by freshness"
            size="sm"
            value={freshnessFilter}
            onValueChange={onFreshnessFilterChange}
            options={freshnessOptions}
          />
        </div>
      </FilterToolbar>

      <DataTableShell
        header={
          <>
            <div className="flex items-center gap-2.5">
              {canEdit && filteredDocuments.length > 0 && (
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-foreground select-none">
                  <Checkbox
                    checked={allFilteredSelected}
                    onCheckedChange={() => onToggleSelectAllFiltered(filteredIds)}
                    aria-label="Select all visible documents"
                  />
                  <span className="font-medium">
                    Indexed Documents ({filteredDocuments.length})
                  </span>
                </label>
              )}
              {(!canEdit || filteredDocuments.length === 0) && (
                <span className="text-xs font-semibold text-foreground">
                  Indexed Documents ({filteredDocuments.length})
                </span>
              )}
            </div>
            <span className="text-[11px] text-muted-foreground">
              Private Supabase Storage &middot; Live worker progress
            </span>
          </>
        }
        empty={filteredDocuments.length === 0}
        emptyState={
          <p className="text-xs text-muted-foreground">
            {documents.length === 0
              ? "No documents uploaded to this Knowledge Base yet."
              : "No documents match your filter."}
          </p>
        }
      >
        <div className="divide-y divide-border">
          {filteredDocuments.map((doc) => {
            const warnings = doc.warnings || doc.metadata?.warnings || [];
            const isProcessing = IN_PROGRESS_STATUSES.has(doc.status);
            const isWarnOpen = expandedWarningDocId === doc.id;
            const isChecked = selectedSet.has(doc.id);
            const aclGroups = Array.isArray(doc.metadata?.allowed_groups)
              ? doc.metadata.allowed_groups.map((g) => String(g))
              : [];
            const userTags = Object.entries(doc.metadata || {}).filter(
              ([k, v]) => !INTERNAL_DOC_META_KEYS.has(k) && v !== null && v !== undefined
            );
            const metricBadges = formatQualityMetricBadges(doc);

            return (
              <div
                key={doc.id}
                className={`space-y-2 px-4 py-3 transition-colors hover:bg-muted/30 ${
                  doc.lifecycle_status === "archived" ? "bg-muted/15 opacity-75" : ""
                }`}
              >
                <div className="flex flex-col justify-between gap-2.5 sm:flex-row sm:items-center">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {canEdit && (
                        <Checkbox
                          checked={isChecked}
                          onCheckedChange={() => onToggleSelectDoc(doc.id)}
                          aria-label={`Select ${doc.filename}`}
                        />
                      )}
                      <FileText
                        className="size-3.5 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                      <span className="truncate text-[13px] font-medium text-foreground">
                        {doc.filename}
                      </span>
                      <DocumentStatusBadge status={doc.status} progress={doc.progress} />
                      <FreshnessBadge doc={doc} />
                      {doc.profile_slug && (
                        <Badge variant="outline" className="font-mono text-[10px]">
                          profile: {doc.profile_slug}
                        </Badge>
                      )}
                      {warnings.length > 0 && (
                        <button
                          type="button"
                          aria-expanded={isWarnOpen}
                          onClick={() => onToggleWarningDocId(isWarnOpen ? null : doc.id)}
                          className="inline-flex cursor-pointer items-center gap-1 rounded border border-gold/30 bg-gold-soft px-1.5 py-0.5 text-[10px] font-medium text-gold"
                        >
                          <AlertTriangle className="size-3" aria-hidden="true" />
                          {warnings.length} warning{warnings.length > 1 ? "s" : ""}
                        </button>
                      )}
                    </div>

                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground tabular-nums">
                      <span>{formatDocBytes(doc.file_size_bytes)}</span>
                      <span>{doc.chunk_count.toLocaleString()} chunks</span>
                      <span>{doc.token_count.toLocaleString()} tokens</span>
                      {doc.effective_date && (
                        <span className="inline-flex items-center gap-1">
                          <Calendar className="size-3" aria-hidden="true" />
                          Effective {doc.effective_date}
                        </span>
                      )}
                      {doc.expires_at && (
                        <span className="inline-flex items-center gap-1">
                          <Clock className="size-3" aria-hidden="true" />
                          Expires {new Date(doc.expires_at).toLocaleDateString()}
                        </span>
                      )}
                      <span>Updated {new Date(doc.updated_at).toLocaleString()}</span>
                    </div>

                    {(aclGroups.length > 0 || userTags.length > 0 || metricBadges.length > 0) && (
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        {aclGroups.length > 0 && (
                          <Badge variant="info" className="text-[10px]">
                            <Shield aria-hidden="true" />
                            ACL: {aclGroups.join(", ")}
                          </Badge>
                        )}
                        {userTags.slice(0, 5).map(([k, v]) => (
                          <span
                            key={k}
                            className="inline-flex items-center gap-1 rounded border border-border bg-muted/50 px-1.5 py-0.5 text-[10px] text-muted-foreground"
                          >
                            <Tag className="size-2.5" aria-hidden="true" />
                            {k}: {Array.isArray(v) ? v.join(",") : String(v)}
                          </span>
                        ))}
                        {userTags.length > 5 && (
                          <span className="text-[10px] text-muted-foreground">
                            +{userTags.length - 5} more tags
                          </span>
                        )}
                        {metricBadges.map((badge) => {
                          const variant =
                            badge.tone === "success"
                              ? "success"
                              : badge.tone === "warning"
                                ? "warning"
                                : badge.tone === "accent"
                                  ? "info"
                                  : "secondary";
                          return (
                            <Badge key={badge.key} variant={variant} className="text-[10px]">
                              {badge.label}
                            </Badge>
                          );
                        })}
                      </div>
                    )}

                    {isProcessing && (
                      <div className="mt-2 h-1.5 max-w-xs overflow-hidden rounded-full bg-muted">
                        <div
                          className="h-full bg-primary transition-[width] duration-300"
                          style={{ width: `${Math.max(8, doc.progress)}%` }}
                        />
                      </div>
                    )}

                    {doc.error_message && (
                      <p className="mt-1.5 rounded-md border border-destructive/30 bg-destructive-soft px-2.5 py-1.5 text-xs text-destructive">
                        {doc.error_message}
                      </p>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-1 self-end sm:self-center">
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => onPreviewDoc(doc)}
                      className="cursor-pointer"
                    >
                      <Eye aria-hidden="true" />
                      Preview
                    </Button>
                    {doc.status === "ready" && (
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        onClick={() => onInspectChunks(doc.id)}
                        className="cursor-pointer"
                      >
                        <Layers aria-hidden="true" />
                        Chunks
                      </Button>
                    )}
                    {canEdit && (
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        onClick={() => onEditMetadata(doc)}
                        className="cursor-pointer"
                        aria-label={`Edit metadata and lifecycle for ${doc.filename}`}
                      >
                        <SlidersHorizontal aria-hidden="true" />
                        <span>Metadata</span>
                      </Button>
                    )}
                    {canEdit && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        disabled={isReindexing}
                        onClick={() => onDeleteDoc(doc)}
                        className="cursor-pointer text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                        aria-label={`Delete ${doc.filename}`}
                      >
                        <Trash2 aria-hidden="true" />
                      </Button>
                    )}
                  </div>
                </div>

                {isWarnOpen && warnings.length > 0 && (
                  <div className="space-y-1 rounded-md border border-gold/30 bg-gold-soft px-3 py-2 text-xs text-foreground">
                    <p className="font-semibold text-gold">Ingestion Warnings</p>
                    <ul className="list-disc space-y-0.5 pl-4 text-muted-foreground">
                      {warnings.map((w, idx) => (
                        <li key={idx}>{w}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </DataTableShell>
    </div>
  );
}
