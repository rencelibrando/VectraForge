"use client";

import { useState } from "react";
import { Loader2, Lock, Plus, Save, ShieldCheck, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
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
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import type { GuardrailConfig, NliOnFailAction, PiiEntityType } from "@/types/rag-contracts";

const PII_ENTITY_OPTIONS: Array<{ id: PiiEntityType; label: string }> = [
  { id: "email", label: "Email Addresses" },
  { id: "phone", label: "Phone Numbers" },
  { id: "credit_card", label: "Credit Card Numbers (Luhn)" },
  { id: "ssn_id", label: "SSN / Gov IDs" },
];

interface GuardrailsSafetyTabProps {
  canEdit: boolean;
  guardrailConfig: GuardrailConfig;
  onGuardrailConfigChange: (next: GuardrailConfig) => void;
  nliEnabled: boolean;
  onNliEnabledChange: (enabled: boolean) => void;
  saving: boolean;
  feedback: { type: "success" | "error"; message: string } | null;
  onSave: () => Promise<boolean>;
}

export function GuardrailsSafetyTab({
  canEdit,
  guardrailConfig,
  onGuardrailConfigChange,
  nliEnabled,
  onNliEnabledChange,
  saving,
  feedback,
  onSave,
}: GuardrailsSafetyTabProps) {
  const [topicInput, setTopicInput] = useState("");
  const [keywordInput, setKeywordInput] = useState("");

  const addChip = (field: "blocked_topics" | "blocked_keywords", raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    const existing = guardrailConfig[field] || [];
    if (existing.some((item) => item.toLowerCase() === trimmed.toLowerCase())) {
      return;
    }
    onGuardrailConfigChange({
      ...guardrailConfig,
      [field]: [...existing, trimmed],
    });
  };

  const removeChip = (field: "blocked_topics" | "blocked_keywords", value: string) => {
    onGuardrailConfigChange({
      ...guardrailConfig,
      [field]: (guardrailConfig[field] || []).filter((item) => item !== value),
    });
  };

  const togglePiiEntity = (entity: PiiEntityType) => {
    const current = guardrailConfig.pii_redaction.entities || [];
    const exists = current.includes(entity);
    const nextEntities = exists
      ? current.filter((item) => item !== entity)
      : [...current, entity];
    onGuardrailConfigChange({
      ...guardrailConfig,
      pii_redaction: {
        ...guardrailConfig.pii_redaction,
        entities: nextEntities,
      },
    });
  };

  const nliThresholdPercent = Math.round((guardrailConfig.nli_min_score_threshold ?? 0.8) * 100);

  return (
    <div className="space-y-4">
      {/* Grounding & Abstention */}
      <Card className="rounded-2xl border-border/80 bg-card shadow-xs">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-semibold flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-primary" />
            Grounding &amp; Abstention Guardrails
          </CardTitle>
          <CardDescription className="text-xs">
            Prevent unsupported answers by short-circuiting queries before LLM inference when no
            excerpt meets your similarity bar.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <label className="flex items-start gap-3 text-xs text-foreground cursor-pointer">
            <Switch
              checked={guardrailConfig.strict_context_only}
              onCheckedChange={(checked) =>
                onGuardrailConfigChange({ ...guardrailConfig, strict_context_only: checked })
              }
              disabled={!canEdit}
              size="sm"
            />
            <span className="space-y-0.5">
              <span className="font-medium block">Strict Context-Only Mode</span>
              <span className="text-muted-foreground block">
                Skip the LLM and return the fallback message when no retrieved chunk reaches the
                abstention similarity threshold.
              </span>
            </span>
          </label>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <label className="font-medium text-foreground">
                Minimum Similarity Abstention Threshold
              </label>
              <span className="font-mono text-primary font-semibold">
                {guardrailConfig.abstention_min_similarity.toFixed(2)}
              </span>
            </div>
            <input
              type="range"
              min={0.1}
              max={0.75}
              step={0.01}
              value={guardrailConfig.abstention_min_similarity}
              disabled={!canEdit || !guardrailConfig.strict_context_only}
              onChange={(e) =>
                onGuardrailConfigChange({
                  ...guardrailConfig,
                  abstention_min_similarity: Number(e.target.value),
                })
              }
              className="w-full accent-primary cursor-pointer disabled:opacity-50"
            />
            <p className="text-[11px] text-muted-foreground">
              Skip LLM and return fallback if no document excerpt matches at least this score
              (0.10 = lenient, 0.75 = very strict).
            </p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="guardrail-fallback-msg" className="text-xs font-medium text-foreground">
              Fallback / Escalation Message
            </Label>
            <Textarea
              id="guardrail-fallback-msg"
              rows={2}
              value={guardrailConfig.fallback_message}
              disabled={!canEdit}
              onChange={(e) =>
                onGuardrailConfigChange({ ...guardrailConfig, fallback_message: e.target.value })
              }
              className="text-xs"
            />
          </div>
        </CardContent>
      </Card>

      {/* Content & Topic Controls */}
      <Card className="rounded-2xl border-border/80 bg-card shadow-xs">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-semibold">Content &amp; Topic Controls</CardTitle>
          <CardDescription className="text-xs">
            Block out-of-scope topics via system directives and short-circuit forbidden keywords
            deterministically at zero token cost.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Blocked Topics */}
            <div className="space-y-2">
              <label className="text-xs font-medium text-foreground">
                Blocked Topics (Prompt-Enforced)
              </label>
              {canEdit && (
                <div className="flex items-center gap-1.5">
                  <Input
                    value={topicInput}
                    onChange={(e) => setTopicInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        addChip("blocked_topics", topicInput);
                        setTopicInput("");
                      }
                    }}
                    placeholder="e.g., competitor pricing, medical advice"
                    className="rounded-xl h-8.5 text-xs flex-1"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    aria-label="Add blocked topic"
                    disabled={!topicInput.trim()}
                    onClick={() => {
                      addChip("blocked_topics", topicInput);
                      setTopicInput("");
                    }}
                    className="rounded-xl h-8.5 px-2.5 text-xs cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  </Button>
                </div>
              )}
              <div className="flex flex-wrap gap-1.5 min-h-[28px]">
                {(guardrailConfig.blocked_topics || []).length === 0 ? (
                  <span className="text-[11px] text-muted-foreground">No blocked topics set.</span>
                ) : (
                  guardrailConfig.blocked_topics.map((topic) => (
                    <Badge key={topic} variant="secondary" className="text-[11px] gap-1 pr-1.5">
                      {topic}
                      {canEdit && (
                        <button
                          type="button"
                          aria-label={`Remove blocked topic ${topic}`}
                          onClick={() => removeChip("blocked_topics", topic)}
                          className="hover:text-destructive cursor-pointer rounded focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                        >
                          <X className="w-3 h-3" aria-hidden="true" />
                        </button>
                      )}
                    </Badge>
                  ))
                )}
              </div>
            </div>

            {/* Forbidden Keywords */}
            <div className="space-y-2">
              <label className="text-xs font-medium text-foreground">
                Forbidden Keywords (Deterministic Pre-Filter)
              </label>
              {canEdit && (
                <div className="flex items-center gap-1.5">
                  <Input
                    value={keywordInput}
                    onChange={(e) => setKeywordInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        addChip("blocked_keywords", keywordInput);
                        setKeywordInput("");
                      }
                    }}
                    aria-label="Forbidden keyword input"
                    placeholder="e.g., internal salary table"
                    className="rounded-xl h-8.5 text-xs flex-1"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    aria-label="Add forbidden keyword"
                    disabled={!keywordInput.trim()}
                    onClick={() => {
                      addChip("blocked_keywords", keywordInput);
                      setKeywordInput("");
                    }}
                    className="rounded-xl h-8.5 px-2.5 text-xs cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  </Button>
                </div>
              )}
              <div className="flex flex-wrap gap-1.5 min-h-[28px]">
                {(guardrailConfig.blocked_keywords || []).length === 0 ? (
                  <span className="text-[11px] text-muted-foreground">
                    No forbidden keywords set.
                  </span>
                ) : (
                  guardrailConfig.blocked_keywords.map((kw) => (
                    <Badge key={kw} variant="outline" className="text-[11px] gap-1 pr-1.5 font-mono">
                      {kw}
                      {canEdit && (
                        <button
                          type="button"
                          aria-label={`Remove forbidden keyword ${kw}`}
                          onClick={() => removeChip("blocked_keywords", kw)}
                          className="hover:text-destructive cursor-pointer rounded focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                        >
                          <X className="w-3 h-3" aria-hidden="true" />
                        </button>
                      )}
                    </Badge>
                  ))
                )}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
            <div className="md:col-span-2 space-y-1">
              <label className="text-xs font-medium text-foreground">Blocked Topic Response</label>
              <Input
                value={guardrailConfig.blocked_topic_response}
                disabled={!canEdit}
                onChange={(e) =>
                  onGuardrailConfigChange({
                    ...guardrailConfig,
                    blocked_topic_response: e.target.value,
                  })
                }
                className="rounded-xl h-9 text-xs"
              />
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-foreground">
                Max Query Length (chars)
              </label>
              <Input
                type="number"
                min={100}
                max={20000}
                value={guardrailConfig.max_query_chars}
                disabled={!canEdit}
                onChange={(e) =>
                  onGuardrailConfigChange({
                    ...guardrailConfig,
                    max_query_chars: Math.max(100, Math.min(20000, Number(e.target.value) || 4000)),
                  })
                }
                className="rounded-xl h-9 text-xs"
              />
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Security & Privacy Guards (Injection Defense & PII Redaction) */}
      <Card className="rounded-2xl border-border/80 bg-card shadow-xs">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-semibold flex items-center gap-2">
            <Lock className="w-4 h-4 text-primary" />
            Security &amp; Privacy Guards
          </CardTitle>
          <CardDescription className="text-xs">
            Defend against indirect prompt injection inside uploaded documents and mask sensitive
            PII entities automatically.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <label className="flex items-start gap-3 text-xs text-foreground cursor-pointer">
            <Switch
              checked={guardrailConfig.prompt_injection_defense}
              onCheckedChange={(checked) =>
                onGuardrailConfigChange({ ...guardrailConfig, prompt_injection_defense: checked })
              }
              disabled={!canEdit}
              size="sm"
            />
            <span className="space-y-0.5">
              <span className="font-medium block">Prompt Injection Defense (Recommended)</span>
              <span className="text-muted-foreground block">
                Wraps retrieved excerpts inside &lt;retrieved_context&gt; untrusted-data framing so
                hostile text inside PDFs cannot override your system instructions.
              </span>
            </span>
          </label>

          <div className="rounded-xl border border-border/70 bg-muted/20 p-3.5 space-y-3">
            <label className="flex items-center justify-between gap-3 text-xs text-foreground cursor-pointer">
              <span>
                <span className="font-semibold block">PII Redaction Stage</span>
                <span className="text-muted-foreground block text-[11px]">
                  Deterministically masks selected PII patterns before sending text to external APIs
                  or returning answers.
                </span>
              </span>
              <Switch
                checked={guardrailConfig.pii_redaction.enabled}
                onCheckedChange={(checked) =>
                  onGuardrailConfigChange({
                    ...guardrailConfig,
                    pii_redaction: { ...guardrailConfig.pii_redaction, enabled: checked },
                  })
                }
                disabled={!canEdit}
                size="sm"
              />
            </label>

            {guardrailConfig.pii_redaction.enabled && (
              <div className="space-y-3 pt-2 border-t border-border/60">
                <div className="flex flex-wrap items-center gap-4 text-xs">
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <Switch
                      checked={guardrailConfig.pii_redaction.redact_input}
                      onCheckedChange={(checked) =>
                        onGuardrailConfigChange({
                          ...guardrailConfig,
                          pii_redaction: {
                            ...guardrailConfig.pii_redaction,
                            redact_input: checked,
                          },
                        })
                      }
                      disabled={!canEdit}
                      size="sm"
                    />
                    <span>Redact User Input</span>
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <Switch
                      checked={guardrailConfig.pii_redaction.redact_output}
                      onCheckedChange={(checked) =>
                        onGuardrailConfigChange({
                          ...guardrailConfig,
                          pii_redaction: {
                            ...guardrailConfig.pii_redaction,
                            redact_output: checked,
                          },
                        })
                      }
                      disabled={!canEdit}
                      size="sm"
                    />
                    <span>Redact Model Output</span>
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                  {PII_ENTITY_OPTIONS.map((opt) => {
                    const checked = (guardrailConfig.pii_redaction.entities || []).includes(opt.id);
                    return (
                      <div
                        key={opt.id}
                        className="flex items-center gap-2 rounded-lg border border-border/70 bg-background/70 px-2.5 py-2 text-xs"
                      >
                        <Checkbox
                          id={`pii-entity-${opt.id}`}
                          checked={checked}
                          disabled={!canEdit}
                          onCheckedChange={() => togglePiiEntity(opt.id)}
                        />
                        <Label
                          htmlFor={`pii-entity-${opt.id}`}
                          className="text-xs font-normal cursor-pointer"
                        >
                          {opt.label}
                        </Label>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Hallucination Auditing (Optional NLI) */}
      <Card className="rounded-2xl border-border/80 bg-card shadow-xs">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-semibold">
            Hallucination Auditing (Optional NLI Grounding)
          </CardTitle>
          <CardDescription className="text-xs">
            Runs post-generation claim entailment verification using your workspace LLM provider
            (adds extra post-stream audit latency).
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <label className="flex items-start gap-3 text-xs text-foreground cursor-pointer">
            <Switch
              checked={nliEnabled}
              onCheckedChange={onNliEnabledChange}
              disabled={!canEdit}
              size="sm"
            />
            <span className="space-y-0.5">
              <span className="font-medium block">Enable NLI Faithfulness Verification</span>
              <span className="text-muted-foreground block">
                Computes RAGAS Faithfulness per response and attaches claim-level verdicts to
                Playground analytics.
              </span>
            </span>
          </label>

          {nliEnabled && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-border/60">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <Label htmlFor="guardrail-nli-score" className="font-medium text-foreground">
                    Minimum Grounding Score
                  </Label>
                  <span className="font-mono text-primary font-semibold">
                    {nliThresholdPercent}%
                  </span>
                </div>
                <input
                  id="guardrail-nli-score"
                  type="range"
                  min={50}
                  max={95}
                  step={1}
                  value={nliThresholdPercent}
                  disabled={!canEdit}
                  onChange={(e) =>
                    onGuardrailConfigChange({
                      ...guardrailConfig,
                      nli_min_score_threshold: Number(e.target.value) / 100,
                    })
                  }
                  className="w-full accent-primary cursor-pointer"
                />
              </div>

              <div className="space-y-1">
                <Label htmlFor="guardrail-nli-action" className="text-xs font-medium text-foreground">
                  On-Fail Action
                </Label>
                <SelectField
                  id="guardrail-nli-action"
                  size="sm"
                  value={guardrailConfig.nli_on_fail_action}
                  disabled={!canEdit}
                  onValueChange={(val) =>
                    onGuardrailConfigChange({
                      ...guardrailConfig,
                      nli_on_fail_action: val as NliOnFailAction,
                    })
                  }
                  options={[
                    { value: "warn", label: "Show Warning Badge (stream immediately)" },
                    { value: "replace_with_fallback", label: "Replace Answer with Fallback Message" },
                  ]}
                />
              </div>
            </div>
          )}
        </CardContent>

        <CardFooter className="border-t border-border/60 py-3.5 flex flex-wrap items-center justify-between gap-2 bg-muted/15">
          <div className="text-xs">
            {feedback ? (
              <span
                role="status"
                className={
                  feedback.type === "success"
                    ? "text-green font-medium"
                    : "text-destructive font-medium"
                }
              >
                {feedback.message}
              </span>
            ) : (
              <span className="text-muted-foreground">
                Guardrails are enforced server-side inside RagPipeline on every chat and API call.
              </span>
            )}
          </div>
          {canEdit && (
            <Button
              type="button"
              size="sm"
              disabled={saving}
              onClick={() => void onSave()}
              className="rounded-xl h-9 px-4 text-xs cursor-pointer"
            >
              {saving ? (
                <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
              ) : (
                <Save className="w-3.5 h-3.5 mr-1.5" />
              )}
              Save Guardrails &amp; Safety
            </Button>
          )}
        </CardFooter>
      </Card>
    </div>
  );
}
