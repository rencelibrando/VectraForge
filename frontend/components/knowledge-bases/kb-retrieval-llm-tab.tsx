"use client";

import React from "react";
import { Loader2, Plus, Save, X } from "lucide-react";
import {
  PropertyList,
  PropertyRow,
  SectionGroup,
  SectionRow,
} from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SegmentedControlField } from "@/components/ui/segmented-control";
import { SelectField } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  EXACT_MATCH_PRESET_OPTIONS,
  FILTER_OPERATOR_OPTIONS,
  LEXICAL_QUERY_MODE_OPTIONS,
  buildMetadataFilterFromRows,
  parseMetadataFilterToUiState,
  type MetadataFilterRowDraft,
} from "@/lib/retrieval-config";
import type {
  CompanionGraphConfig,
  ExactMatchConfig,
  ExactMatchPreset,
  LexicalQueryMode,
  LLMConnection,
  MetadataFilterOperator,
  QueryRewriteConfig,
  RerankerType,
  SemanticCacheConfig,
} from "@/types/rag-contracts";

interface KbRetrievalLlmTabProps {
  canEdit: boolean;
  editName: string;
  onEditNameChange: (val: string) => void;
  editDesc: string;
  onEditDescChange: (val: string) => void;
  topK: number;
  onTopKChange: (val: number) => void;
  vectorWeight: number;
  onVectorWeightChange: (val: number) => void;
  ftsWeight: number;
  onFtsWeightChange: (val: number) => void;
  rrfK: number;
  onRrfKChange: (val: number) => void;
  minSimilarity: number;
  onMinSimilarityChange: (val: number) => void;
  reranker: RerankerType;
  onRerankerChange: (val: RerankerType) => void;
  nliEnabled: boolean;
  onNliEnabledChange: (val: boolean) => void;
  queryRewriteConfig: QueryRewriteConfig;
  onQueryRewriteConfigChange: (val: QueryRewriteConfig) => void;
  semanticCacheConfig: SemanticCacheConfig;
  onSemanticCacheConfigChange: (val: SemanticCacheConfig) => void;
  neighborWindow: 0 | 1 | 2;
  onNeighborWindowChange: (val: 0 | 1 | 2) => void;
  mmrEnabled: boolean;
  onMmrEnabledChange: (val: boolean) => void;
  mmrLambda: number;
  onMmrLambdaChange: (val: number) => void;
  excludeExpiredDocuments: boolean;
  onExcludeExpiredDocumentsChange: (val: boolean) => void;
  defaultFilterMode: "builder" | "json";
  onDefaultFilterModeChange: (val: "builder" | "json") => void;
  defaultFilterPairs: MetadataFilterRowDraft[];
  onDefaultFilterPairsChange: React.Dispatch<React.SetStateAction<MetadataFilterRowDraft[]>>;
  defaultFilterJson: string;
  onDefaultFilterJsonChange: (val: string) => void;
  lexicalQueryMode: LexicalQueryMode;
  onLexicalQueryModeChange: (val: LexicalQueryMode) => void;
  exactMatchConfig: ExactMatchConfig;
  onExactMatchConfigChange: (val: ExactMatchConfig) => void;
  companionGraphConfig: CompanionGraphConfig;
  onCompanionGraphConfigChange: (val: CompanionGraphConfig) => void;
  companionEdgesJson: string;
  onCompanionEdgesJsonChange: (val: string) => void;
  chatConnections: LLMConnection[];
  workspaceDefaultLlmId?: string | null;
  defaultLlmId: string;
  onDefaultLlmIdChange: (val: string) => void;
  fallbackLlmId: string;
  onFallbackLlmIdChange: (val: string) => void;
  temperature: number;
  onTemperatureChange: (val: number) => void;
  maxOutputTokens: number;
  onMaxOutputTokensChange: (val: number) => void;
  topP: number;
  onTopPChange: (val: number) => void;
  memoryEnabled: boolean;
  onMemoryEnabledChange: (val: boolean) => void;
  memoryMaxTurns: number;
  onMemoryMaxTurnsChange: (val: number) => void;
  savingSettings: boolean;
  settingsFeedback: { type: "success" | "error"; message: string } | null;
  onSaveSettings: () => Promise<boolean>;
}

const RERANKER_OPTIONS: Array<{ value: RerankerType; label: string }> = [
  { value: "none", label: "None" },
  { value: "cohere", label: "Cohere" },
  { value: "jina", label: "Jina" },
  { value: "cross-encoder", label: "Cross-Encoder" },
];

const FILTER_MODE_OPTIONS = [
  { value: "builder" as const, label: "Rule Builder" },
  { value: "json" as const, label: "JSON DSL" },
];

/**
 * Knowledge Base Retrieval & LLM configuration tab.
 */
export function KbRetrievalLlmTab({
  canEdit,
  editName,
  onEditNameChange,
  editDesc,
  onEditDescChange,
  topK,
  onTopKChange,
  vectorWeight,
  onVectorWeightChange,
  ftsWeight,
  onFtsWeightChange,
  rrfK,
  onRrfKChange,
  minSimilarity,
  onMinSimilarityChange,
  reranker,
  onRerankerChange,
  nliEnabled,
  onNliEnabledChange,
  queryRewriteConfig,
  onQueryRewriteConfigChange,
  semanticCacheConfig,
  onSemanticCacheConfigChange,
  neighborWindow,
  onNeighborWindowChange,
  mmrEnabled,
  onMmrEnabledChange,
  mmrLambda,
  onMmrLambdaChange,
  excludeExpiredDocuments,
  onExcludeExpiredDocumentsChange,
  defaultFilterMode,
  onDefaultFilterModeChange,
  defaultFilterPairs,
  onDefaultFilterPairsChange,
  defaultFilterJson,
  onDefaultFilterJsonChange,
  lexicalQueryMode,
  onLexicalQueryModeChange,
  exactMatchConfig,
  onExactMatchConfigChange,
  companionGraphConfig,
  onCompanionGraphConfigChange,
  companionEdgesJson,
  onCompanionEdgesJsonChange,
  chatConnections,
  workspaceDefaultLlmId = null,
  defaultLlmId,
  onDefaultLlmIdChange,
  fallbackLlmId,
  onFallbackLlmIdChange,
  temperature,
  onTemperatureChange,
  maxOutputTokens,
  onMaxOutputTokensChange,
  topP,
  onTopPChange,
  memoryEnabled,
  onMemoryEnabledChange,
  memoryMaxTurns,
  onMemoryMaxTurnsChange,
  savingSettings,
  settingsFeedback,
  onSaveSettings,
}: KbRetrievalLlmTabProps) {
  const resolvedWorkspaceDefaultConn =
    (workspaceDefaultLlmId
      ? chatConnections.find((conn) => conn.id === workspaceDefaultLlmId)
      : null) || chatConnections.find((conn) => conn.is_default);

  const defaultLlmOptions = [
    {
      value: "",
      label: resolvedWorkspaceDefaultConn
        ? `Inherit Workspace Default (${resolvedWorkspaceDefaultConn.name} · ${resolvedWorkspaceDefaultConn.model_id})`
        : "Inherit Workspace Default LLM",
    },
    ...chatConnections.map((conn) => ({
      value: conn.id,
      label: `${conn.name} (${conn.provider} · ${conn.model_id})${
        conn.id === resolvedWorkspaceDefaultConn?.id ? " · Default" : ""
      }`,
    })),
  ];

  const fallbackLlmOptions = [
    { value: "", label: "None (No automatic failover)" },
    ...chatConnections
      .filter((conn) => conn.id !== defaultLlmId)
      .map((conn) => ({
        value: conn.id,
        label: `${conn.name} (${conn.provider} · ${conn.model_id})`,
      })),
  ];

  const handleFilterModeSwitch = (nextMode: "builder" | "json") => {
    if (nextMode === defaultFilterMode) return;
    if (nextMode === "builder") {
      try {
        const parsed = defaultFilterJson.trim()
          ? (JSON.parse(defaultFilterJson) as Record<string, unknown>)
          : null;
        const ui = parseMetadataFilterToUiState(parsed);
        if (ui.mode === "builder") {
          onDefaultFilterPairsChange(ui.rows);
        }
      } catch {
        // Keep existing builder rows if JSON text is mid-edit
      }
      onDefaultFilterModeChange("builder");
      return;
    }
    const obj = buildMetadataFilterFromRows(defaultFilterPairs);
    onDefaultFilterJsonChange(obj ? JSON.stringify(obj, null, 2) : "");
    onDefaultFilterModeChange("json");
  };

  return (
    <div className="space-y-6">
      <SectionGroup>
        <SectionRow
          title="Knowledge Base Identity"
          description="Display name and description exposed across Playground, Evaluations, and /v1 endpoints."
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="kb-edit-name" className="text-xs font-medium text-foreground">
                Knowledge Base Name
              </Label>
              <Input
                id="kb-edit-name"
                value={editName}
                onChange={(e) => onEditNameChange(e.target.value)}
                disabled={!canEdit}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="kb-edit-desc" className="text-xs font-medium text-foreground">
                Description
              </Label>
              <Input
                id="kb-edit-desc"
                value={editDesc}
                onChange={(e) => onEditDescChange(e.target.value)}
                disabled={!canEdit}
              />
            </div>
          </div>
        </SectionRow>

        <SectionRow
          title="Hybrid Search & Reranking"
          description="Tune pgvector cosine weight, PostgreSQL full-text search weight, Reciprocal Rank Fusion (RRF), similarity cutoffs, and cross-encoder reranking."
        >
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <Label htmlFor="kb-top-k" className="text-xs font-medium text-foreground">
                Top-K (1 to 30)
              </Label>
              <Input
                id="kb-top-k"
                type="number"
                min={1}
                max={30}
                value={topK}
                onChange={(e) => onTopKChange(Number(e.target.value) || 0)}
                onBlur={(e) => {
                  const n = Number.parseInt(e.target.value, 10);
                  onTopKChange(Number.isNaN(n) ? 8 : Math.max(1, Math.min(30, n)));
                }}
                disabled={!canEdit}
                className="tabular-nums"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="kb-vector-w" className="text-xs font-medium text-foreground">
                Vector Weight
              </Label>
              <Input
                id="kb-vector-w"
                type="number"
                step="0.1"
                min={0}
                max={5}
                value={vectorWeight}
                onChange={(e) => onVectorWeightChange(Number(e.target.value))}
                disabled={!canEdit}
                className="tabular-nums"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="kb-fts-w" className="text-xs font-medium text-foreground">
                FTS Weight
              </Label>
              <Input
                id="kb-fts-w"
                type="number"
                step="0.1"
                min={0}
                max={5}
                value={ftsWeight}
                onChange={(e) => onFtsWeightChange(Number(e.target.value))}
                disabled={!canEdit}
                className="tabular-nums"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="kb-rrf-k" className="text-xs font-medium text-foreground">
                RRF K
              </Label>
              <Input
                id="kb-rrf-k"
                type="number"
                min={1}
                max={200}
                value={rrfK}
                onChange={(e) => onRrfKChange(Number(e.target.value) || 60)}
                disabled={!canEdit}
                className="tabular-nums"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="kb-min-sim" className="text-xs font-medium text-foreground">
                Min Similarity
              </Label>
              <Input
                id="kb-min-sim"
                type="number"
                step="0.05"
                min={0}
                max={1}
                value={minSimilarity}
                onChange={(e) => onMinSimilarityChange(Number(e.target.value))}
                disabled={!canEdit}
                className="tabular-nums"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="kb-reranker" className="text-xs font-medium text-foreground">
                Reranker
              </Label>
              <SelectField
                id="kb-reranker"
                size="sm"
                value={reranker}
                onValueChange={(v) => onRerankerChange(v as RerankerType)}
                disabled={!canEdit}
                options={RERANKER_OPTIONS}
              />
            </div>
          </div>

          <PropertyList>
            <PropertyRow
              label="NLI Faithfulness Verification"
              description="Runs post-generation entailment verification against retrieved chunks (adds audit latency)."
              control={
                <Switch
                  aria-label="Enable NLI faithfulness verification"
                  checked={nliEnabled}
                  onCheckedChange={onNliEnabledChange}
                  disabled={!canEdit}
                  size="sm"
                />
              }
            />
            <PropertyRow
              label="Exclude Expired & Archived Documents"
              description="Automatically filter out expired or archived documents from hybrid search."
              control={
                <Switch
                  aria-label="Exclude expired and archived documents"
                  checked={excludeExpiredDocuments}
                  onCheckedChange={onExcludeExpiredDocumentsChange}
                  disabled={!canEdit}
                  size="sm"
                />
              }
            />
            <PropertyRow
              label="Lexical FTS Query Mode"
              description="Auto Fallback strips conversational stopwords when strict websearch finds zero matches (ideal for natural-language queries citing numbers or codes)."
              control={
                <div className="w-64">
                  <SelectField
                    aria-label="Lexical FTS query mode"
                    size="sm"
                    value={lexicalQueryMode}
                    onValueChange={(val) => onLexicalQueryModeChange(val as LexicalQueryMode)}
                    disabled={!canEdit}
                    options={LEXICAL_QUERY_MODE_OPTIONS}
                  />
                </div>
              }
            />
          </PropertyList>
        </SectionRow>

        <SectionRow
          title="Exact Identifier Lookup & Companion Graph"
          description="Boost exact citations, article numbers, docket codes, and expand cross-referenced companion chunks after retrieval."
        >
          <PropertyList>
            <PropertyRow
              label="Exact Identifier & Citation Lookup"
              description="Extracts canonical statutory citations, section numbers, and ID codes into a dedicated RRF lookup lane."
              control={
                <Switch
                  aria-label="Enable exact identifier lookup"
                  checked={exactMatchConfig.enabled}
                  onCheckedChange={(checked) =>
                    onExactMatchConfigChange({ ...exactMatchConfig, enabled: checked })
                  }
                  disabled={!canEdit}
                  size="sm"
                />
              }
            />
            {exactMatchConfig.enabled && (
              <div className="space-y-3 bg-muted/15 px-4 py-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label htmlFor="kb-exact-weight" className="text-[11px] text-muted-foreground">
                      Exact Match RRF Weight (0-5)
                    </Label>
                    <Input
                      id="kb-exact-weight"
                      type="number"
                      step="0.1"
                      min={0}
                      max={5}
                      value={exactMatchConfig.weight}
                      onChange={(e) =>
                        onExactMatchConfigChange({
                          ...exactMatchConfig,
                          weight: Number(e.target.value),
                        })
                      }
                      disabled={!canEdit}
                      className="tabular-nums"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="kb-exact-max-terms" className="text-[11px] text-muted-foreground">
                      Max Extracted Terms (1-30)
                    </Label>
                    <Input
                      id="kb-exact-max-terms"
                      type="number"
                      min={1}
                      max={30}
                      value={exactMatchConfig.max_terms}
                      onChange={(e) =>
                        onExactMatchConfigChange({
                          ...exactMatchConfig,
                          max_terms: Number(e.target.value) || 12,
                        })
                      }
                      disabled={!canEdit}
                      className="tabular-nums"
                    />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <span className="block text-[11px] text-muted-foreground">
                    Built-in Extractor Presets
                  </span>
                  <div className="flex flex-wrap gap-4">
                    {EXACT_MATCH_PRESET_OPTIONS.map((preset) => {
                      const active = exactMatchConfig.presets.includes(preset.value);
                      return (
                        <label
                          key={preset.value}
                          className="inline-flex cursor-pointer items-center gap-2 text-xs text-foreground"
                        >
                          <Switch
                            aria-label={`Toggle ${preset.label}`}
                            checked={active}
                            onCheckedChange={(checked) => {
                              const nextPresets: ExactMatchPreset[] = checked
                                ? [...new Set([...exactMatchConfig.presets, preset.value])]
                                : exactMatchConfig.presets.filter((p) => p !== preset.value);
                              onExactMatchConfigChange({
                                ...exactMatchConfig,
                                presets: nextPresets,
                              });
                            }}
                            disabled={!canEdit}
                            size="sm"
                          />
                          <span>{preset.label}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="kb-exact-meta-keys" className="text-[11px] text-muted-foreground">
                    Target Metadata Keys (comma-separated)
                  </Label>
                  <Input
                    id="kb-exact-meta-keys"
                    value={exactMatchConfig.metadata_keys.join(", ")}
                    onChange={(e) =>
                      onExactMatchConfigChange({
                        ...exactMatchConfig,
                        metadata_keys: e.target.value
                          .split(",")
                          .map((item) => item.trim())
                          .filter(Boolean),
                      })
                    }
                    disabled={!canEdit}
                    placeholder="identifier, article_id, article_number, gr_number, code"
                    className="font-mono text-xs"
                  />
                </div>
              </div>
            )}

            <PropertyRow
              label="Companion Graph Expansion"
              description="Automatically fetches cross-referenced provisions or documents via chunk metadata links or an adjacency map."
              control={
                <Switch
                  aria-label="Enable companion graph expansion"
                  checked={companionGraphConfig.enabled}
                  onCheckedChange={(checked) =>
                    onCompanionGraphConfigChange({ ...companionGraphConfig, enabled: checked })
                  }
                  disabled={!canEdit}
                  size="sm"
                />
              }
            />
            {companionGraphConfig.enabled && (
              <div className="space-y-3 bg-muted/15 px-4 py-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="space-y-1">
                    <Label htmlFor="kb-cg-seed-n" className="text-[11px] text-muted-foreground">
                      Seed Top-N (1-8)
                    </Label>
                    <Input
                      id="kb-cg-seed-n"
                      type="number"
                      min={1}
                      max={8}
                      value={companionGraphConfig.seed_top_n}
                      onChange={(e) =>
                        onCompanionGraphConfigChange({
                          ...companionGraphConfig,
                          seed_top_n: Number(e.target.value) || 4,
                        })
                      }
                      disabled={!canEdit}
                      className="tabular-nums"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="kb-cg-max" className="text-[11px] text-muted-foreground">
                      Max Companions (1-12)
                    </Label>
                    <Input
                      id="kb-cg-max"
                      type="number"
                      min={1}
                      max={12}
                      value={companionGraphConfig.max_companions}
                      onChange={(e) =>
                        onCompanionGraphConfigChange({
                          ...companionGraphConfig,
                          max_companions: Number(e.target.value) || 4,
                        })
                      }
                      disabled={!canEdit}
                      className="tabular-nums"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="kb-cg-link-key" className="text-[11px] text-muted-foreground">
                      Chunk Link Metadata Key
                    </Label>
                    <Input
                      id="kb-cg-link-key"
                      value={companionGraphConfig.link_metadata_key}
                      onChange={(e) =>
                        onCompanionGraphConfigChange({
                          ...companionGraphConfig,
                          link_metadata_key: e.target.value.trim(),
                        })
                      }
                      disabled={!canEdit}
                      placeholder="related_ids"
                      className="font-mono text-xs"
                    />
                  </div>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="kb-cg-id-keys" className="text-[11px] text-muted-foreground">
                    Identifier Metadata Keys (comma-separated)
                  </Label>
                  <Input
                    id="kb-cg-id-keys"
                    value={companionGraphConfig.id_metadata_keys.join(", ")}
                    onChange={(e) =>
                      onCompanionGraphConfigChange({
                        ...companionGraphConfig,
                        id_metadata_keys: e.target.value
                          .split(",")
                          .map((item) => item.trim())
                          .filter(Boolean),
                      })
                    }
                    disabled={!canEdit}
                    placeholder="identifier, article_id, code"
                    className="font-mono text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="kb-cg-edges" className="text-[11px] text-muted-foreground">
                    Adjacency Graph JSON (optional, max 500 keys)
                  </Label>
                  <Textarea
                    id="kb-cg-edges"
                    aria-label="Companion graph adjacency edges JSON"
                    value={companionEdgesJson}
                    onChange={(e) => onCompanionEdgesJsonChange(e.target.value)}
                    disabled={!canEdit}
                    placeholder='{"RA386-ART1191": ["RA386-ART1170", "RA386-ART1385"]}'
                    className="min-h-[88px] font-mono text-xs"
                  />
                </div>
              </div>
            )}
          </PropertyList>
        </SectionRow>

        <SectionRow
          title="Query Rewriting, Cache & Diversity"
          description="Condense multi-turn queries into multi-query variants, serve cached semantic matches, expand neighbor chunks, and diversify excerpts via MMR."
        >
          <PropertyList>
            <PropertyRow
              label="Query Rewriting & Multi-Query Expansion"
              description="Rewrites follow-up questions and fuses multiple search variants with RRF."
              control={
                <Switch
                  aria-label="Enable query rewriting"
                  checked={queryRewriteConfig.enabled}
                  onCheckedChange={(checked) =>
                    onQueryRewriteConfigChange({ ...queryRewriteConfig, enabled: checked })
                  }
                  disabled={!canEdit}
                  size="sm"
                />
              }
            />
            {queryRewriteConfig.enabled && (
              <div className="grid grid-cols-1 gap-3 bg-muted/15 px-4 py-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="kb-mq-count" className="text-[11px] text-muted-foreground">
                    Multi-Query Variants (1-3)
                  </Label>
                  <SelectField
                    id="kb-mq-count"
                    size="sm"
                    value={String(queryRewriteConfig.multi_query_count)}
                    onValueChange={(val) =>
                      onQueryRewriteConfigChange({
                        ...queryRewriteConfig,
                        multi_query_count: Number(val) || 1,
                      })
                    }
                    disabled={!canEdit}
                    options={[
                      { value: "1", label: "1 (Single condensation)" },
                      { value: "2", label: "2 variants (RRF fused)" },
                      { value: "3", label: "3 variants (RRF fused)" },
                    ]}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="kb-rewrite-llm" className="text-[11px] text-muted-foreground">
                    Rewrite LLM Connection
                  </Label>
                  <SelectField
                    id="kb-rewrite-llm"
                    size="sm"
                    value={queryRewriteConfig.llm_connection_id || ""}
                    onValueChange={(val) =>
                      onQueryRewriteConfigChange({
                        ...queryRewriteConfig,
                        llm_connection_id: val || null,
                      })
                    }
                    disabled={!canEdit}
                    options={[
                      { value: "", label: "Reuse Primary Chat LLM" },
                      ...chatConnections.map((conn) => ({
                        value: conn.id,
                        label: `${conn.name} (${conn.model_id})`,
                      })),
                    ]}
                  />
                </div>
              </div>
            )}

            <PropertyRow
              label="Semantic Cache"
              description="Reuse high-similarity verified answers to cut repeat latency and token spend."
              control={
                <Switch
                  aria-label="Enable semantic cache"
                  checked={semanticCacheConfig.enabled}
                  onCheckedChange={(checked) =>
                    onSemanticCacheConfigChange({ ...semanticCacheConfig, enabled: checked })
                  }
                  disabled={!canEdit}
                  size="sm"
                />
              }
            />
            {semanticCacheConfig.enabled && (
              <div className="space-y-3 bg-muted/15 px-4 py-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label htmlFor="kb-cache-sim" className="text-[11px] text-muted-foreground">
                      Similarity Threshold (0.90-0.99)
                    </Label>
                    <Input
                      id="kb-cache-sim"
                      type="number"
                      step="0.01"
                      min={0.9}
                      max={0.999}
                      value={semanticCacheConfig.similarity_threshold}
                      onChange={(e) =>
                        onSemanticCacheConfigChange({
                          ...semanticCacheConfig,
                          similarity_threshold: Number(e.target.value) || 0.96,
                        })
                      }
                      disabled={!canEdit}
                      className="tabular-nums"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="kb-cache-ttl" className="text-[11px] text-muted-foreground">
                      TTL (seconds)
                    </Label>
                    <Input
                      id="kb-cache-ttl"
                      type="number"
                      min={60}
                      max={604800}
                      value={semanticCacheConfig.ttl_seconds}
                      onChange={(e) =>
                        onSemanticCacheConfigChange({
                          ...semanticCacheConfig,
                          ttl_seconds: Number(e.target.value) || 3600,
                        })
                      }
                      disabled={!canEdit}
                      className="tabular-nums"
                    />
                  </div>
                </div>
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                  <Switch
                    checked={semanticCacheConfig.cache_multi_turn}
                    onCheckedChange={(checked) =>
                      onSemanticCacheConfigChange({
                        ...semanticCacheConfig,
                        cache_multi_turn: checked,
                      })
                    }
                    disabled={!canEdit}
                    size="sm"
                  />
                  <span>Cache multi-turn rewritten queries</span>
                </label>
              </div>
            )}

            <PropertyRow
              label="Maximal Marginal Relevance (MMR)"
              description="Reduces redundant chunks across adjacent pages before LLM prompt assembly."
              control={
                <Switch
                  aria-label="Enable MMR diversity"
                  checked={mmrEnabled}
                  onCheckedChange={onMmrEnabledChange}
                  disabled={!canEdit}
                  size="sm"
                />
              }
            />
            <div className="grid grid-cols-1 gap-3 bg-muted/15 px-4 py-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="kb-neighbor-win" className="text-[11px] text-muted-foreground">
                  Neighbor Context Window
                </Label>
                <SelectField
                  id="kb-neighbor-win"
                  size="sm"
                  value={String(neighborWindow)}
                  onValueChange={(val) =>
                    onNeighborWindowChange(Number(val) === 2 ? 2 : Number(val) === 1 ? 1 : 0)
                  }
                  disabled={!canEdit}
                  options={[
                    { value: "0", label: "0 (Selected only)" },
                    { value: "1", label: "+/- 1 chunk" },
                    { value: "2", label: "+/- 2 chunks" },
                  ]}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="kb-mmr-lambda" className="text-[11px] text-muted-foreground">
                  MMR Lambda (0-1)
                </Label>
                <Input
                  id="kb-mmr-lambda"
                  type="number"
                  step="0.05"
                  min={0}
                  max={1}
                  value={mmrLambda}
                  onChange={(e) => onMmrLambdaChange(Number(e.target.value))}
                  disabled={!canEdit || !mmrEnabled}
                  className="tabular-nums"
                />
              </div>
            </div>
          </PropertyList>
        </SectionRow>

        <SectionRow
          title="Default Metadata Filter DSL"
          description="Merged automatically into every KB search in Playground and /v1 API requests."
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SegmentedControlField
              ariaLabel="Metadata filter editor mode"
              size="sm"
              value={defaultFilterMode}
              onValueChange={handleFilterModeSwitch}
              options={FILTER_MODE_OPTIONS}
            />
            {canEdit && defaultFilterMode === "builder" && (
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() =>
                  onDefaultFilterPairsChange((prev) => [
                    ...prev,
                    { key: "", op: "$eq", value: "" },
                  ])
                }
                className="cursor-pointer"
              >
                <Plus aria-hidden="true" />
                Add Rule
              </Button>
            )}
          </div>

          {defaultFilterMode === "json" ? (
            <div className="space-y-1.5">
              <Textarea
                aria-label="Default metadata filter JSON DSL"
                value={defaultFilterJson}
                disabled={!canEdit}
                onChange={(e) => onDefaultFilterJsonChange(e.target.value)}
                placeholder='{"$and": [{"department": "hr"}, {"year": {"$gte": 2024}}]}'
                className="min-h-[96px] font-mono text-xs"
              />
              <p className="text-[11px] text-muted-foreground">
                Supports <code className="font-mono">$eq</code>,{" "}
                <code className="font-mono">$ne</code>, <code className="font-mono">$in</code>,{" "}
                <code className="font-mono">$nin</code>, <code className="font-mono">$gte</code>,{" "}
                <code className="font-mono">$lte</code>,{" "}
                <code className="font-mono">$contains</code>, <code className="font-mono">$and</code>
                , and <code className="font-mono">$or</code> (max depth 4, 25 predicates).
              </p>
            </div>
          ) : defaultFilterPairs.length === 0 ? (
            <p className="rounded-md border border-dashed border-border px-3 py-3 text-xs text-muted-foreground">
              No default metadata rules configured. Add a rule or switch to JSON DSL for nested
              boolean predicates.
            </p>
          ) : (
            <div className="space-y-2">
              {defaultFilterPairs.map((pair, idx) => (
                <div
                  key={idx}
                  className="grid grid-cols-1 items-center gap-2 sm:grid-cols-[1fr_170px_1fr_auto]"
                >
                  <Input
                    value={pair.key}
                    disabled={!canEdit}
                    aria-label={`Default filter key ${idx + 1}`}
                    onChange={(e) =>
                      onDefaultFilterPairsChange((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, key: e.target.value } : item
                        )
                      )
                    }
                    placeholder="Metadata field (e.g. department)"
                  />
                  <SelectField
                    size="sm"
                    value={pair.op}
                    disabled={!canEdit}
                    aria-label={`Default filter operator ${idx + 1}`}
                    onValueChange={(val) =>
                      onDefaultFilterPairsChange((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, op: val as MetadataFilterOperator } : item
                        )
                      )
                    }
                    options={FILTER_OPERATOR_OPTIONS}
                  />
                  <Input
                    value={pair.value}
                    disabled={!canEdit}
                    aria-label={`Default filter value ${idx + 1}`}
                    onChange={(e) =>
                      onDefaultFilterPairsChange((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, value: e.target.value } : item
                        )
                      )
                    }
                    placeholder={
                      pair.op === "$in" || pair.op === "$nin"
                        ? "Comma-separated values"
                        : "Value or YYYY-MM-DD"
                    }
                  />
                  {canEdit && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Remove metadata filter pair ${idx + 1}`}
                      onClick={() =>
                        onDefaultFilterPairsChange((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="shrink-0 cursor-pointer text-muted-foreground hover:text-destructive"
                    >
                      <X aria-hidden="true" />
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </SectionRow>

        <SectionRow
          title="LLM & Generation Defaults"
          description="Select primary and automatic failover LLM connections, sampling parameters, and multi-turn conversation memory."
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="kb-default-llm" className="text-xs font-medium text-foreground">
                Default LLM Connection
              </Label>
              <SelectField
                id="kb-default-llm"
                size="sm"
                value={defaultLlmId}
                onValueChange={onDefaultLlmIdChange}
                disabled={!canEdit}
                options={defaultLlmOptions}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="kb-fallback-llm" className="text-xs font-medium text-foreground">
                Fallback LLM (Auto-failover on 429/5xx)
              </Label>
              <SelectField
                id="kb-fallback-llm"
                size="sm"
                value={fallbackLlmId}
                onValueChange={onFallbackLlmIdChange}
                disabled={!canEdit}
                options={fallbackLlmOptions}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="space-y-1">
              <Label htmlFor="kb-temp" className="text-xs font-medium text-foreground">
                Temperature (0-2)
              </Label>
              <Input
                id="kb-temp"
                type="number"
                step="0.05"
                min={0}
                max={2}
                value={temperature}
                onChange={(e) => onTemperatureChange(Number(e.target.value))}
                disabled={!canEdit}
                className="tabular-nums"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="kb-max-tokens" className="text-xs font-medium text-foreground">
                Max Output Tokens
              </Label>
              <Input
                id="kb-max-tokens"
                type="number"
                min={64}
                max={32768}
                value={maxOutputTokens}
                onChange={(e) => onMaxOutputTokensChange(Number(e.target.value) || 0)}
                onBlur={(e) => {
                  const n = Number.parseInt(e.target.value, 10);
                  onMaxOutputTokensChange(
                    Number.isNaN(n) ? 2048 : Math.max(64, Math.min(32768, n))
                  );
                }}
                disabled={!canEdit}
                className="tabular-nums"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="kb-top-p" className="text-xs font-medium text-foreground">
                Top-P
              </Label>
              <Input
                id="kb-top-p"
                type="number"
                step="0.05"
                min={0.05}
                max={1}
                value={topP}
                onChange={(e) => onTopPChange(Number(e.target.value))}
                disabled={!canEdit}
                className="tabular-nums"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="kb-memory-turns" className="text-xs font-medium text-foreground">
                Memory Max Turns
              </Label>
              <Input
                id="kb-memory-turns"
                type="number"
                min={0}
                max={20}
                value={memoryMaxTurns}
                onChange={(e) => onMemoryMaxTurnsChange(Number(e.target.value) || 0)}
                disabled={!canEdit || !memoryEnabled}
                className="tabular-nums"
              />
            </div>
          </div>

          <PropertyList>
            <PropertyRow
              label="Multi-Turn Conversation Memory"
              description="Include recent conversation turns scoped strictly to (workspace, KB, session)."
              control={
                <Switch
                  aria-label="Enable multi-turn conversation memory"
                  checked={memoryEnabled}
                  onCheckedChange={onMemoryEnabledChange}
                  disabled={!canEdit}
                  size="sm"
                />
              }
            />
          </PropertyList>
        </SectionRow>
      </SectionGroup>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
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
              Retrieval and generation settings apply immediately to Playground and /v1 calls.
            </span>
          )}
        </div>
        {canEdit && (
          <Button
            type="button"
            size="sm"
            disabled={savingSettings}
            onClick={() => void onSaveSettings()}
            className="cursor-pointer"
          >
            {savingSettings ? (
              <Loader2 className="animate-spin" aria-hidden="true" />
            ) : (
              <Save aria-hidden="true" />
            )}
            Save Retrieval &amp; LLM Settings
          </Button>
        )}
      </div>
    </div>
  );
}
