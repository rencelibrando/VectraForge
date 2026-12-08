"use client";

import React, { useState } from "react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Loader2,
  Pencil,
  Search,
} from "lucide-react";
import { DataTableShell, FilterToolbar } from "@/components/layout/page-shell";
import { formatSimilarityPercent } from "@/lib/citation-utils";
import { formatChunkRoleLabel } from "@/lib/chunking-config";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import type {
  ChunkPatchRequest,
  ChunkRole,
  DocumentChunk,
  KBDocument,
  RetrievedChunk,
} from "@/types/rag-contracts";

const CHUNK_ROLE_OPTIONS: Array<{ value: "" | ChunkRole; label: string }> = [
  { value: "", label: "All Chunk Roles" },
  { value: "standard", label: "Standard" },
  { value: "parent", label: "Parent Context" },
  { value: "child", label: "Child Vector" },
];

interface KbChunkInspectorTabProps {
  activeIndexVersion: number;
  canEdit: boolean;
  patchingChunkId: string | null;
  onPatchChunk: (docId: string, chunkId: string, patch: ChunkPatchRequest) => Promise<void>;
  documents: KBDocument[];
  inspectDocId: string;
  onSelectDocId: (docId: string) => void;
  chunkSearch: string;
  onChunkSearchChange: (val: string) => void;
  chunkRoleFilter: "" | ChunkRole;
  onChunkRoleFilterChange: (role: "" | ChunkRole) => void;
  loadingChunks: boolean;
  chunks: DocumentChunk[];
  copiedChunkId: string | null;
  onCopyChunk: (chunkId: string, content: string) => Promise<void>;
  chunkPage: number;
  totalChunkPages: number;
  chunkTotal: number;
  onPageChange: (nextPage: number) => void;
  testRetrievalQuery: string;
  onTestRetrievalQueryChange: (val: string) => void;
  testRetrievalBusy: boolean;
  testRetrievalResults: RetrievedChunk[] | null;
  testRetrievalMeta: {
    latency_ms: number;
    reranker: string;
    index_version: number;
  } | null;
  testRetrievalError: string | null;
  onRunTestRetrieval: (e: React.FormEvent) => Promise<void>;
  onClearTestRetrieval: () => void;
}

function ChunkOverrideEditor({
  chunk,
  patching,
  onSave,
  onClose,
}: {
  chunk: DocumentChunk;
  patching: boolean;
  onSave: (docId: string, chunkId: string, patch: ChunkPatchRequest) => Promise<void>;
  onClose: () => void;
}) {
  const [note, setNote] = useState(chunk.override_note || "");
  const [content, setContent] = useState(chunk.content);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    const trimmedContent = content.trim();
    if (!trimmedContent) {
      setErrorMsg("Chunk content cannot be empty.");
      return;
    }
    const patch: ChunkPatchRequest = {
      override_note: note.trim() ? note.trim() : null,
    };
    if (trimmedContent !== chunk.content.trim()) {
      patch.content = trimmedContent;
    }
    try {
      await onSave(chunk.document_id, chunk.chunk_id, patch);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to update chunk.");
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-2.5 border-y border-border bg-muted/20 px-3 py-3"
    >
      {errorMsg && (
        <p className="rounded-md border border-destructive/30 bg-destructive-soft px-2.5 py-1.5 text-xs text-destructive">
          {errorMsg}
        </p>
      )}
      <div className="space-y-1">
        <Label htmlFor={`note-${chunk.chunk_id}`} className="text-[11px] font-medium">
          Override Note (max 500 chars)
        </Label>
        <Input
          id={`note-${chunk.chunk_id}`}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={500}
          placeholder="Document why this chunk was disabled or edited…"
        />
      </div>
      <div className="space-y-1">
        <Label htmlFor={`content-${chunk.chunk_id}`} className="text-[11px] font-medium">
          Chunk Content (editing triggers automatic re-embedding)
        </Label>
        <Textarea
          id={`content-${chunk.chunk_id}`}
          value={content}
          onChange={(e) => setContent(e.target.value)}
          rows={4}
          className="font-mono text-xs leading-relaxed"
        />
      </div>
      <div className="flex items-center justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={patching}
          onClick={onClose}
          className="cursor-pointer"
        >
          Cancel
        </Button>
        <Button type="submit" size="xs" disabled={patching} className="cursor-pointer">
          {patching ? (
            <>
              <Loader2 className="animate-spin" aria-hidden="true" />
              Saving…
            </>
          ) : content.trim() !== chunk.content.trim() ? (
            "Save & Re-embed"
          ) : (
            "Save Note"
          )}
        </Button>
      </div>
    </form>
  );
}

/**
 * Chunk Inspector & Live Test Retrieval tab for inspecting hybrid search
 * rankings and paginated indexed chunks.
 */
export function KbChunkInspectorTab({
  activeIndexVersion,
  canEdit,
  patchingChunkId,
  onPatchChunk,
  documents,
  inspectDocId,
  onSelectDocId,
  chunkSearch,
  onChunkSearchChange,
  chunkRoleFilter,
  onChunkRoleFilterChange,
  loadingChunks,
  chunks,
  copiedChunkId,
  onCopyChunk,
  chunkPage,
  totalChunkPages,
  chunkTotal,
  onPageChange,
  testRetrievalQuery,
  onTestRetrievalQueryChange,
  testRetrievalBusy,
  testRetrievalResults,
  testRetrievalMeta,
  testRetrievalError,
  onRunTestRetrieval,
  onClearTestRetrieval,
}: KbChunkInspectorTabProps) {
  const [editingChunkId, setEditingChunkId] = useState<string | null>(null);

  const documentOptions =
    documents.length === 0
      ? [{ value: "", label: "No documents available" }]
      : documents.map((d) => ({
          value: d.id,
          label: `${d.filename} (${d.chunk_count} chunks)`,
        }));

  return (
    <div className="space-y-4">
      <DataTableShell
        header={
          <div className="flex w-full flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <h2 className="text-xs font-semibold text-foreground">
                Live Test Retrieval (Index v{activeIndexVersion})
              </h2>
              <p className="text-[11px] text-muted-foreground">
                Score top chunks via hybrid search and inspect vector, lexical, RRF, and rerank
                scores.
              </p>
            </div>
            {testRetrievalMeta && testRetrievalResults !== null && (
              <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
                {testRetrievalResults.length} matches &middot; v{testRetrievalMeta.index_version}{" "}
                &middot; reranker={testRetrievalMeta.reranker} &middot;{" "}
                {testRetrievalMeta.latency_ms}ms
              </span>
            )}
          </div>
        }
      >
        <div className="p-4">
          <form onSubmit={onRunTestRetrieval} className="flex flex-wrap items-center gap-2">
            <Input
              value={testRetrievalQuery}
              onChange={(e) => onTestRetrievalQueryChange(e.target.value)}
              aria-label="Test retrieval query"
              placeholder="Enter a test query to score top chunks…"
              className="min-w-[200px] flex-1"
            />
            <Button
              type="submit"
              size="sm"
              disabled={testRetrievalBusy || !testRetrievalQuery.trim()}
              className="cursor-pointer"
            >
              {testRetrievalBusy ? (
                <Loader2 className="animate-spin" aria-hidden="true" />
              ) : (
                <Search aria-hidden="true" />
              )}
              Test Retrieval
            </Button>
            {testRetrievalResults !== null && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={onClearTestRetrieval}
                className="cursor-pointer"
              >
                Clear
              </Button>
            )}
          </form>

          {testRetrievalError && (
            <p role="alert" className="mt-2 text-xs text-destructive">
              {testRetrievalError}
            </p>
          )}
        </div>

        {testRetrievalResults !== null && (
          <div className="border-t border-border">
            {testRetrievalResults.length === 0 ? (
              <p className="px-4 py-6 text-center text-xs text-muted-foreground">
                No chunks matched the current min_similarity threshold.
              </p>
            ) : (
              <div className="divide-y divide-border">
                {testRetrievalResults.map((hit, idx) => (
                  <div key={hit.chunk_id} className="space-y-1.5 px-4 py-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <span className="font-semibold text-foreground tabular-nums">
                        #{idx + 1} &middot; {hit.filename} (chunk {hit.chunk_index})
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] tabular-nums">
                        <Badge variant="secondary">
                          vec {formatSimilarityPercent(hit.vector_similarity)}
                        </Badge>
                        <Badge variant="outline">fts {hit.fts_rank.toFixed(3)}</Badge>
                        <Badge variant="outline">rrf {hit.rrf_score.toFixed(4)}</Badge>
                        {hit.rerank_score !== null && hit.rerank_score !== undefined && (
                          <Badge variant="info">rerank {hit.rerank_score.toFixed(3)}</Badge>
                        )}
                      </div>
                    </div>
                    <p className="text-xs leading-relaxed whitespace-pre-wrap text-muted-foreground">
                      {hit.content}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </DataTableShell>

      <FilterToolbar>
        <div className="flex flex-wrap items-center gap-2">
          <div className="w-60">
            <SelectField
              ariaLabel="Select document to inspect"
              size="sm"
              value={inspectDocId}
              onValueChange={onSelectDocId}
              options={documentOptions}
            />
          </div>

          <div className="w-40">
            <SelectField
              ariaLabel="Filter chunks by role"
              size="sm"
              value={chunkRoleFilter}
              onValueChange={(v) => onChunkRoleFilterChange((v || "") as "" | ChunkRole)}
              options={CHUNK_ROLE_OPTIONS}
            />
          </div>
        </div>

        <div className="relative w-full max-w-xs sm:w-56">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            value={chunkSearch}
            onChange={(e) => onChunkSearchChange(e.target.value)}
            aria-label="Search chunk text"
            placeholder="Search chunk text…"
            className="bg-card pl-8"
          />
        </div>
      </FilterToolbar>

      <DataTableShell
        header={
          <>
            <span className="text-xs font-semibold text-foreground">
              Chunk Inspector (Active Index v{activeIndexVersion})
            </span>
            <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
              {chunkTotal.toLocaleString()} chunks
            </span>
          </>
        }
        loading={loadingChunks}
        loadingState={
          <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
            <Loader2 className="size-4 animate-spin text-primary" aria-hidden="true" />
            Loading chunks…
          </div>
        }
        empty={!loadingChunks && chunks.length === 0}
        emptyState={
          <p className="text-xs text-muted-foreground">
            {inspectDocId
              ? "No chunks found for this document and filter."
              : "Upload and index a document first to inspect its chunks."}
          </p>
        }
        footer={
          chunks.length > 0 ? (
            <>
              <span className="tabular-nums">
                Page {chunkPage} of {totalChunkPages} ({chunkTotal.toLocaleString()} chunks)
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={chunkPage <= 1}
                  onClick={() => onPageChange(Math.max(1, chunkPage - 1))}
                  className="cursor-pointer"
                >
                  <ChevronLeft aria-hidden="true" />
                  Prev
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={chunkPage >= totalChunkPages}
                  onClick={() => onPageChange(Math.min(totalChunkPages, chunkPage + 1))}
                  className="cursor-pointer"
                >
                  Next
                  <ChevronRight aria-hidden="true" />
                </Button>
              </div>
            </>
          ) : undefined
        }
      >
        <div className="divide-y divide-border">
          {chunks.map((chunk) => {
            const meta = chunk.metadata || {};
            const pageNum = meta.page_number;
            const heading = meta.section_heading;
            const sheetName = meta.sheet_name;
            const slideNum = meta.slide_number;
            const rowRange = meta.row_range;
            const windowBefore =
              typeof meta.window_before === "string" ? meta.window_before : "";
            const windowAfter =
              typeof meta.window_after === "string" ? meta.window_after : "";
            const hasContextualEmbed =
              Boolean(chunk.embed_content) && chunk.embed_content !== chunk.content;
            const isDisabled = Boolean(chunk.is_disabled);
            const isPatching = patchingChunkId === chunk.chunk_id;
            const isEditingOverride = editingChunkId === chunk.chunk_id;

            return (
              <div
                key={chunk.chunk_id}
                className={`space-y-2.5 px-4 py-3.5 transition-colors ${
                  isDisabled ? "bg-muted/25 opacity-75" : "hover:bg-muted/20"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="outline" className="font-mono text-[10px] tabular-nums">
                      Chunk #{chunk.chunk_index}
                    </Badge>
                    {isDisabled && <Badge variant="destructive">Disabled in Retrieval</Badge>}
                    {chunk.chunk_role && (
                      <Badge
                        variant={chunk.chunk_role === "parent" ? "default" : "secondary"}
                        className="text-[10px]"
                      >
                        {formatChunkRoleLabel(chunk.chunk_role)}
                      </Badge>
                    )}
                    {chunk.parent_chunk_id && (
                      <Badge variant="outline" className="font-mono text-[10px]">
                        Parent: {chunk.parent_chunk_id.split("_").slice(-1)[0]}
                      </Badge>
                    )}
                    <Badge variant="secondary" className="text-[10px] tabular-nums">
                      {chunk.token_count} tokens
                    </Badge>
                    {pageNum !== undefined && (
                      <Badge variant="info" className="text-[10px]">
                        Page {String(pageNum)}
                      </Badge>
                    )}
                    {Boolean(heading) && (
                      <Badge variant="outline" className="text-[10px]">
                        {String(heading)}
                      </Badge>
                    )}
                    {Boolean(sheetName) && (
                      <Badge variant="secondary" className="text-[10px]">
                        Sheet: {String(sheetName)}
                      </Badge>
                    )}
                    {slideNum !== undefined && (
                      <Badge variant="secondary" className="text-[10px]">
                        Slide {String(slideNum)}
                      </Badge>
                    )}
                    {Boolean(rowRange) && (
                      <Badge variant="secondary" className="text-[10px]">
                        Rows {String(rowRange)}
                      </Badge>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    {canEdit && (
                      <div className="flex items-center gap-1.5">
                        <span className="text-[11px] text-muted-foreground">
                          {isDisabled ? "Disabled" : "Active"}
                        </span>
                        <Switch
                          size="sm"
                          aria-label={`Toggle chunk ${chunk.chunk_index} retrieval visibility`}
                          checked={!isDisabled}
                          disabled={isPatching}
                          onCheckedChange={(checked) =>
                            void onPatchChunk(chunk.document_id, chunk.chunk_id, {
                              is_disabled: !checked,
                            })
                          }
                        />
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          disabled={isPatching}
                          onClick={() =>
                            setEditingChunkId(isEditingOverride ? null : chunk.chunk_id)
                          }
                          className="cursor-pointer"
                        >
                          <Pencil aria-hidden="true" />
                          Override
                        </Button>
                      </div>
                    )}
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => void onCopyChunk(chunk.chunk_id, chunk.content)}
                      className="cursor-pointer"
                    >
                      {copiedChunkId === chunk.chunk_id ? (
                        <>
                          <Check className="text-green" aria-hidden="true" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy aria-hidden="true" />
                          Copy
                        </>
                      )}
                    </Button>
                  </div>
                </div>

                {chunk.override_note && (
                  <p className="rounded-md border border-gold/30 bg-gold-soft px-2.5 py-1.5 text-[11px] text-gold">
                    <span className="font-semibold">Override Note:</span> {chunk.override_note}
                  </p>
                )}

                {isEditingOverride && (
                  <ChunkOverrideEditor
                    key={`${chunk.chunk_id}:${chunk.override_note || ""}:${chunk.content.length}`}
                    chunk={chunk}
                    patching={isPatching}
                    onSave={onPatchChunk}
                    onClose={() => setEditingChunkId(null)}
                  />
                )}

                <p className="text-xs leading-relaxed whitespace-pre-wrap text-foreground sm:text-[13px]">
                  {chunk.content}
                </p>

                {(windowBefore || windowAfter) && (
                  <div className="space-y-1 border-l-2 border-border pl-3 text-[11px] text-muted-foreground">
                    {windowBefore && (
                      <p>
                        <span className="font-semibold text-foreground">Before:</span>{" "}
                        {windowBefore}
                      </p>
                    )}
                    {windowAfter && (
                      <p>
                        <span className="font-semibold text-foreground">After:</span>{" "}
                        {windowAfter}
                      </p>
                    )}
                  </div>
                )}

                <div className="flex flex-wrap items-start gap-4 text-[11px] text-muted-foreground">
                  {hasContextualEmbed && (
                    <details className="w-full">
                      <summary className="cursor-pointer select-none hover:text-foreground">
                        Indexed embed_content (contextualized)
                      </summary>
                      <pre className="mt-1.5 rounded-md border border-border bg-muted/20 p-2.5 font-mono text-[11px] whitespace-pre-wrap">
                        {chunk.embed_content}
                      </pre>
                    </details>
                  )}

                  <details className="w-full">
                    <summary className="cursor-pointer select-none hover:text-foreground">
                      Raw metadata JSON
                    </summary>
                    <pre className="mt-1.5 overflow-x-auto rounded-md border border-border bg-muted/20 p-2.5 font-mono text-[11px]">
                      {JSON.stringify(meta, null, 2)}
                    </pre>
                  </details>
                </div>
              </div>
            );
          })}
        </div>
      </DataTableShell>
    </div>
  );
}
