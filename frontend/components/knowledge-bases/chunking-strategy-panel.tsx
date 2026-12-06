"use client";

import React from "react";
import { Sparkles } from "lucide-react";
import { StatusBanner } from "@/components/layout/page-shell";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { CHUNKING_STRATEGY_OPTIONS } from "@/lib/chunking-config";
import type {
  ChunkingStrategy,
  KbChunkingConfig,
  LLMConnection,
} from "@/types/rag-contracts";

interface ChunkingStrategyPanelProps {
  strategy: ChunkingStrategy;
  onStrategyChange: (val: ChunkingStrategy) => void;
  chunkSize: number;
  onChunkSizeChange: (val: number) => void;
  chunkOverlap: number;
  onChunkOverlapChange: (val: number) => void;
  chunkingConfig: KbChunkingConfig;
  onChunkingConfigChange: (next: KbChunkingConfig) => void;
  chatConnections: LLMConnection[];
  modelMaxTokens: number;
  embeddingModelId: string;
  disabled: boolean;
}

/**
 * Interactive Chunking Studio panel exposing all 10 strategies (C1-C7, I3),
 * strategy-specific tuning controls, and composable contextual enrichment.
 */
export function ChunkingStrategyPanel({
  strategy,
  onStrategyChange,
  chunkSize,
  onChunkSizeChange,
  chunkOverlap,
  onChunkOverlapChange,
  chunkingConfig,
  onChunkingConfigChange,
  chatConnections,
  modelMaxTokens,
  embeddingModelId,
  disabled,
}: ChunkingStrategyPanelProps) {
  const selectedDescriptor =
    CHUNKING_STRATEGY_OPTIONS.find((opt) => opt.value === strategy) ||
    CHUNKING_STRATEGY_OPTIONS[0];

  const llmOptions = [
    { value: "", label: "Use KB Default Chat LLM" },
    ...chatConnections.map((c) => ({
      value: c.id,
      label: `${c.name} (${c.model_id})`,
    })),
  ];

  const effectiveIndexedSize =
    strategy === "parent_child" ? chunkingConfig.child_chunk_size : chunkSize;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="space-y-1.5 sm:col-span-1">
          <Label htmlFor="kb-idx-strategy" className="text-xs font-medium text-foreground">
            Strategy
          </Label>
          <SelectField
            id="kb-idx-strategy"
            size="sm"
            value={strategy}
            onValueChange={(v) => onStrategyChange(v as ChunkingStrategy)}
            disabled={disabled}
            options={CHUNKING_STRATEGY_OPTIONS.map((o) => ({
              value: o.value,
              label: o.label,
            }))}
          />
          <p className="text-[11px] text-muted-foreground leading-snug">
            {selectedDescriptor.desc}
          </p>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="kb-idx-size" className="text-xs font-medium text-foreground">
            {strategy === "parent_child" ? "Fallback Chunk Size" : "Chunk Size (tokens)"}
          </Label>
          <Input
            id="kb-idx-size"
            type="number"
            min={100}
            max={4000}
            value={chunkSize}
            onChange={(e) => onChunkSizeChange(Number(e.target.value) || 0)}
            onBlur={(e) => {
              const n = Number.parseInt(e.target.value, 10);
              onChunkSizeChange(Number.isNaN(n) ? 512 : Math.max(100, Math.min(4000, n)));
            }}
            disabled={disabled}
            className="rounded-xl h-8 text-xs"
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="kb-idx-overlap" className="text-xs font-medium text-foreground">
            {strategy === "parent_child" ? "Fallback Overlap" : "Overlap (tokens)"}
          </Label>
          <Input
            id="kb-idx-overlap"
            type="number"
            min={0}
            max={Math.floor(chunkSize / 2)}
            value={chunkOverlap}
            onChange={(e) => onChunkOverlapChange(Number(e.target.value) || 0)}
            onBlur={(e) => {
              const n = Number.parseInt(e.target.value, 10);
              onChunkOverlapChange(
                Number.isNaN(n) ? 64 : Math.max(0, Math.min(Math.floor(chunkSize / 2), n))
              );
            }}
            disabled={disabled}
            className="rounded-xl h-8 text-xs"
          />
        </div>
      </div>

      {strategy === "parent_child" && (
        <div className="rounded-xl border border-border/70 bg-muted/20 p-3.5 space-y-3">
          <p className="text-xs font-semibold text-foreground">
            Parent-Child Hierarchy Parameters
          </p>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="space-y-1">
              <Label htmlFor="kb-pc-parent-size" className="text-[11px] text-muted-foreground">
                Parent Size (tok)
              </Label>
              <Input
                id="kb-pc-parent-size"
                type="number"
                min={300}
                max={4000}
                disabled={disabled}
                value={chunkingConfig.parent_chunk_size}
                onChange={(e) =>
                  onChunkingConfigChange({
                    ...chunkingConfig,
                    parent_chunk_size: Number(e.target.value) || 1000,
                  })
                }
                className="h-8 rounded-lg text-xs"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="kb-pc-parent-ov" className="text-[11px] text-muted-foreground">
                Parent Overlap
              </Label>
              <Input
                id="kb-pc-parent-ov"
                type="number"
                min={0}
                max={1000}
                disabled={disabled}
                value={chunkingConfig.parent_chunk_overlap}
                onChange={(e) =>
                  onChunkingConfigChange({
                    ...chunkingConfig,
                    parent_chunk_overlap: Math.max(0, Number(e.target.value) || 0),
                  })
                }
                className="h-8 rounded-lg text-xs"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="kb-pc-child-size" className="text-[11px] text-muted-foreground">
                Child Size (tok)
              </Label>
              <Input
                id="kb-pc-child-size"
                type="number"
                min={64}
                max={512}
                disabled={disabled}
                value={chunkingConfig.child_chunk_size}
                onChange={(e) =>
                  onChunkingConfigChange({
                    ...chunkingConfig,
                    child_chunk_size: Number(e.target.value) || 200,
                  })
                }
                className="h-8 rounded-lg text-xs"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="kb-pc-child-ov" className="text-[11px] text-muted-foreground">
                Child Overlap
              </Label>
              <Input
                id="kb-pc-child-ov"
                type="number"
                min={0}
                max={256}
                disabled={disabled}
                value={chunkingConfig.child_chunk_overlap}
                onChange={(e) =>
                  onChunkingConfigChange({
                    ...chunkingConfig,
                    child_chunk_overlap: Math.max(0, Number(e.target.value) || 0),
                  })
                }
                className="h-8 rounded-lg text-xs"
              />
            </div>
          </div>
        </div>
      )}

      {strategy === "sentence_window" && (
        <div className="rounded-xl border border-border/70 bg-muted/20 p-3.5 space-y-3">
          <p className="text-xs font-semibold text-foreground">
            Sentence Window Parameters
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="kb-sw-core" className="text-[11px] text-muted-foreground">
                Core Sentences per Chunk (1-5)
              </Label>
              <Input
                id="kb-sw-core"
                type="number"
                min={1}
                max={5}
                disabled={disabled}
                value={chunkingConfig.window_sentences_core}
                onChange={(e) =>
                  onChunkingConfigChange({
                    ...chunkingConfig,
                    window_sentences_core: Math.max(1, Math.min(5, Number(e.target.value) || 2)),
                  })
                }
                className="h-8 rounded-lg text-xs"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="kb-sw-radius" className="text-[11px] text-muted-foreground">
                Context Window Radius (+/- sentences, 1-8)
              </Label>
              <Input
                id="kb-sw-radius"
                type="number"
                min={1}
                max={8}
                disabled={disabled}
                value={chunkingConfig.window_radius}
                onChange={(e) =>
                  onChunkingConfigChange({
                    ...chunkingConfig,
                    window_radius: Math.max(1, Math.min(8, Number(e.target.value) || 3)),
                  })
                }
                className="h-8 rounded-lg text-xs"
              />
            </div>
          </div>
        </div>
      )}

      {strategy === "semantic" && (
        <div className="rounded-xl border border-border/70 bg-muted/20 p-3.5 space-y-3">
          <p className="text-xs font-semibold text-foreground">
            Semantic Boundary Parameters
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="kb-sem-pct" className="text-[11px] text-muted-foreground">
                Distance Breakpoint Percentile (70-98)
              </Label>
              <Input
                id="kb-sem-pct"
                type="number"
                min={70}
                max={98}
                disabled={disabled}
                value={chunkingConfig.semantic_breakpoint_percentile}
                onChange={(e) =>
                  onChunkingConfigChange({
                    ...chunkingConfig,
                    semantic_breakpoint_percentile: Math.max(
                      70,
                      Math.min(98, Number(e.target.value) || 90)
                    ),
                  })
                }
                className="h-8 rounded-lg text-xs"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="kb-sem-min" className="text-[11px] text-muted-foreground">
                Min Semantic Block Tokens (16-512)
              </Label>
              <Input
                id="kb-sem-min"
                type="number"
                min={16}
                max={512}
                disabled={disabled}
                value={chunkingConfig.semantic_min_chunk_tokens}
                onChange={(e) =>
                  onChunkingConfigChange({
                    ...chunkingConfig,
                    semantic_min_chunk_tokens: Math.max(
                      16,
                      Math.min(512, Number(e.target.value) || 64)
                    ),
                  })
                }
                className="h-8 rounded-lg text-xs"
              />
            </div>
          </div>
        </div>
      )}

      {strategy === "proposition" && (
        <div className="rounded-xl border border-border/70 bg-muted/20 p-3.5 space-y-3">
          <p className="text-xs font-semibold text-foreground">
            Proposition Extraction (LLM-Assisted)
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="kb-prop-llm" className="text-[11px] text-muted-foreground">
                Extraction Chat LLM
              </Label>
              <SelectField
                id="kb-prop-llm"
                size="sm"
                disabled={disabled}
                value={chunkingConfig.proposition_llm_connection_id || ""}
                onValueChange={(v) =>
                  onChunkingConfigChange({
                    ...chunkingConfig,
                    proposition_llm_connection_id: v || null,
                  })
                }
                options={llmOptions}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="kb-prop-batch" className="text-[11px] text-muted-foreground">
                Batch Excerpt Budget (200-2000 tok)
              </Label>
              <Input
                id="kb-prop-batch"
                type="number"
                min={200}
                max={2000}
                disabled={disabled}
                value={chunkingConfig.proposition_batch_tokens}
                onChange={(e) =>
                  onChunkingConfigChange({
                    ...chunkingConfig,
                    proposition_batch_tokens: Math.max(
                      200,
                      Math.min(2000, Number(e.target.value) || 800)
                    ),
                  })
                }
                className="h-8 rounded-lg text-xs"
              />
            </div>
          </div>
        </div>
      )}

      {/* Composable Contextual Retrieval Enrichment (C6) */}
      <div className="rounded-xl border border-border/70 bg-muted/20 p-3.5 space-y-3">
        <div className="flex items-start gap-3">
          <Switch
            id="kb-ctx-enrich-enabled"
            size="sm"
            disabled={disabled}
            checked={chunkingConfig.contextual_enrichment.enabled}
            onCheckedChange={(checked) =>
              onChunkingConfigChange({
                ...chunkingConfig,
                contextual_enrichment: {
                  ...chunkingConfig.contextual_enrichment,
                  enabled: checked,
                },
              })
            }
          />
          <div className="space-y-0.5 flex-1">
            <Label
              htmlFor="kb-ctx-enrich-enabled"
              className="text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
              Contextual Chunk Enrichment (Embed Context Prefix)
            </Label>
            <p className="text-[11px] text-muted-foreground">
              Prepends a concise situated context summary into <code>embed_content</code> for
              vector and lexical indexing while keeping UI citations verbatim.
            </p>
          </div>
        </div>

        {chunkingConfig.contextual_enrichment.enabled && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <div className="space-y-1">
              <Label htmlFor="kb-ctx-enrich-llm" className="text-[11px] text-muted-foreground">
                Enrichment Chat LLM
              </Label>
              <SelectField
                id="kb-ctx-enrich-llm"
                size="sm"
                disabled={disabled}
                value={chunkingConfig.contextual_enrichment.llm_connection_id || ""}
                onValueChange={(v) =>
                  onChunkingConfigChange({
                    ...chunkingConfig,
                    contextual_enrichment: {
                      ...chunkingConfig.contextual_enrichment,
                      llm_connection_id: v || null,
                    },
                  })
                }
                options={llmOptions}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="kb-ctx-enrich-cap" className="text-[11px] text-muted-foreground">
                Max Chunks to Enrich per Doc (1-2000)
              </Label>
              <Input
                id="kb-ctx-enrich-cap"
                type="number"
                min={1}
                max={2000}
                disabled={disabled}
                value={chunkingConfig.contextual_enrichment.max_chunks_to_enrich}
                onChange={(e) =>
                  onChunkingConfigChange({
                    ...chunkingConfig,
                    contextual_enrichment: {
                      ...chunkingConfig.contextual_enrichment,
                      max_chunks_to_enrich: Math.max(
                        1,
                        Math.min(2000, Number(e.target.value) || 500)
                      ),
                    },
                  })
                }
                className="h-8 rounded-lg text-xs"
              />
            </div>
          </div>
        )}
      </div>

      {(strategy === "proposition" || chunkingConfig.contextual_enrichment.enabled) && (
        <StatusBanner variant="warning">
          LLM-assisted ingestion ({strategy === "proposition" ? "Proposition Extraction" : "Contextual Enrichment"}) issues background chat completions per chunk/excerpt, increasing ingestion latency and LLM token usage.
        </StatusBanner>
      )}

      {effectiveIndexedSize > modelMaxTokens && (
        <StatusBanner variant="warning">
          Indexed chunk size ({effectiveIndexedSize}) exceeds {embeddingModelId}&apos;s{" "}
          {modelMaxTokens}-token limit. Consider setting chunk size &lt;={" "}
          {Math.max(100, Math.min(512, modelMaxTokens - 32))}.
        </StatusBanner>
      )}
    </div>
  );
}
