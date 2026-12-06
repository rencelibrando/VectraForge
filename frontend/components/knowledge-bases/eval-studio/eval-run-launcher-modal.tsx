"use client";

import React, { useState } from "react";
import { Loader2, Play, ShieldCheck } from "lucide-react";
import { StatusBanner } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { apiFetch, ApiError } from "@/lib/api-client";
import type {
  EvalDataset,
  EvalRun,
  EvalRunMode,
  KnowledgeBase,
  LLMConnection,
  RerankerType,
} from "@/types/rag-contracts";

interface EvalRunLauncherModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  kb: KnowledgeBase;
  datasets: EvalDataset[];
  runs: EvalRun[];
  chatConnections: LLMConnection[];
  defaultDatasetId?: string | null;
  onLaunched: (run: EvalRun) => Promise<void> | void;
}

export function EvalRunLauncherModal({
  open,
  onOpenChange,
  kb,
  datasets,
  runs,
  chatConnections,
  defaultDatasetId = null,
  onLaunched,
}: EvalRunLauncherModalProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && (
        <EvalRunLauncherForm
          key={`${kb.id}-${defaultDatasetId || datasets[0]?.id || ""}`}
          kb={kb}
          datasets={datasets}
          runs={runs}
          chatConnections={chatConnections}
          defaultDatasetId={defaultDatasetId}
          onClose={() => onOpenChange(false)}
          onLaunched={onLaunched}
        />
      )}
    </Dialog>
  );
}

interface EvalRunLauncherFormProps {
  kb: KnowledgeBase;
  datasets: EvalDataset[];
  runs: EvalRun[];
  chatConnections: LLMConnection[];
  defaultDatasetId: string | null;
  onClose: () => void;
  onLaunched: (run: EvalRun) => Promise<void> | void;
}

function EvalRunLauncherForm({
  kb,
  datasets,
  runs,
  chatConnections,
  defaultDatasetId,
  onClose,
  onLaunched,
}: EvalRunLauncherFormProps) {
  const initialDatasetId =
    (defaultDatasetId && datasets.some((d) => d.id === defaultDatasetId) && defaultDatasetId) ||
    datasets[0]?.id ||
    "";
  const [datasetId, setDatasetId] = useState(initialDatasetId);
  const [name, setName] = useState("");
  const [mode, setMode] = useState<EvalRunMode>("full_rag");
  const [baselineRunId, setBaselineRunId] = useState("");
  const [llmConnectionId, setLlmConnectionId] = useState(kb.default_llm_connection_id || "");
  const [judgeLlmConnectionId, setJudgeLlmConnectionId] = useState(
    kb.default_llm_connection_id || ""
  );

  const [topK, setTopK] = useState(String(kb.retrieval_config?.top_k ?? 8));
  const [minSimilarity, setMinSimilarity] = useState(
    String(kb.retrieval_config?.min_similarity ?? 0.25)
  );
  const [reranker, setReranker] = useState<RerankerType>(
    (kb.retrieval_config?.reranker as RerankerType) || "none"
  );
  const [queryRewriteEnabled, setQueryRewriteEnabled] = useState(
    Boolean(kb.retrieval_config?.query_rewrite?.enabled ?? false)
  );
  const [neighborWindow, setNeighborWindow] = useState<0 | 1 | 2>(
    kb.retrieval_config?.neighbor_window === 1 || kb.retrieval_config?.neighbor_window === 2
      ? kb.retrieval_config.neighbor_window
      : 0
  );
  const [mmrEnabled, setMmrEnabled] = useState(
    Boolean(kb.retrieval_config?.mmr_enabled ?? false)
  );
  const [nliEnabled, setNliEnabled] = useState(
    Boolean(kb.retrieval_config?.nli_grounding_enabled ?? false)
  );
  const [temperature, setTemperature] = useState(
    String(kb.generation_config?.temperature ?? 0.2)
  );
  const [systemPromptOverride, setSystemPromptOverride] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const completedRuns = runs.filter((r) => r.status === "completed");
  const llmOptions = [
    { value: "", label: "Workspace Default LLM" },
    ...chatConnections.map((c) => ({ value: c.id, label: `${c.name} (${c.model_id})` })),
  ];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!datasetId) {
      setErrorMsg("Please select an evaluation dataset.");
      return;
    }

    const parsedTopK = Number(topK);
    const parsedMinSim = Number(minSimilarity);
    const parsedTemp = Number(temperature);
    if (!Number.isInteger(parsedTopK) || parsedTopK < 1 || parsedTopK > 50) {
      setErrorMsg("Top K must be an integer between 1 and 50.");
      return;
    }
    if (!Number.isFinite(parsedMinSim) || parsedMinSim < 0 || parsedMinSim > 1) {
      setErrorMsg("Min similarity must be between 0.0 and 1.0.");
      return;
    }
    if (!Number.isFinite(parsedTemp) || parsedTemp < 0 || parsedTemp > 2) {
      setErrorMsg("Temperature must be between 0.0 and 2.0.");
      return;
    }

    setSubmitting(true);
    try {
      const configOverrides: Record<string, unknown> = {
        retrieval_config: {
          top_k: parsedTopK,
          min_similarity: parsedMinSim,
          reranker,
          rerank_enabled: reranker !== "none",
          neighbor_window: neighborWindow,
          mmr_enabled: mmrEnabled,
          nli_grounding_enabled: nliEnabled,
          query_rewrite: {
            enabled: queryRewriteEnabled,
            multi_query_count: kb.retrieval_config?.query_rewrite?.multi_query_count ?? 1,
            llm_connection_id: kb.retrieval_config?.query_rewrite?.llm_connection_id ?? null,
          },
        },
        generation_config: {
          temperature: parsedTemp,
        },
      };
      if (systemPromptOverride.trim()) {
        configOverrides.system_prompt = systemPromptOverride.trim();
      }

      const res = await apiFetch<{ run: EvalRun }>(`/api/kbs/${kb.id}/eval-runs`, {
        method: "POST",
        json: {
          dataset_id: datasetId,
          name: name.trim() || undefined,
          mode,
          baseline_run_id: baselineRunId || null,
          llm_connection_id: mode === "full_rag" && llmConnectionId ? llmConnectionId : null,
          judge_llm_connection_id:
            mode === "full_rag" && judgeLlmConnectionId ? judgeLlmConnectionId : null,
          config_overrides: configOverrides,
        },
      });
      await onLaunched(res.run);
      onClose();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError || err instanceof Error
          ? err.message
          : "Failed to launch evaluation run."
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <DialogContent className="sm:max-w-2xl rounded-2xl border-border bg-card">
      <form onSubmit={handleSubmit} className="flex flex-col min-h-0 gap-4">
        <DialogHeader>
          <DialogTitle>Launch Evaluation Run</DialogTitle>
          <DialogDescription className="text-xs">
            Benchmark retrieval and generation quality with isolated candidate settings.
          </DialogDescription>
        </DialogHeader>

        <DialogBody className="space-y-4">
          {errorMsg && <StatusBanner variant="error">{errorMsg}</StatusBanner>}

          <div className="rounded-xl border border-border bg-muted/25 px-3 py-2.5 flex items-start gap-2 text-[11px] text-muted-foreground">
            <ShieldCheck className="w-4 h-4 text-green shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              Ephemeral overrides execute in isolation with semantic cache bypassed and never
              mutate your live Knowledge Base configuration.
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label className="text-xs font-medium">Dataset</Label>
              <SelectField
                ariaLabel="Evaluation dataset"
                value={datasetId}
                onValueChange={setDatasetId}
                options={datasets.map((d) => ({
                  value: d.id,
                  label: `${d.name} (${d.case_count} cases)`,
                }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="eval-run-name" className="text-xs font-medium">
                Run Name (Optional)
              </Label>
              <Input
                id="eval-run-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Cohere Rerank + Window 1"
                className="h-9 text-xs rounded-xl"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label className="text-xs font-medium">Evaluation Mode</Label>
              <SelectField
                ariaLabel="Evaluation mode"
                value={mode}
                onValueChange={(val) => setMode(val as EvalRunMode)}
                options={[
                  { value: "full_rag", label: "Full RAG (Retrieval + LLM + Judge)" },
                  { value: "retrieval_only", label: "Retrieval Only (Fast, Zero LLM Cost)" },
                ]}
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs font-medium">Baseline Run (Optional)</Label>
              <SelectField
                ariaLabel="Baseline run"
                value={baselineRunId}
                onValueChange={setBaselineRunId}
                options={[
                  { value: "", label: "None" },
                  ...completedRuns.map((r) => ({ value: r.id, label: r.name })),
                ]}
              />
            </div>
          </div>

          {mode === "full_rag" && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label className="text-xs font-medium">Candidate Generation LLM</Label>
                <SelectField
                  ariaLabel="Candidate generation LLM"
                  value={llmConnectionId}
                  onValueChange={setLlmConnectionId}
                  options={llmOptions}
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs font-medium">LLM-as-a-Judge Connection</Label>
                <SelectField
                  ariaLabel="Judge LLM connection"
                  value={judgeLlmConnectionId}
                  onValueChange={setJudgeLlmConnectionId}
                  options={llmOptions}
                />
              </div>
            </div>
          )}

          <div className="rounded-xl border border-border p-3.5 space-y-3 bg-muted/10">
            <p className="text-xs font-semibold text-foreground">
              Ephemeral Pipeline Overrides (Optional)
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
              <div className="space-y-1">
                <Label htmlFor="ov-top-k" className="text-[11px]">
                  Top K
                </Label>
                <Input
                  id="ov-top-k"
                  type="number"
                  min={1}
                  max={50}
                  value={topK}
                  onChange={(e) => setTopK(e.target.value)}
                  className="h-8 text-xs rounded-lg"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="ov-min-sim" className="text-[11px]">
                  Min Similarity
                </Label>
                <Input
                  id="ov-min-sim"
                  type="number"
                  step="0.05"
                  min={0}
                  max={1}
                  value={minSimilarity}
                  onChange={(e) => setMinSimilarity(e.target.value)}
                  className="h-8 text-xs rounded-lg"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-[11px]">Reranker</Label>
                <SelectField
                  size="sm"
                  ariaLabel="Reranker override"
                  value={reranker}
                  onValueChange={(v) => setReranker(v as RerankerType)}
                  options={[
                    { value: "none", label: "None" },
                    { value: "cohere", label: "Cohere" },
                    { value: "jina", label: "Jina" },
                    { value: "cross-encoder", label: "Cross-Encoder" },
                  ]}
                />
              </div>
              <div className="space-y-1">
                <Label className="text-[11px]">Neighbor Window</Label>
                <SelectField
                  size="sm"
                  ariaLabel="Neighbor window override"
                  value={String(neighborWindow)}
                  onValueChange={(v) => setNeighborWindow(Number(v) as 0 | 1 | 2)}
                  options={[
                    { value: "0", label: "0 (Off)" },
                    { value: "1", label: "+/- 1 chunk" },
                    { value: "2", label: "+/- 2 chunks" },
                  ]}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
              <label className="flex items-center justify-between gap-2 rounded-lg border border-border/80 bg-card px-2.5 py-2 text-xs cursor-pointer">
                <span>Query Rewrite</span>
                <Switch
                  size="sm"
                  checked={queryRewriteEnabled}
                  onCheckedChange={setQueryRewriteEnabled}
                />
              </label>
              <label className="flex items-center justify-between gap-2 rounded-lg border border-border/80 bg-card px-2.5 py-2 text-xs cursor-pointer">
                <span>MMR Diversity</span>
                <Switch size="sm" checked={mmrEnabled} onCheckedChange={setMmrEnabled} />
              </label>
              <label className="flex items-center justify-between gap-2 rounded-lg border border-border/80 bg-card px-2.5 py-2 text-xs cursor-pointer">
                <span>NLI Grounding</span>
                <Switch size="sm" checked={nliEnabled} onCheckedChange={setNliEnabled} />
              </label>
            </div>

            {mode === "full_rag" && (
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 pt-1">
                <div className="space-y-1">
                  <Label htmlFor="ov-temp" className="text-[11px]">
                    Temperature
                  </Label>
                  <Input
                    id="ov-temp"
                    type="number"
                    step="0.1"
                    min={0}
                    max={2}
                    value={temperature}
                    onChange={(e) => setTemperature(e.target.value)}
                    className="h-8 text-xs rounded-lg"
                  />
                </div>
                <div className="sm:col-span-3 space-y-1">
                  <Label htmlFor="ov-sys-prompt" className="text-[11px]">
                    System Prompt Override (leave blank to use live prompt)
                  </Label>
                  <Textarea
                    id="ov-sys-prompt"
                    rows={2}
                    value={systemPromptOverride}
                    onChange={(e) => setSystemPromptOverride(e.target.value)}
                    placeholder="Optional candidate system prompt..."
                    className="text-xs rounded-lg"
                  />
                </div>
              </div>
            )}
          </div>
        </DialogBody>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            className="rounded-xl h-9 text-xs cursor-pointer"
          >
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={submitting || !datasetId}
            className="rounded-xl h-9 text-xs cursor-pointer"
          >
            {submitting ? (
              <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" aria-hidden="true" />
            ) : (
              <Play className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
            )}
            Launch Eval Run
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
