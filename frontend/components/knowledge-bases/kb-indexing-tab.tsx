"use client";

import React from "react";
import { Cpu, Layers, Loader2, RefreshCw, Save } from "lucide-react";
import { StatusBanner } from "@/components/layout/page-shell";
import { IngestionGuardrailsCard } from "@/components/knowledge-bases/ingestion-guardrails-card";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select";
import type {
  ChunkSizeWarning,
  ChunkingStrategy,
  KnowledgeBase,
  PlatformGuardrailLimits,
} from "@/types/rag-contracts";

const CHUNKING_OPTIONS: Array<{ value: ChunkingStrategy; label: string }> = [
  { value: "recursive", label: "Recursive" },
  { value: "heading", label: "Heading-Aware" },
  { value: "sentence", label: "Sentence" },
  { value: "fixed_words", label: "Fixed Window" },
];

interface KbIndexingTabProps {
  kb: KnowledgeBase;
  activeWorkspaceId: string | null;
  canEdit: boolean;
  canAdmin: boolean;
  isReindexing: boolean;
  modelMaxTokens: number;
  chunkStrategy: ChunkingStrategy;
  onChunkStrategyChange: (val: ChunkingStrategy) => void;
  chunkSize: number;
  onChunkSizeChange: (val: number) => void;
  chunkOverlap: number;
  onChunkOverlapChange: (val: number) => void;
  savingSettings: boolean;
  settingsFeedback: { type: "success" | "error"; message: string } | null;
  platformGuardrailLimits: PlatformGuardrailLimits;
  onOpenReindex: () => void;
  onSaveSettings: () => Promise<boolean>;
  onIngestionGuardrailsUpdated: (
    updatedKb: KnowledgeBase,
    updatedWarnings: ChunkSizeWarning[]
  ) => void;
}

/**
 * Separated Indexing & Ingestion Rules tab managing active embedding index,
 * zero-downtime re-indexing, default chunking, and per-KB ingestion caps.
 */
export function KbIndexingTab({
  kb,
  activeWorkspaceId,
  canEdit,
  canAdmin,
  isReindexing,
  modelMaxTokens,
  chunkStrategy,
  onChunkStrategyChange,
  chunkSize,
  onChunkSizeChange,
  chunkOverlap,
  onChunkOverlapChange,
  savingSettings,
  settingsFeedback,
  platformGuardrailLimits,
  onOpenReindex,
  onSaveSettings,
  onIngestionGuardrailsUpdated,
}: KbIndexingTabProps) {
  return (
    <div className="space-y-4">
      <Card className="rounded-2xl border-border/80 bg-card shadow-xs">
        <CardHeader className="pb-3 border-b border-border/60">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-sm font-semibold flex items-center gap-2">
                <Cpu className="w-4 h-4 text-primary" aria-hidden="true" />
                Embedding Index &amp; Zero-Downtime Re-Indexing
              </CardTitle>
              <CardDescription className="text-xs mt-1">
                Vectors are stored under{" "}
                <code className="font-mono">index_version = {kb.active_index_version}</code>.
                Switching embedding models builds v{kb.active_index_version + 1} in the background
                and swaps atomically.
              </CardDescription>
            </div>
            {canEdit && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isReindexing}
                onClick={onOpenReindex}
                className="rounded-xl h-8 text-xs cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
                Switch Model / Re-Index KB
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent className="pt-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div className="rounded-xl border border-border/70 bg-muted/25 p-3">
            <p className="text-[11px] text-muted-foreground">Active Model</p>
            <p className="font-mono font-semibold text-foreground mt-0.5 break-all">
              {kb.embedding_model_id}
            </p>
          </div>
          <div className="rounded-xl border border-border/70 bg-muted/25 p-3">
            <p className="text-[11px] text-muted-foreground">Dimensions &amp; Limit</p>
            <p className="font-mono font-semibold text-foreground mt-0.5">
              {kb.embedding_dim}d &middot; {modelMaxTokens.toLocaleString()} max tok
            </p>
          </div>
          <div className="rounded-xl border border-border/70 bg-muted/25 p-3">
            <p className="text-[11px] text-muted-foreground">Chunking</p>
            <p className="font-semibold text-foreground mt-0.5 capitalize">
              {kb.chunking_strategy.replace("_", " ")} ({kb.chunk_size} / {kb.chunk_overlap})
            </p>
          </div>
          <div className="rounded-xl border border-border/70 bg-muted/25 p-3">
            <p className="text-[11px] text-muted-foreground">Active Index Version</p>
            <p className="font-mono font-semibold text-foreground mt-0.5">
              v{kb.active_index_version} ({(kb.chunk_count ?? 0).toLocaleString()} chunks)
            </p>
          </div>
        </CardContent>
      </Card>

      <Card className="rounded-2xl border-border/80 bg-card shadow-xs">
        <CardHeader className="pb-3 border-b border-border/60">
          <CardTitle className="text-sm font-semibold flex items-center gap-2">
            <Layers className="w-4 h-4 text-primary" aria-hidden="true" />
            Default Chunking Strategy (Applies to New Uploads)
          </CardTitle>
          <CardDescription className="text-xs">
            Configure token window size and overlap for future document ingestion into this KB.
          </CardDescription>
        </CardHeader>

        <CardContent className="pt-4 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="kb-idx-strategy" className="text-xs font-medium text-foreground">
                Strategy
              </Label>
              <SelectField
                id="kb-idx-strategy"
                size="sm"
                value={chunkStrategy}
                onValueChange={(v) => onChunkStrategyChange(v as ChunkingStrategy)}
                disabled={!canEdit || isReindexing}
                options={CHUNKING_OPTIONS}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="kb-idx-size" className="text-xs font-medium text-foreground">
                Chunk Size (tokens)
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
                disabled={!canEdit || isReindexing}
                className="rounded-xl h-8 text-xs"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="kb-idx-overlap" className="text-xs font-medium text-foreground">
                Overlap (tokens)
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
                disabled={!canEdit || isReindexing}
                className="rounded-xl h-8 text-xs"
              />
            </div>
          </div>

          {chunkSize > modelMaxTokens && (
            <StatusBanner variant="warning">
              Chunk size ({chunkSize}) exceeds {kb.embedding_model_id}&apos;s{" "}
              {modelMaxTokens}-token limit. Consider setting chunk size &lt;={" "}
              {Math.max(100, Math.min(512, modelMaxTokens - 32))}.
            </StatusBanner>
          )}
        </CardContent>

        <CardFooter className="border-t border-border/60 py-3.5 flex flex-wrap items-center justify-between gap-2 bg-muted/15">
          <div className="text-xs">
            {settingsFeedback ? (
              <span
                role="status"
                className={
                  settingsFeedback.type === "success"
                    ? "text-green font-medium"
                    : "text-destructive font-medium"
                }
              >
                {settingsFeedback.message}
              </span>
            ) : (
              <span className="text-muted-foreground">
                Applies immediately to subsequent document uploads.
              </span>
            )}
          </div>
          {canEdit && (
            <Button
              type="button"
              size="sm"
              disabled={savingSettings || isReindexing}
              onClick={() => void onSaveSettings()}
              className="rounded-xl h-9 px-4 cursor-pointer"
            >
              {savingSettings ? (
                <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" aria-hidden="true" />
              ) : (
                <Save className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
              )}
              Save Chunking Settings
            </Button>
          )}
        </CardFooter>
      </Card>

      {activeWorkspaceId && (
        <IngestionGuardrailsCard
          key={`${kb.id}-${kb.ingestion_config?.max_chunks_per_document ?? "def"}-${kb.ingestion_config?.max_ocr_pages ?? "def"}`}
          kbId={kb.id}
          workspaceId={activeWorkspaceId}
          initialConfig={kb.ingestion_config}
          platformLimits={platformGuardrailLimits}
          canAdmin={canAdmin}
          onUpdated={onIngestionGuardrailsUpdated}
        />
      )}
    </div>
  );
}
