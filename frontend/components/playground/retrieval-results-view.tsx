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
      <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-2.5">
        <div className="w-11 h-11 rounded-2xl bg-primary/10 text-primary flex items-center justify-center">
          <FileSearch className="w-5 h-5" />
        </div>
        <h3 className="text-sm font-semibold text-foreground">Retrieval-Only Inspector</h3>
        <p className="text-xs text-muted-foreground max-w-md">
          Debug raw hybrid vector similarity, full-text rank, RRF fusion, and reranker scores
          against your active index version without spending LLM generation tokens.
        </p>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto custom-scrollbar p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-border/70">
        <div className="space-y-0.5 min-w-0">
          <p className="text-xs font-semibold text-foreground truncate">
            Results for &ldquo;{query}&rdquo;
          </p>
          <p className="text-[11px] text-muted-foreground">
            {chunks.length} {chunks.length === 1 ? "chunk" : "chunks"} matched
            {indexVersion ? ` · index v${indexVersion}` : ""}
            {reranker ? ` · reranker: ${reranker}` : ""}
            {latencyMs !== null ? ` · ${latencyMs}ms` : ""}
          </p>
        </div>
        {abstained && (
          <Badge
            variant="outline"
            className="bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30 text-[11px]"
          >
            Blocked by input guardrail
          </Badge>
        )}
      </div>

      {chunks.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border p-8 text-center text-xs text-muted-foreground">
          No chunks met the Knowledge Base similarity threshold and metadata filter.
        </div>
      ) : (
        <div className="space-y-3">
          {chunks.map((chunk, idx) => {
            const loc = formatCitationLocation({ metadata: chunk.metadata });
            return (
              <div
                key={chunk.chunk_id}
                className="rounded-xl border border-border/80 bg-card p-3.5 space-y-2.5 shadow-2xs"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex items-center gap-2 flex-wrap min-w-0">
                    <Badge variant="secondary" className="font-mono text-[10px]">
                      #{idx + 1}
                    </Badge>
                    <span className="text-xs font-semibold text-foreground truncate">
                      {chunk.filename}
                    </span>
                    {loc && (
                      <Badge variant="outline" className="text-[10px]">
                        {loc}
                      </Badge>
                    )}
                    <Badge variant="outline" className="text-[10px] font-mono">
                      <Layers className="w-2.5 h-2.5 mr-1" />
                      chunk {chunk.chunk_index}
                    </Badge>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(chunk.content);
                          setCopiedId(chunk.chunk_id);
                          setTimeout(() => setCopiedId(null), 1500);
                        } catch {}
                      }}
                      className="h-7 px-2 text-[11px] cursor-pointer"
                    >
                      {copiedId === chunk.chunk_id ? (
                        <>
                          <Check className="w-3 h-3 mr-1 text-emerald-500" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3 mr-1" />
                          Copy
                        </>
                      )}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => onPreviewDocument(retrievedChunkToCitation(chunk))}
                      className="h-7 px-2.5 text-[11px] rounded-lg cursor-pointer"
                    >
                      <Eye className="w-3 h-3 mr-1" />
                      Preview
                    </Button>
                  </div>
                </div>

                {/* Hybrid Scoring Strip */}
                <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
                  <Badge
                    variant="secondary"
                    className="bg-blue-500/10 text-blue-700 dark:text-blue-300 border border-blue-500/20"
                  >
                    vec: {formatSimilarityPercent(chunk.vector_similarity)}
                  </Badge>
                  <Badge variant="outline">fts: {chunk.fts_rank.toFixed(4)}</Badge>
                  <Badge variant="outline">rrf: {chunk.rrf_score.toFixed(4)}</Badge>
                  {chunk.rerank_score !== null && chunk.rerank_score !== undefined && (
                    <Badge
                      variant="secondary"
                      className="bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20"
                    >
                      rerank: {chunk.rerank_score.toFixed(4)}
                    </Badge>
                  )}
                </div>

                <p className="text-xs sm:text-[13px] text-foreground whitespace-pre-wrap leading-relaxed">
                  {chunk.content}
                </p>

                {chunk.metadata && Object.keys(chunk.metadata).length > 0 && (
                  <details className="text-[11px] text-muted-foreground">
                    <summary className="cursor-pointer hover:text-foreground select-none">
                      Chunk metadata
                    </summary>
                    <pre className="mt-1.5 rounded-lg bg-muted/40 border border-border/60 p-2 overflow-x-auto text-[10px] font-mono">
                      {JSON.stringify(chunk.metadata, null, 2)}
                    </pre>
                  </details>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
