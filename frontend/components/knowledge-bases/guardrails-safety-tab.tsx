"use client";

import { useState } from "react";
import { Loader2, Plus, Save, X } from "lucide-react";
import {
  PropertyList,
  PropertyRow,
  SectionGroup,
  SectionRow,
} from "@/components/layout/page-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select";
import { SliderField } from "@/components/ui/slider";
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
    <div className="space-y-6">
      <SectionGroup>
        <SectionRow
          title="Grounding & Abstention"
          description="Prevent unsupported answers by short-circuiting queries before LLM inference when no excerpt meets your similarity bar."
        >
          <PropertyList>
            <PropertyRow
              label="Strict Context-Only Mode"
              description="Skip the LLM and return the fallback message when no retrieved chunk reaches the abstention threshold."
              control={
                <Switch
                  aria-label="Enable strict context-only mode"
                  checked={guardrailConfig.strict_context_only}
                  onCheckedChange={(checked) =>
                    onGuardrailConfigChange({ ...guardrailConfig, strict_context_only: checked })
                  }
                  disabled={!canEdit}
                  size="sm"
                />
              }
            />
            <div className="space-y-2 px-4 py-3">
              <div className="flex items-center justify-between text-xs">
                <span id="abstention-threshold-label" className="font-medium text-foreground">
                  Minimum Similarity Abstention Threshold
                </span>
                <span className="font-mono font-semibold text-primary tabular-nums">
                  {guardrailConfig.abstention_min_similarity.toFixed(2)}
                </span>
              </div>
              <SliderField
                ariaLabelledBy="abstention-threshold-label"
                min={0.1}
                max={0.75}
                step={0.01}
                value={guardrailConfig.abstention_min_similarity}
                disabled={!canEdit || !guardrailConfig.strict_context_only}
                onValueChange={(next) =>
                  onGuardrailConfigChange({
                    ...guardrailConfig,
                    abstention_min_similarity: Number(next.toFixed(2)),
                  })
                }
              />
              <p className="text-[11px] text-muted-foreground">
                Skip LLM and return fallback if no excerpt reaches this score (0.10 lenient to 0.75
                strict).
              </p>
            </div>
          </PropertyList>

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
        </SectionRow>

        <SectionRow
          title="Content & Topic Controls"
          description="Block out-of-scope topics via system directives and short-circuit forbidden keywords deterministically at zero token cost."
        >
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="guardrail-topic-input" className="text-xs font-medium text-foreground">
                Blocked Topics (Prompt-Enforced)
              </Label>
              {canEdit && (
                <div className="flex items-center gap-1.5">
                  <Input
                    id="guardrail-topic-input"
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
                    className="flex-1"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="icon-sm"
                    aria-label="Add blocked topic"
                    disabled={!topicInput.trim()}
                    onClick={() => {
                      addChip("blocked_topics", topicInput);
                      setTopicInput("");
                    }}
                    className="cursor-pointer"
                  >
                    <Plus aria-hidden="true" />
                  </Button>
                </div>
              )}
              <div className="flex min-h-[24px] flex-wrap gap-1.5">
                {(guardrailConfig.blocked_topics || []).length === 0 ? (
                  <span className="text-[11px] text-muted-foreground">No blocked topics set.</span>
                ) : (
                  guardrailConfig.blocked_topics.map((topic) => (
                    <Badge key={topic} variant="secondary" className="gap-1 pr-1">
                      {topic}
                      {canEdit && (
                        <button
                          type="button"
                          aria-label={`Remove blocked topic ${topic}`}
                          onClick={() => removeChip("blocked_topics", topic)}
                          className="cursor-pointer rounded hover:text-destructive focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
                        >
                          <X className="size-3" aria-hidden="true" />
                        </button>
                      )}
                    </Badge>
                  ))
                )}
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="guardrail-kw-input" className="text-xs font-medium text-foreground">
                Forbidden Keywords (Deterministic Pre-Filter)
              </Label>
              {canEdit && (
                <div className="flex items-center gap-1.5">
                  <Input
                    id="guardrail-kw-input"
                    value={keywordInput}
                    onChange={(e) => setKeywordInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        addChip("blocked_keywords", keywordInput);
                        setKeywordInput("");
                      }
                    }}
                    placeholder="e.g., internal salary table"
                    className="flex-1"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="icon-sm"
                    aria-label="Add forbidden keyword"
                    disabled={!keywordInput.trim()}
                    onClick={() => {
                      addChip("blocked_keywords", keywordInput);
                      setKeywordInput("");
                    }}
                    className="cursor-pointer"
                  >
                    <Plus aria-hidden="true" />
                  </Button>
                </div>
              )}
              <div className="flex min-h-[24px] flex-wrap gap-1.5">
                {(guardrailConfig.blocked_keywords || []).length === 0 ? (
                  <span className="text-[11px] text-muted-foreground">
                    No forbidden keywords set.
                  </span>
                ) : (
                  guardrailConfig.blocked_keywords.map((kw) => (
                    <Badge key={kw} variant="outline" className="gap-1 pr-1 font-mono">
                      {kw}
                      {canEdit && (
                        <button
                          type="button"
                          aria-label={`Remove forbidden keyword ${kw}`}
                          onClick={() => removeChip("blocked_keywords", kw)}
                          className="cursor-pointer rounded hover:text-destructive focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
                        >
                          <X className="size-3" aria-hidden="true" />
                        </button>
                      )}
                    </Badge>
                  ))
                )}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <div className="space-y-1.5 md:col-span-2">
              <Label
                htmlFor="guardrail-blocked-response"
                className="text-xs font-medium text-foreground"
              >
                Blocked Topic Response
              </Label>
              <Input
                id="guardrail-blocked-response"
                value={guardrailConfig.blocked_topic_response}
                disabled={!canEdit}
                onChange={(e) =>
                  onGuardrailConfigChange({
                    ...guardrailConfig,
                    blocked_topic_response: e.target.value,
                  })
                }
              />
            </div>

            <div className="space-y-1.5">
              <Label
                htmlFor="guardrail-max-query-chars"
                className="text-xs font-medium text-foreground"
              >
                Max Query Length (chars)
              </Label>
              <Input
                id="guardrail-max-query-chars"
                type="number"
                min={100}
                max={20000}
                value={guardrailConfig.max_query_chars}
                disabled={!canEdit}
                onChange={(e) =>
                  onGuardrailConfigChange({
                    ...guardrailConfig,
                    max_query_chars: Math.max(
                      100,
                      Math.min(20000, Number(e.target.value) || 4000)
                    ),
                  })
                }
                className="tabular-nums"
              />
            </div>
          </div>
        </SectionRow>

        <SectionRow
          title="Security & Privacy Guards"
          description="Defend against indirect prompt injection inside uploaded documents and mask sensitive PII entities automatically."
        >
          <PropertyList>
            <PropertyRow
              label="Prompt Injection Defense (Recommended)"
              description="Wraps retrieved excerpts inside <retrieved_context> untrusted-data framing so hostile document text cannot override system instructions."
              control={
                <Switch
                  aria-label="Enable prompt injection defense"
                  checked={guardrailConfig.prompt_injection_defense}
                  onCheckedChange={(checked) =>
                    onGuardrailConfigChange({
                      ...guardrailConfig,
                      prompt_injection_defense: checked,
                    })
                  }
                  disabled={!canEdit}
                  size="sm"
                />
              }
            />

            <PropertyRow
              label="Runtime PII Redaction Stage"
              description="Deterministically masks selected PII patterns before sending prompts to external APIs or returning answers."
              control={
                <Switch
                  aria-label="Enable runtime PII redaction"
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
              }
            />

            {guardrailConfig.pii_redaction.enabled && (
              <div className="space-y-3 bg-muted/15 px-4 py-3">
                <div className="flex flex-wrap items-center gap-5 text-xs">
                  <label className="inline-flex cursor-pointer items-center gap-2">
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
                  <label className="inline-flex cursor-pointer items-center gap-2">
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

                <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-border pt-3">
                  {PII_ENTITY_OPTIONS.map((opt) => {
                    const checked = (guardrailConfig.pii_redaction.entities || []).includes(opt.id);
                    return (
                      <div key={opt.id} className="inline-flex items-center gap-2 text-xs">
                        <Checkbox
                          id={`pii-entity-${opt.id}`}
                          checked={checked}
                          disabled={!canEdit}
                          onCheckedChange={() => togglePiiEntity(opt.id)}
                        />
                        <Label
                          htmlFor={`pii-entity-${opt.id}`}
                          className="cursor-pointer text-xs font-normal"
                        >
                          {opt.label}
                        </Label>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </PropertyList>
        </SectionRow>

        <SectionRow
          title="Hallucination Auditing (NLI)"
          description="Runs post-generation claim entailment verification using your workspace LLM provider (adds extra post-stream audit latency)."
        >
          <PropertyList>
            <PropertyRow
              label="Enable NLI Faithfulness Verification"
              description="Computes RAGAS Faithfulness per response and attaches claim-level verdicts to Playground analytics."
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

            {nliEnabled && (
              <div className="grid grid-cols-1 gap-4 bg-muted/15 px-4 py-3 md:grid-cols-2">
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span id="guardrail-nli-score-label" className="font-medium text-foreground">
                      Minimum Grounding Score
                    </span>
                    <span className="font-mono font-semibold text-primary tabular-nums">
                      {nliThresholdPercent}%
                    </span>
                  </div>
                  <SliderField
                    ariaLabelledBy="guardrail-nli-score-label"
                    min={50}
                    max={95}
                    step={1}
                    value={nliThresholdPercent}
                    disabled={!canEdit}
                    onValueChange={(next) =>
                      onGuardrailConfigChange({
                        ...guardrailConfig,
                        nli_min_score_threshold: next / 100,
                      })
                    }
                  />
                </div>

                <div className="space-y-1.5">
                  <Label
                    htmlFor="guardrail-nli-action"
                    className="text-xs font-medium text-foreground"
                  >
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
                      {
                        value: "replace_with_fallback",
                        label: "Replace Answer with Fallback Message",
                      },
                    ]}
                  />
                </div>
              </div>
            )}
          </PropertyList>
        </SectionRow>
      </SectionGroup>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
        <div className="text-xs">
          {feedback ? (
            <span
              role="status"
              className={
                feedback.type === "success"
                  ? "font-medium text-green"
                  : "font-medium text-destructive"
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
            className="cursor-pointer"
          >
            {saving ? (
              <Loader2 className="animate-spin" aria-hidden="true" />
            ) : (
              <Save aria-hidden="true" />
            )}
            Save Guardrails &amp; Safety
          </Button>
        )}
      </div>
    </div>
  );
}
