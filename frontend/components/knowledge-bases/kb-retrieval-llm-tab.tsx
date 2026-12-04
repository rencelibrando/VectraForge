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
import type { LLMConnection, RerankerType } from "@/types/rag-contracts";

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
  defaultFilterPairs: Array<{ key: string; value: string }>;
  onDefaultFilterPairsChange: React.Dispatch<
    React.SetStateAction<Array<{ key: string; value: string }>>
  >;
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
  defaultFilterPairs,
  onDefaultFilterPairsChange,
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

          <label className="inline-flex items-center gap-2.5 text-xs text-foreground cursor-pointer">
            <Switch
              checked={nliEnabled}
              onCheckedChange={onNliEnabledChange}
              disabled={!canEdit}
              size="sm"
            />
            <span>
              Enable optional NLI Faithfulness verification (adds post-generation audit latency)
            </span>
          </label>

          <div className="space-y-2 pt-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-muted-foreground">
                Default Metadata Filter (merged automatically into all KB searches)
              </span>
              {canEdit && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    onDefaultFilterPairsChange((prev) => [...prev, { key: "", value: "" }])
                  }
                  className="h-7 px-2 text-xs rounded-lg cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5 mr-1" aria-hidden="true" />
                  Add Filter Pair
                </Button>
              )}
            </div>

            {defaultFilterPairs.length > 0 && (
              <div className="space-y-2">
                {defaultFilterPairs.map((pair, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <Input
                      value={pair.key}
                      disabled={!canEdit}
                      aria-label={`Default filter key ${idx + 1}`}
                      onChange={(e) =>
                        onDefaultFilterPairsChange((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, key: e.target.value } : item))
                        )
                      }
                      placeholder="Metadata key"
                      className="rounded-xl h-8 text-xs"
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
                      placeholder="Value"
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
