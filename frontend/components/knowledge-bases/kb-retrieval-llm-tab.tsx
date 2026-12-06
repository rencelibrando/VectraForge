"use client";

import React from "react";
import { Loader2, Plus, Save, Settings2, X } from "lucide-react";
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
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  FILTER_OPERATOR_OPTIONS,
  buildMetadataFilterFromRows,
  parseMetadataFilterToUiState,
  type MetadataFilterRowDraft,
} from "@/lib/retrieval-config";
import type {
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
  chatConnections: LLMConnection[];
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
  chatConnections,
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
  const defaultLlmOptions = [
    { value: "", label: "Inherit Workspace Default LLM" },
    ...chatConnections.map((conn) => ({
      value: conn.id,
      label: `${conn.name} (${conn.provider} · ${conn.model_id})`,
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

  return (
    <Card className="rounded-2xl border-border/80 bg-card shadow-xs">
      <CardHeader className="pb-3 border-b border-border/60">
        <CardTitle className="text-sm font-semibold flex items-center gap-2">
          <Settings2 className="w-4 h-4 text-primary" aria-hidden="true" />
          Retrieval, Metadata Filtering &amp; LLM Generation
        </CardTitle>
        <CardDescription className="text-xs">
          Declarative per-KB settings applied automatically in RAG Playground and{" "}
          <code className="font-mono">/v1</code> API calls.
        </CardDescription>
      </CardHeader>

      <CardContent className="pt-5 space-y-6">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <Label htmlFor="kb-edit-name" className="text-xs font-medium text-foreground">
              Knowledge Base Name
            </Label>
            <Input
              id="kb-edit-name"
              value={editName}
              onChange={(e) => onEditNameChange(e.target.value)}
              disabled={!canEdit}
              className="rounded-xl h-9 text-xs"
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
              className="rounded-xl h-9 text-xs"
            />
          </div>
        </div>

        <div className="space-y-3 pt-2 border-t border-border/60">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Hybrid Search &amp; Reranking
          </h3>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            <div className="space-y-1">
              <Label htmlFor="kb-top-k" className="text-[11px] text-muted-foreground">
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
                className="rounded-xl h-8 text-xs"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="kb-vector-w" className="text-[11px] text-muted-foreground">
                Vector Weight
              </Label>
              <Input
                id="kb-vector-w"
                type="number"
                step="0.1"
                min={0}
                max={2}
                value={vectorWeight}
                onChange={(e) => onVectorWeightChange(Number(e.target.value))}
                disabled={!canEdit}
                className="rounded-xl h-8 text-xs"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="kb-fts-w" className="text-[11px] text-muted-foreground">
                FTS Weight
              </Label>
              <Input
                id="kb-fts-w"
                type="number"
                step="0.1"
                min={0}
                max={2}
                value={ftsWeight}
                onChange={(e) => onFtsWeightChange(Number(e.target.value))}
                disabled={!canEdit}
                className="rounded-xl h-8 text-xs"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="kb-rrf-k" className="text-[11px] text-muted-foreground">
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
                className="rounded-xl h-8 text-xs"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="kb-min-sim" className="text-[11px] text-muted-foreground">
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
                className="rounded-xl h-8 text-xs"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="kb-reranker" className="text-[11px] text-muted-foreground">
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

          <div className="flex flex-wrap items-center gap-5 pt-1">
            <label className="inline-flex items-center gap-2.5 text-xs text-foreground cursor-pointer">
              <Switch
                checked={nliEnabled}
                onCheckedChange={onNliEnabledChange}
                disabled={!canEdit}
                size="sm"
              />
              <span>
                Enable NLI Faithfulness verification (adds post-generation audit latency)
              </span>
            </label>
            <label className="inline-flex items-center gap-2.5 text-xs text-foreground cursor-pointer">
              <Switch
                checked={excludeExpiredDocuments}
                onCheckedChange={onExcludeExpiredDocumentsChange}
                disabled={!canEdit}
                size="sm"
              />
              <span>Exclude expired &amp; archived documents from retrieval</span>
            </label>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 pt-3 border-t border-border/50">
            <div className="rounded-xl border border-border/70 bg-muted/20 p-3.5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-foreground">Query Rewriting</span>
                <Switch
                  checked={queryRewriteConfig.enabled}
                  onCheckedChange={(checked) =>
                    onQueryRewriteConfigChange({ ...queryRewriteConfig, enabled: checked })
                  }
                  disabled={!canEdit}
                  size="sm"
                />
              </div>
              <div className="space-y-2">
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
                    disabled={!canEdit || !queryRewriteConfig.enabled}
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
                    disabled={!canEdit || !queryRewriteConfig.enabled}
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
            </div>

            <div className="rounded-xl border border-border/70 bg-muted/20 p-3.5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-foreground">Semantic Cache</span>
                <Switch
                  checked={semanticCacheConfig.enabled}
                  onCheckedChange={(checked) =>
                    onSemanticCacheConfigChange({ ...semanticCacheConfig, enabled: checked })
                  }
                  disabled={!canEdit}
                  size="sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <Label htmlFor="kb-cache-sim" className="text-[11px] text-muted-foreground">
                    Similarity (0.90-0.99)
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
                    disabled={!canEdit || !semanticCacheConfig.enabled}
                    className="rounded-xl h-8 text-xs"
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
                    disabled={!canEdit || !semanticCacheConfig.enabled}
                    className="rounded-xl h-8 text-xs"
                  />
                </div>
              </div>
              <label className="inline-flex items-center gap-2 text-[11px] text-muted-foreground cursor-pointer">
                <Switch
                  checked={semanticCacheConfig.cache_multi_turn}
                  onCheckedChange={(checked) =>
                    onSemanticCacheConfigChange({
                      ...semanticCacheConfig,
                      cache_multi_turn: checked,
                    })
                  }
                  disabled={!canEdit || !semanticCacheConfig.enabled}
                  size="sm"
                />
                <span>Cache multi-turn rewritten queries</span>
              </label>
            </div>

            <div className="rounded-xl border border-border/70 bg-muted/20 p-3.5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-foreground">
                  Context Expansion &amp; MMR
                </span>
                <Switch
                  checked={mmrEnabled}
                  onCheckedChange={onMmrEnabledChange}
                  disabled={!canEdit}
                  size="sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <Label htmlFor="kb-neighbor-win" className="text-[11px] text-muted-foreground">
                    Neighbor Window
                  </Label>
                  <SelectField
                    id="kb-neighbor-win"
                    size="sm"
                    value={String(neighborWindow)}
                    onValueChange={(val) =>
                      onNeighborWindowChange((Number(val) === 2 ? 2 : Number(val) === 1 ? 1 : 0))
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
                    className="rounded-xl h-8 text-xs"
                  />
                </div>
              </div>
            </div>
          </div>

          <div className="space-y-2 pt-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-muted-foreground">
                Default Metadata Filter DSL (merged automatically into all KB searches)
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant={defaultFilterMode === "builder" ? "secondary" : "ghost"}
                  size="sm"
                  onClick={() => {
                    if (defaultFilterMode !== "builder") {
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
                    }
                  }}
                  className="h-7 px-2.5 text-[11px] rounded-lg cursor-pointer"
                >
                  Rule Builder
                </Button>
                <Button
                  type="button"
                  variant={defaultFilterMode === "json" ? "secondary" : "ghost"}
                  size="sm"
                  onClick={() => {
                    if (defaultFilterMode !== "json") {
                      const obj = buildMetadataFilterFromRows(defaultFilterPairs);
                      onDefaultFilterJsonChange(obj ? JSON.stringify(obj, null, 2) : "");
                      onDefaultFilterModeChange("json");
                    }
                  }}
                  className="h-7 px-2.5 text-[11px] rounded-lg cursor-pointer"
                >
                  JSON DSL
                </Button>
                {canEdit && defaultFilterMode === "builder" && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      onDefaultFilterPairsChange((prev) => [
                        ...prev,
                        { key: "", op: "$eq", value: "" },
                      ])
                    }
                    className="h-7 px-2 text-xs rounded-lg cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5 mr-1" aria-hidden="true" />
                    Add Rule
                  </Button>
                )}
              </div>
            </div>

            {defaultFilterMode === "json" ? (
              <div className="space-y-1.5">
                <Textarea
                  aria-label="Default metadata filter JSON DSL"
                  value={defaultFilterJson}
                  disabled={!canEdit}
                  onChange={(e) => onDefaultFilterJsonChange(e.target.value)}
                  placeholder='{"$and": [{"department": "hr"}, {"year": {"$gte": 2024}}]}'
                  className="min-h-[92px] rounded-xl font-mono text-xs"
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
            ) : (
              defaultFilterPairs.length > 0 && (
                <div className="space-y-2">
                  {defaultFilterPairs.map((pair, idx) => (
                    <div key={idx} className="grid grid-cols-1 sm:grid-cols-[1fr_170px_1fr_auto] gap-2 items-center">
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
                        className="rounded-xl h-8 text-xs"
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
                        className="rounded-xl h-8 text-xs"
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
                          className="text-muted-foreground hover:text-destructive cursor-pointer shrink-0"
                        >
                          <X className="w-3.5 h-3.5" aria-hidden="true" />
                        </Button>
                      )}
                    </div>
                  ))}
                </div>
              )
            )}
          </div>
        </div>

        <div className="space-y-3 pt-2 border-t border-border/60">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            LLM &amp; Generation Defaults
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="kb-default-llm" className="text-[11px] text-muted-foreground">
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
              <Label htmlFor="kb-fallback-llm" className="text-[11px] text-muted-foreground">
                Fallback LLM Connection (Automatic Failover on 429/5xx/Timeout)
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

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="space-y-1">
              <Label htmlFor="kb-temp" className="text-[11px] text-muted-foreground">
                Temperature (0 to 2)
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
                className="rounded-xl h-8 text-xs"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="kb-max-tokens" className="text-[11px] text-muted-foreground">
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
                className="rounded-xl h-8 text-xs"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="kb-top-p" className="text-[11px] text-muted-foreground">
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
                className="rounded-xl h-8 text-xs"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="kb-memory-turns" className="text-[11px] text-muted-foreground">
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
                className="rounded-xl h-8 text-xs"
              />
            </div>
          </div>

          <label className="inline-flex items-center gap-2.5 text-xs text-foreground cursor-pointer">
            <Switch
              checked={memoryEnabled}
              onCheckedChange={onMemoryEnabledChange}
              disabled={!canEdit}
              size="sm"
            />
            <span>
              Include multi-turn conversation memory scoped strictly to (workspace, KB, session)
            </span>
          </label>
        </div>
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
            className="rounded-xl h-9 px-4 cursor-pointer"
          >
            {savingSettings ? (
              <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" aria-hidden="true" />
            ) : (
              <Save className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
            )}
            Save Retrieval &amp; LLM Settings
          </Button>
        )}
      </CardFooter>
    </Card>
  );
}
