"use client";

import React from "react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Loader2,
  Search,
} from "lucide-react";
import { formatSimilarityPercent } from "@/lib/citation-utils";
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
import { SelectField } from "@/components/ui/select";
import type { DocumentChunk, KBDocument, RetrievedChunk } from "@/types/rag-contracts";

interface KbChunkInspectorTabProps {
  activeIndexVersion: number;
  documents: KBDocument[];
  inspectDocId: string;
  onSelectDocId: (docId: string) => void;
  chunkSearch: string;
  onChunkSearchChange: (val: string) => void;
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

/**
 * Chunk Inspector & Live Test Retrieval tab for inspecting hybrid search
 * rankings and paginated indexed chunks.
 */
export function KbChunkInspectorTab({
  activeIndexVersion,
  documents,
  inspectDocId,
  onSelectDocId,
  chunkSearch,
  onChunkSearchChange,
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
  const documentOptions =
    documents.length === 0
      ? [{ value: "", label: "No documents available" }]
      : documents.map((d) => ({
          value: d.id,
          label: `${d.filename} (${d.chunk_count} chunks)`,
        }));

  return (
    <div className="space-y-4">
      <Card className="rounded-2xl border-border/80 bg-card shadow-xs">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-semibold">Live Test Retrieval</CardTitle>
          <CardDescription className="text-xs">
            Run an instant hybrid search query against index v{activeIndexVersion} to verify chunk
            ranking and reranker scores.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <form onSubmit={onRunTestRetrieval} className="flex flex-wrap items-center gap-2">
            <Input
              value={testRetrievalQuery}
              onChange={(e) => onTestRetrievalQueryChange(e.target.value)}
              aria-label="Test retrieval query"
              placeholder="Enter a test query to score top chunks…"
              className="rounded-xl h-9 text-xs flex-1 min-w-[200px]"
            />
            <Button
              type="submit"
              size="sm"
              disabled={testRetrievalBusy || !testRetrievalQuery.trim()}
              className="rounded-xl h-9 px-3.5 text-xs cursor-pointer"
            >
              {testRetrievalBusy ? (
                <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" aria-hidden="true" />
              ) : (
                <Search className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
              )}
              Test Retrieval
            </Button>
            {testRetrievalResults !== null && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={onClearTestRetrieval}
                className="rounded-xl h-9 px-2.5 text-xs cursor-pointer"
              >
                Clear
              </Button>
            )}
          </form>

          {testRetrievalError && (
            <p role="alert" className="text-xs text-destructive">
              {testRetrievalError}
            </p>
          )}

          {testRetrievalResults !== null && (
            <div className="space-y-2">
              {testRetrievalMeta && (
                <p className="text-[11px] text-muted-foreground font-mono">
                  {testRetrievalResults.length} matches &middot; v
                  {testRetrievalMeta.index_version} &middot; reranker={testRetrievalMeta.reranker}{" "}
                  &middot; {testRetrievalMeta.latency_ms}ms
                </p>
              )}
              {testRetrievalResults.length === 0 ? (
                <p className="text-xs text-muted-foreground rounded-xl border border-dashed border-border p-3 text-center">
                  No chunks matched the current min_similarity threshold.
                </p>
              ) : (
                <div className="space-y-2">
                  {testRetrievalResults.map((hit, idx) => (
                    <div
                      key={hit.chunk_id}
                      className="rounded-xl border border-border/80 bg-muted/20 p-3 space-y-1.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                        <span className="font-semibold text-foreground">
                          #{idx + 1} &middot; {hit.filename} (chunk {hit.chunk_index})
                        </span>
                        <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                          <Badge variant="secondary">
                            vec {formatSimilarityPercent(hit.vector_similarity)}
                          </Badge>
                          <Badge variant="outline">fts {hit.fts_rank.toFixed(3)}</Badge>
                          <Badge variant="outline">rrf {hit.rrf_score.toFixed(4)}</Badge>
                          {hit.rerank_score !== null && hit.rerank_score !== undefined && (
                            <Badge variant="secondary">
                              rerank {hit.rerank_score.toFixed(3)}
                            </Badge>
                          )}
                        </div>
                      </div>
                      <p className="text-xs text-muted-foreground whitespace-pre-wrap leading-relaxed">
                        {hit.content}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <Card className="rounded-2xl border-border/80 bg-card shadow-xs">
        <CardHeader className="pb-3">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div>
              <CardTitle className="text-sm font-semibold">
                Chunk Inspector (Active Index v{activeIndexVersion})
              </CardTitle>
              <CardDescription className="text-xs">
                Browse token-budgeted chunks, structural citations (page, section, sheet, slide),
                and custom JSON metadata.
              </CardDescription>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="w-56">
                <SelectField
                  ariaLabel="Select document to inspect"
                  size="sm"
                  value={inspectDocId}
                  onValueChange={onSelectDocId}
                  options={documentOptions}
                />
              </div>

              <div className="relative w-52">
                <Search
                  className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2"
                  aria-hidden="true"
                />
                <Input
                  value={chunkSearch}
                  onChange={(e) => onChunkSearchChange(e.target.value)}
                  aria-label="Search chunk text"
                  placeholder="Search chunk text…"
                  className="pl-8 h-9 rounded-xl text-xs"
                />
              </div>
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-3">
          {loadingChunks ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="w-4 h-4 animate-spin text-primary" aria-hidden="true" />
              Loading chunks…
            </div>
          ) : chunks.length === 0 ? (
            <div className="py-10 text-center text-xs text-muted-foreground border border-dashed border-border rounded-xl">
              {inspectDocId
                ? "No chunks found for this document and filter."
                : "Upload and index a document first to inspect its chunks."}
            </div>
          ) : (
            <div className="space-y-3">
              {chunks.map((chunk) => {
                const meta = chunk.metadata || {};
                const pageNum = meta.page_number;
                const heading = meta.section_heading;
                const sheetName = meta.sheet_name;
                const slideNum = meta.slide_number;
                const rowRange = meta.row_range;

                return (
                  <div
                    key={chunk.chunk_id}
                    className="rounded-xl border border-border/80 bg-muted/15 p-3.5 space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant="outline" className="font-mono text-[10px]">
                          Chunk #{chunk.chunk_index}
                        </Badge>
                        <Badge variant="secondary" className="text-[10px]">
                          {chunk.token_count} tokens
                        </Badge>
                        {pageNum !== undefined && (
                          <Badge variant="secondary" className="text-[10px] bg-primary/10 text-primary">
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

                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => void onCopyChunk(chunk.chunk_id, chunk.content)}
                        className="h-7 px-2 text-[11px] cursor-pointer"
                      >
                        {copiedChunkId === chunk.chunk_id ? (
                          <>
                            <Check className="w-3 h-3 mr-1 text-green" aria-hidden="true" />
                            Copied
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3 mr-1" aria-hidden="true" />
                            Copy
                          </>
                        )}
                      </Button>
                    </div>

                    <p className="text-xs sm:text-[13px] text-foreground whitespace-pre-wrap leading-relaxed">
                      {chunk.content}
                    </p>

                    <details className="text-[11px] text-muted-foreground">
                      <summary className="cursor-pointer hover:text-foreground select-none">
                        Raw metadata JSON
                      </summary>
                      <pre className="mt-1.5 rounded-lg bg-background border border-border/60 p-2 overflow-x-auto text-[11px] font-mono">
                        {JSON.stringify(meta, null, 2)}
                      </pre>
                    </details>
                  </div>
                );
              })}

              <div className="flex items-center justify-between pt-2">
                <p className="text-xs text-muted-foreground">
                  Showing page {chunkPage} of {totalChunkPages} ({chunkTotal.toLocaleString()}{" "}
                  chunks)
                </p>
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={chunkPage <= 1}
                    onClick={() => onPageChange(Math.max(1, chunkPage - 1))}
                    className="h-8 px-2.5 text-xs rounded-lg cursor-pointer"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
                    Prev
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={chunkPage >= totalChunkPages}
                    onClick={() => onPageChange(Math.min(totalChunkPages, chunkPage + 1))}
                    className="h-8 px-2.5 text-xs rounded-lg cursor-pointer"
                  >
                    Next
                    <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                  </Button>
                </div>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
