"use client";

import React, { useRef } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  FileText,
  Layers,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { StatusBanner } from "@/components/layout/page-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import type { UploadProgressState } from "@/lib/upload-batch";
import type { KBDocument } from "@/types/rag-contracts";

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
      <Badge
        variant="outline"
        className="bg-green-soft text-green border-green/30 text-[11px]"
      >
        <CheckCircle2 className="w-3 h-3 mr-1" aria-hidden="true" />
        Ready
      </Badge>
    );
  }
  if (status === "error") {
    return (
      <Badge variant="destructive" className="text-[11px]">
        <AlertTriangle className="w-3 h-3 mr-1" aria-hidden="true" />
        Error
      </Badge>
    );
  }
  return (
    <Badge
      variant="outline"
      className="bg-blue-soft text-blue-text border-blue-text/30 text-[11px] capitalize"
    >
      <Loader2 className="w-3 h-3 mr-1 animate-spin" aria-hidden="true" />
      {status} ({progress}%)
    </Badge>
  );
}

interface KbDocumentsTabProps {
  canEdit: boolean;
  isReindexing: boolean;
  documents: KBDocument[];
  filteredDocuments: KBDocument[];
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

  return (
    <div className="space-y-4">
      {canEdit && (
        <Card className="rounded-2xl border-border/80 bg-card shadow-xs">
          <CardContent className="p-4 sm:p-5 space-y-3">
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
              className={`rounded-2xl border-2 border-dashed p-6 text-center transition-colors ${
                isReindexing
                  ? "border-border/50 bg-muted/20 opacity-60 cursor-not-allowed"
                  : isDragActive
                    ? "border-primary bg-primary/5"
                    : "border-border hover:border-primary/50 bg-muted/15"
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
              <div className="w-10 h-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center mx-auto mb-2.5">
                {uploading ? (
                  <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" />
                ) : (
                  <Upload className="w-5 h-5" aria-hidden="true" />
                )}
              </div>
              <p className="text-sm font-semibold text-foreground">
                {isReindexing
                  ? "Uploads paused during re-indexing"
                  : uploading && uploadProgress
                    ? uploadProgress.totalBatches > 1
                      ? `Uploading batch ${uploadProgress.currentBatch} of ${uploadProgress.totalBatches} (${uploadProgress.completedFiles}/${uploadProgress.totalFiles} files processed)…`
                      : `Uploading ${uploadProgress.totalFiles} file(s) & enqueueing ingestion jobs…`
                    : uploading
                      ? "Uploading & enqueueing ingestion jobs…"
                      : "Drop files here or click to upload"}
              </p>
              <p className="text-xs text-muted-foreground mt-1">
                Bulk uploads supported (auto-batched, 50 MB max per file): PDF, DOCX, TXT, MD,
                CSV, XLSX, PPTX, HTML, JSON, PNG, JPG.{" "}
                <span className="text-gold font-medium">
                  Legacy .doc is unsupported in v1.
                </span>
              </p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={uploading || isReindexing}
                onClick={() => fileInputRef.current?.click()}
                className="mt-3 rounded-xl h-8 text-xs cursor-pointer"
              >
                Select Files
              </Button>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => onMetadataTagsChange((prev) => [...prev, { key: "", value: "" }])}
                  className="h-7 px-2.5 text-xs rounded-lg cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5 mr-1" aria-hidden="true" />
                  Add Metadata Tag
                </Button>
                {metadataTags.map((tag, idx) => (
                  <div
                    key={idx}
                    className="inline-flex items-center gap-1 rounded-lg border border-border bg-background px-1.5 py-0.5"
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
                      className="w-24 text-[11px] bg-transparent focus:outline-none px-1"
                    />
                    <span className="text-muted-foreground text-xs">:</span>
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
                      className="w-24 text-[11px] bg-transparent focus:outline-none px-1"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        onMetadataTagsChange((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="text-muted-foreground hover:text-destructive cursor-pointer"
                      aria-label="Remove metadata tag"
                    >
                      <X className="w-3 h-3" aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>

              <label className="inline-flex items-center gap-2 text-xs text-muted-foreground cursor-pointer select-none">
                <Switch
                  checked={replaceDuplicates}
                  onCheckedChange={onReplaceDuplicatesChange}
                  size="sm"
                />
                <span>Replace SHA-256 duplicates</span>
              </label>
            </div>

            {uploadFeedback && (
              <StatusBanner variant={uploadFeedback.type}>{uploadFeedback.message}</StatusBanner>
            )}
          </CardContent>
        </Card>
      )}

      <Card className="rounded-2xl border-border/80 bg-card shadow-xs">
        <CardHeader className="pb-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <CardTitle className="text-sm font-semibold">Indexed Documents</CardTitle>
            <CardDescription className="text-xs">
              Stored privately in Supabase Storage. Progress updates automatically while the
              bounded worker processes jobs.
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            <div className="relative w-52">
              <Search
                className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2"
                aria-hidden="true"
              />
              <Input
                value={docSearch}
                onChange={(e) => onDocSearchChange(e.target.value)}
                aria-label="Filter uploaded filenames"
                placeholder="Filter filenames…"
                className="pl-8 h-8 rounded-xl text-xs"
              />
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label="Refresh document list"
              onClick={() => void onRefreshDocuments()}
              className="h-8 rounded-xl text-xs cursor-pointer"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${loadingDocs ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
            </Button>
          </div>
        </CardHeader>

        <CardContent className="p-0">
          {filteredDocuments.length === 0 ? (
            <div className="py-12 text-center text-xs text-muted-foreground px-4">
              {documents.length === 0
                ? "No documents uploaded to this Knowledge Base yet."
                : "No documents match your filter."}
            </div>
          ) : (
            <div className="divide-y divide-border/70 border-t border-border/70">
              {filteredDocuments.map((doc) => {
                const warnings = doc.warnings || doc.metadata?.warnings || [];
                const isProcessing = IN_PROGRESS_STATUSES.has(doc.status);
                const isWarnOpen = expandedWarningDocId === doc.id;

                return (
                  <div key={doc.id} className="p-3.5 sm:px-5 space-y-2">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <FileText className="w-4 h-4 text-primary shrink-0" aria-hidden="true" />
                          <span className="text-sm font-medium text-foreground truncate">
                            {doc.filename}
                          </span>
                          <DocumentStatusBadge status={doc.status} progress={doc.progress} />
                          {warnings.length > 0 && (
                            <button
                              type="button"
                              aria-expanded={isWarnOpen}
                              onClick={() => onToggleWarningDocId(isWarnOpen ? null : doc.id)}
                              className="inline-flex items-center gap-1 rounded-full bg-gold-soft text-gold border border-gold/30 px-2 py-0.5 text-[10px] font-medium cursor-pointer"
                            >
                              <AlertTriangle className="w-3 h-3" aria-hidden="true" />
                              {warnings.length} warning{warnings.length > 1 ? "s" : ""}
                            </button>
                          )}
                        </div>

                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
                          <span>{formatDocBytes(doc.file_size_bytes)}</span>
                          <span>{doc.chunk_count.toLocaleString()} chunks</span>
                          <span>{doc.token_count.toLocaleString()} tokens</span>
                          <span>Updated {new Date(doc.updated_at).toLocaleString()}</span>
                        </div>

                        {isProcessing && (
                          <div className="mt-2 max-w-xs h-1.5 rounded-full bg-muted overflow-hidden">
                            <div
                              className="h-full bg-primary transition-[width] duration-300"
                              style={{ width: `${Math.max(8, doc.progress)}%` }}
                            />
                          </div>
                        )}

                        {doc.error_message && (
                          <p className="mt-1.5 text-xs text-destructive bg-destructive-soft border border-destructive/30 rounded-lg px-2.5 py-1.5">
                            {doc.error_message}
                          </p>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0 self-end sm:self-center">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => onPreviewDoc(doc)}
                          className="h-8 px-2.5 text-xs rounded-lg cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5 mr-1" aria-hidden="true" />
                          Preview
                        </Button>
                        {doc.status === "ready" && (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => onInspectChunks(doc.id)}
                            className="h-8 px-2.5 text-xs rounded-lg cursor-pointer"
                          >
                            <Layers className="w-3.5 h-3.5 mr-1" aria-hidden="true" />
                            Chunks
                          </Button>
                        )}
                        {canEdit && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={isReindexing}
                            onClick={() => onDeleteDoc(doc)}
                            className="h-8 px-2 text-muted-foreground hover:text-destructive hover:bg-destructive/10 rounded-lg cursor-pointer"
                            aria-label={`Delete ${doc.filename}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          </Button>
                        )}
                      </div>
                    </div>

                    {isWarnOpen && warnings.length > 0 && (
                      <div className="rounded-xl border border-gold/30 bg-gold-soft p-3 space-y-1 text-xs text-foreground">
                        <p className="font-semibold text-gold">Ingestion Warnings:</p>
                        <ul className="list-disc pl-4 space-y-0.5 text-muted-foreground">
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
          )}
        </CardContent>
      </Card>
    </div>
  );
}
