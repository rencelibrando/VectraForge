"use client";

import { useState } from "react";
import { Check, Copy, Eye, FileSearch, Layers } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  formatCitationLocation,
  formatSimilarityPercent,
  retrievedChunkToCitation,
} from "@/lib/citation-utils";
import type { CitationItem, RetrievedChunk } from "@/types/rag-contracts";

interface RetrievalResultsViewProps {
  query: string;
  chunks: RetrievedChunk[];
  latencyMs: number | null;
  reranker: string | null;
  indexVersion: number | null;
  abstained: boolean;
  onPreviewDocument: (citation: CitationItem) => void;
}

export function RetrievalResultsView({
  query,
  chunks,
  latencyMs,
  reranker,
  indexVersion,
  abstained,
  onPreviewDocument,
}: RetrievalResultsViewProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);

  if (!query) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center space-y-2.5 p-8 text-center">
        <div className="flex size-10 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground">
          <FileSearch className="size-5" aria-hidden="true" />
        </div>
        <h3 className="text-sm font-semibold text-foreground">
          Retrieval-Only Inspector
        </h3>
        <p className="max-w-md text-xs leading-relaxed text-muted-foreground">
          Debug raw hybrid vector similarity, full-text rank, RRF fusion, and
          reranker scores against your active index version without spending LLM
          generation tokens.
        </p>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/20 px-4 py-2.5 sm:px-6">
        <div className="min-w-0 space-y-0.5">
          <p className="truncate text-xs font-semibold text-foreground">
            Results for &ldquo;{query}&rdquo;
          </p>
          <p className="font-mono text-[11px] text-muted-foreground tabular-nums">
            {chunks.length} {chunks.length === 1 ? "chunk" : "chunks"} matched
            {indexVersion ? ` · index v${indexVersion}` : ""}
            {reranker ? ` · reranker: ${reranker}` : ""}
            {latencyMs !== null ? ` · ${latencyMs}ms` : ""}
          </p>
        </div>
        {abstained ? (
          <Badge variant="warning" className="text-[11px]">
            Blocked by input guardrail
          </Badge>
        ) : null}
      </div>

      <div className="custom-scrollbar flex-1 overflow-y-auto">
        {chunks.length === 0 ? (
          <div className="px-6 py-12 text-center text-xs text-muted-foreground">
            No chunks met the Knowledge Base similarity threshold and metadata
            filter.
          </div>
        ) : (
          <div className="divide-y divide-border">
            {chunks.map((chunk, idx) => {
              const loc = formatCitationLocation({ metadata: chunk.metadata });
              return (
                <article
                  key={chunk.chunk_id}
                  className="space-y-2.5 px-4 py-4 transition-colors hover:bg-muted/20 sm:px-6"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <Badge
                        variant="secondary"
                        className="font-mono text-[10px] tabular-nums"
                      >
                        #{idx + 1}
                      </Badge>
                      <span className="truncate text-xs font-semibold text-foreground">
                        {chunk.filename}
                      </span>
                      {loc ? (
                        <Badge variant="outline" className="text-[10px]">
                          {loc}
                        </Badge>
                      ) : null}
                      <Badge
                        variant="outline"
                        className="font-mono text-[10px] tabular-nums"
                      >
                        <Layers className="size-2.5" aria-hidden="true" />
                        chunk {chunk.chunk_index}
                      </Badge>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(chunk.content);
                            setCopiedId(chunk.chunk_id);
                            setTimeout(() => setCopiedId(null), 1500);
                          } catch {}
                        }}
                      >
                        {copiedId === chunk.chunk_id ? (
                          <>
                            <Check
                              className="size-3 text-green"
                              aria-hidden="true"
                            />
                            Copied
                          </>
                        ) : (
                          <>
                            <Copy className="size-3" aria-hidden="true" />
                            Copy
                          </>
                        )}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        onClick={() =>
                          onPreviewDocument(retrievedChunkToCitation(chunk))
                        }
                      >
                        <Eye className="size-3" aria-hidden="true" />
                        Preview
                      </Button>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] tabular-nums">
                    <Badge variant="info">
                      vec: {formatSimilarityPercent(chunk.vector_similarity)}
                    </Badge>
                    <Badge variant="outline">
                      fts: {chunk.fts_rank.toFixed(4)}
                    </Badge>
                    <Badge variant="outline">
                      rrf: {chunk.rrf_score.toFixed(4)}
                    </Badge>
                    {chunk.rerank_score !== null &&
                    chunk.rerank_score !== undefined ? (
                      <Badge variant="success">
                        rerank: {chunk.rerank_score.toFixed(4)}
                      </Badge>
                    ) : null}
                  </div>

                  <p className="text-xs leading-relaxed whitespace-pre-wrap text-foreground sm:text-[13px]">
                    {chunk.content}
                  </p>

                  {chunk.metadata && Object.keys(chunk.metadata).length > 0 ? (
                    <details className="text-[11px] text-muted-foreground">
                      <summary className="cursor-pointer select-none hover:text-foreground">
                        Chunk metadata
                      </summary>
                      <pre className="mt-1.5 overflow-x-auto rounded-md border border-border bg-muted/40 p-2 font-mono text-[10px]">
                        {JSON.stringify(chunk.metadata, null, 2)}
                      </pre>
                    </details>
                  ) : null}
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
