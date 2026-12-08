"use client";

import React from "react";
import { Cpu, Layers, Loader2, RefreshCw, Save } from "lucide-react";
import { ChunkingStrategyPanel } from "@/components/knowledge-bases/chunking-strategy-panel";
import { DataProcessingCard } from "@/components/knowledge-bases/data-processing-card";
import { IngestionGuardrailsCard } from "@/components/knowledge-bases/ingestion-guardrails-card";
import {
  MetricStrip,
  MetricStripItem,
  SectionGroup,
  SectionRow,
} from "@/components/layout/page-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type {
  ChunkSizeWarning,
  ChunkingStrategy,
  KbChunkingConfig,
  KbProcessingConfig,
  KnowledgeBase,
  LLMConnection,
  PlatformGuardrailLimits,
} from "@/types/rag-contracts";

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
  chunkingConfig: KbChunkingConfig;
  onChunkingConfigChange: (next: KbChunkingConfig) => void;
  chatConnections: LLMConnection[];
  savingSettings: boolean;
  settingsFeedback: { type: "success" | "error"; message: string } | null;
  processingConfig: KbProcessingConfig;
  onProcessingConfigChange: (next: KbProcessingConfig) => void;
  savingProcessing: boolean;
  processingFeedback: { type: "success" | "error"; message: string } | null;
  platformGuardrailLimits: PlatformGuardrailLimits;
  onOpenReindex: () => void;
  onSaveSettings: () => Promise<boolean>;
  onSaveProcessingConfig: () => Promise<boolean>;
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
  chunkingConfig,
  onChunkingConfigChange,
  chatConnections,
  savingSettings,
  settingsFeedback,
  processingConfig,
  onProcessingConfigChange,
  savingProcessing,
  processingFeedback,
  platformGuardrailLimits,
  onOpenReindex,
  onSaveSettings,
  onSaveProcessingConfig,
  onIngestionGuardrailsUpdated,
}: KbIndexingTabProps) {
  return (
    <div className="space-y-6">
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-foreground">
              Active Embedding Index &amp; Zero-Downtime Re-Indexing
            </h2>
            <p className="text-xs text-muted-foreground">
              Vectors are stored under{" "}
              <code className="font-mono">index_version = {kb.active_index_version}</code>.
              Switching models builds v{kb.active_index_version + 1} in the background and swaps
              atomically.
            </p>
          </div>
          {canEdit && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isReindexing}
              onClick={onOpenReindex}
              className="cursor-pointer"
            >
              <RefreshCw aria-hidden="true" />
              Switch Model / Re-Index KB
            </Button>
          )}
        </div>

        <MetricStrip columns={4}>
          <MetricStripItem
            label="Active Model"
            value={kb.embedding_model_id}
            valueClassName="text-sm font-mono"
            icon={<Cpu className="size-3.5" aria-hidden="true" />}
          />
          <MetricStripItem
            label="Dimensions & Token Limit"
            value={`${kb.embedding_dim}d`}
            subtext={`${modelMaxTokens.toLocaleString()} max tokens`}
          />
          <MetricStripItem
            label="Chunking"
            value={kb.chunking_strategy.replace("_", " ")}
            valueClassName="text-base capitalize"
            subtext={`${kb.chunk_size} tok size / ${kb.chunk_overlap} overlap`}
            icon={<Layers className="size-3.5" aria-hidden="true" />}
          />
          <MetricStripItem
            label="Active Index Version"
            value={`v${kb.active_index_version}`}
            subtext={`${(kb.chunk_count ?? 0).toLocaleString()} indexed chunks`}
          />
        </MetricStrip>
      </div>

      <SectionGroup>
        <SectionRow
          title="Default Chunking Strategy"
          description="Configure token window size, strategy-specific hierarchy parameters, and composable contextual enrichment for new document uploads."
        >
          <ChunkingStrategyPanel
            strategy={chunkStrategy}
            onStrategyChange={onChunkStrategyChange}
            chunkSize={chunkSize}
            onChunkSizeChange={onChunkSizeChange}
            chunkOverlap={chunkOverlap}
            onChunkOverlapChange={onChunkOverlapChange}
            chunkingConfig={chunkingConfig}
            onChunkingConfigChange={onChunkingConfigChange}
            chatConnections={chatConnections}
            modelMaxTokens={modelMaxTokens}
            embeddingModelId={kb.embedding_model_id}
            disabled={!canEdit || isReindexing}
          />

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
            <div className="text-xs">
              {settingsFeedback ? (
                <span
                  role="status"
                  className={
                    settingsFeedback.type === "success"
                      ? "font-medium text-green"
                      : "font-medium text-destructive"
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
                className="cursor-pointer"
              >
                {savingSettings ? (
                  <Loader2 className="animate-spin" aria-hidden="true" />
                ) : (
                  <Save aria-hidden="true" />
                )}
                Save Chunking Settings
              </Button>
            )}
          </div>
        </SectionRow>

        <SectionRow
          title="Data Processing & Layout Parsing"
          description="Unicode and PDF cleaning, repeating header stripping, ingestion-time PII scrubbing, table serialization, hybrid OCR modes, and chunk deduplication."
          badge={<Badge variant="outline">Ingest &amp; Re-Index</Badge>}
        >
          <DataProcessingCard
            processingConfig={processingConfig}
            onChange={onProcessingConfigChange}
            canEdit={canEdit}
            isReindexing={isReindexing}
            saving={savingProcessing}
            feedback={processingFeedback}
            onSave={onSaveProcessingConfig}
          />
        </SectionRow>

        {activeWorkspaceId && (
          <SectionRow
            title="Ingestion Guardrails"
            description="Override chunk and scanned-PDF OCR caps for this Knowledge Base. Leave blank to inherit platform defaults; values above platform ceilings clamp automatically."
            badge={<Badge variant="outline">Owner / Admin</Badge>}
          >
            <IngestionGuardrailsCard
              key={`${kb.id}-${kb.ingestion_config?.max_chunks_per_document ?? "def"}-${kb.ingestion_config?.max_ocr_pages ?? "def"}`}
              kbId={kb.id}
              workspaceId={activeWorkspaceId}
              initialConfig={kb.ingestion_config}
              platformLimits={platformGuardrailLimits}
              canAdmin={canAdmin}
              onUpdated={onIngestionGuardrailsUpdated}
            />
          </SectionRow>
        )}
      </SectionGroup>
    </div>
  );
}
