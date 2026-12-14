"use client";

import { useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ExternalLink,
  Loader2,
  Plus,
  RotateCcw,
  Save,
  Trash2,
} from "lucide-react";
import {
  DataTableShell,
  SectionGroup,
  SectionRow,
  StatusBanner,
} from "@/components/layout/page-shell";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  DEFAULT_KB_SYSTEM_PROMPT,
  INDUSTRY_PROMPT_TEMPLATES,
  MAX_SYSTEM_PROMPT_CHARS,
  MIN_SYSTEM_PROMPT_CHARS,
  PROMPT_TEMPLATE_VARIABLES,
  assemblePromptPreview,
  estimateTokenCount,
  type IndustryPromptTemplate,
} from "@/lib/kb-prompt-templates";
import type {
  CitationStyle,
  GuardrailConfig,
  OutputFormat,
  PromptConfig,
  PromptTone,
} from "@/types/rag-contracts";

const PRESET_LANGUAGES = [
  { value: "match_user", label: "Match User Language" },
  { value: "English", label: "English" },
  { value: "Tagalog/Filipino", label: "Tagalog / Filipino" },
  { value: "Spanish", label: "Spanish" },
  { value: "Japanese", label: "Japanese" },
  { value: "__custom__", label: "Custom Language…" },
];

interface PromptPersonaTabProps {
  kbName: string;
  workspaceName?: string;
  canEdit: boolean;
  systemPrompt: string;
  onSystemPromptChange: (value: string) => void;
  promptConfig: PromptConfig;
  onPromptConfigChange: (next: PromptConfig) => void;
  guardrailConfig: GuardrailConfig;
  contextWindowTokens?: number | null;
  saving: boolean;
  feedback: { type: "success" | "error"; message: string } | null;
  onSave: () => Promise<boolean>;
  onSaveAndTest: () => Promise<void>;
}

export function PromptPersonaTab({
  kbName,
  workspaceName,
  canEdit,
  systemPrompt,
  onSystemPromptChange,
  promptConfig,
  onPromptConfigChange,
  guardrailConfig,
  contextWindowTokens = null,
  saving,
  feedback,
  onSave,
  onSaveAndTest,
}: PromptPersonaTabProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [newStarterPrompt, setNewStarterPrompt] = useState("");

  const isPresetLang = PRESET_LANGUAGES.some(
    (opt) => opt.value !== "__custom__" && opt.value === promptConfig.response_language
  );
  const [customLangMode, setCustomLangMode] = useState(!isPresetLang);

  const promptTokens = useMemo(() => estimateTokenCount(systemPrompt), [systemPrompt]);

  const assembledPreview = useMemo(
    () =>
      assemblePromptPreview({
        systemPrompt,
        promptConfig,
        guardrailConfig,
        kbName,
        workspaceName,
      }),
    [systemPrompt, promptConfig, guardrailConfig, kbName, workspaceName]
  );

  const assembledTokens = useMemo(
    () => estimateTokenCount(assembledPreview),
    [assembledPreview]
  );

  const applyTemplate = (tpl: IndustryPromptTemplate) => {
    if (!canEdit) return;
    onSystemPromptChange(tpl.system_prompt);
    onPromptConfigChange({
      ...promptConfig,
      assistant_name: tpl.prompt_config.assistant_name ?? promptConfig.assistant_name,
      tone: tpl.prompt_config.tone ?? promptConfig.tone,
      output_format: tpl.prompt_config.output_format ?? promptConfig.output_format,
      citation_style: tpl.prompt_config.citation_style ?? promptConfig.citation_style,
      disclaimer_text: tpl.prompt_config.disclaimer_text ?? "",
      starter_prompts: [...tpl.starter_prompts],
    });
  };

  const insertVariable = (token: string) => {
    if (!canEdit) return;
    const el = textareaRef.current;
    if (!el) {
      onSystemPromptChange(`${systemPrompt}${systemPrompt.endsWith(" ") ? "" : " "}${token}`);
      return;
    }
    const start = el.selectionStart ?? systemPrompt.length;
    const end = el.selectionEnd ?? systemPrompt.length;
    const updated = `${systemPrompt.slice(0, start)}${token}${systemPrompt.slice(end)}`;
    onSystemPromptChange(updated);
    requestAnimationFrame(() => {
      el.focus();
      const cursor = start + token.length;
      el.setSelectionRange(cursor, cursor);
    });
  };

  const handleAddStarterPrompt = () => {
    const trimmed = newStarterPrompt.trim();
    if (!trimmed || promptConfig.starter_prompts.length >= 6) return;
    onPromptConfigChange({
      ...promptConfig,
      starter_prompts: [...promptConfig.starter_prompts, trimmed.slice(0, 200)],
    });
    setNewStarterPrompt("");
  };

  const moveStarterPrompt = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= promptConfig.starter_prompts.length) return;
    const next = [...promptConfig.starter_prompts];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    onPromptConfigChange({ ...promptConfig, starter_prompts: next });
  };

  const removeStarterPrompt = (index: number) => {
    onPromptConfigChange({
      ...promptConfig,
      starter_prompts: promptConfig.starter_prompts.filter((_, i) => i !== index),
    });
  };

  return (
    <div className="space-y-6">
      <SectionGroup>
        <SectionRow
          title="System Prompt & Templates"
          description="Apply a domain preset or tailor your Knowledge Base persona with safe template variables."
          meta={
            canEdit ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => onSystemPromptChange(DEFAULT_KB_SYSTEM_PROMPT)}
                className="cursor-pointer"
              >
                <RotateCcw aria-hidden="true" />
                Reset to Default
              </Button>
            ) : undefined
          }
        >
          <div className="grid grid-cols-1 divide-y divide-border overflow-hidden rounded-lg border border-border bg-card sm:grid-cols-2 lg:grid-cols-5 lg:divide-x lg:divide-y-0">
            {INDUSTRY_PROMPT_TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                disabled={!canEdit}
                onClick={() => applyTemplate(tpl)}
                className="cursor-pointer space-y-1 px-3 py-2.5 text-left transition-colors outline-none hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:ring-inset disabled:cursor-not-allowed disabled:opacity-60"
              >
                <p className="text-xs font-semibold text-foreground">{tpl.name}</p>
                <p className="line-clamp-2 text-[11px] leading-snug text-muted-foreground">
                  {tpl.tagline}
                </p>
              </button>
            ))}
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label htmlFor="kb-system-prompt" className="text-xs font-medium text-foreground">
                System Prompt Instructions
              </Label>
              <div className="flex items-center gap-2 font-mono text-[11px] text-muted-foreground tabular-nums">
                <span
                  className={
                    systemPrompt.trim().length > MAX_SYSTEM_PROMPT_CHARS ||
                    (systemPrompt.trim().length > 0 &&
                      systemPrompt.trim().length < MIN_SYSTEM_PROMPT_CHARS)
                      ? "font-semibold text-destructive"
                      : undefined
                  }
                >
                  {systemPrompt.length.toLocaleString()} / {MAX_SYSTEM_PROMPT_CHARS.toLocaleString()} chars
                </span>
                <span>&middot;</span>
                <span>~{promptTokens.toLocaleString()} tokens</span>
              </div>
            </div>

            {contextWindowTokens &&
              promptTokens > Math.floor(contextWindowTokens * 0.25) && (
                <StatusBanner variant="warning">
                  Your system prompt (~{promptTokens.toLocaleString()} tokens) uses more than 25% of
                  the active LLM context window ({contextWindowTokens.toLocaleString()} tokens),
                  which leaves less room for retrieved chunks and conversation history.
                </StatusBanner>
              )}

            <Textarea
              id="kb-system-prompt"
              ref={textareaRef}
              rows={5}
              value={systemPrompt}
              onChange={(e) => onSystemPromptChange(e.target.value)}
              disabled={!canEdit}
              placeholder={DEFAULT_KB_SYSTEM_PROMPT}
              className="text-xs sm:text-[13px]"
            />

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-[11px] text-muted-foreground">Insert variable:</span>
              {PROMPT_TEMPLATE_VARIABLES.map((v) => (
                <button
                  key={v.token}
                  type="button"
                  disabled={!canEdit}
                  title={v.description}
                  onClick={() => insertVariable(v.token)}
                  className="cursor-pointer rounded border border-border bg-muted/40 px-2 py-0.5 font-mono text-[11px] text-foreground transition-colors hover:border-primary/40 hover:bg-primary/10 hover:text-primary disabled:opacity-50"
                >
                  {v.token}
                </button>
              ))}
            </div>
          </div>
        </SectionRow>

        <SectionRow
          title="Brand & Response Style"
          description="Declarative persona directives appended automatically to the system prompt at runtime."
        >
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="prompt-assistant-name" className="text-xs font-medium text-foreground">
                Assistant Name
              </Label>
              <Input
                id="prompt-assistant-name"
                value={promptConfig.assistant_name}
                onChange={(e) =>
                  onPromptConfigChange({ ...promptConfig, assistant_name: e.target.value })
                }
                disabled={!canEdit}
                placeholder="Knowledge Assistant"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="prompt-company-name" className="text-xs font-medium text-foreground">
                Company Name
              </Label>
              <Input
                id="prompt-company-name"
                value={promptConfig.company_name}
                onChange={(e) =>
                  onPromptConfigChange({ ...promptConfig, company_name: e.target.value })
                }
                disabled={!canEdit}
                placeholder={workspaceName || "Acme Corporation"}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="prompt-tone" className="text-xs font-medium text-foreground">
                Tone
              </Label>
              <SelectField
                id="prompt-tone"
                size="sm"
                value={promptConfig.tone}
                onValueChange={(val) =>
                  onPromptConfigChange({ ...promptConfig, tone: val as PromptTone })
                }
                disabled={!canEdit}
                options={[
                  { value: "professional", label: "Professional" },
                  { value: "friendly", label: "Friendly" },
                  { value: "concise", label: "Concise" },
                  { value: "technical", label: "Technical" },
                  { value: "formal", label: "Formal" },
                ]}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="prompt-format" className="text-xs font-medium text-foreground">
                Output Format
              </Label>
              <SelectField
                id="prompt-format"
                size="sm"
                value={promptConfig.output_format}
                onValueChange={(val) =>
                  onPromptConfigChange({
                    ...promptConfig,
                    output_format: val as OutputFormat,
                  })
                }
                disabled={!canEdit}
                options={[
                  { value: "markdown", label: "Markdown" },
                  { value: "bullet_points", label: "Bullet Points" },
                  { value: "plain_text", label: "Plain Text" },
                ]}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="prompt-language" className="text-xs font-medium text-foreground">
                Response Language
              </Label>
              <SelectField
                id="prompt-language"
                size="sm"
                value={customLangMode ? "__custom__" : promptConfig.response_language}
                onValueChange={(val) => {
                  if (val === "__custom__") {
                    setCustomLangMode(true);
                  } else {
                    setCustomLangMode(false);
                    onPromptConfigChange({ ...promptConfig, response_language: val });
                  }
                }}
                disabled={!canEdit}
                options={PRESET_LANGUAGES}
              />
              {customLangMode && (
                <Input
                  value={
                    promptConfig.response_language === "match_user"
                      ? ""
                      : promptConfig.response_language
                  }
                  onChange={(e) =>
                    onPromptConfigChange({
                      ...promptConfig,
                      response_language: e.target.value || "match_user",
                    })
                  }
                  disabled={!canEdit}
                  aria-label="Custom response language"
                  placeholder="Enter custom language (e.g., French)"
                  className="mt-1.5"
                />
              )}
            </div>

            <div className="space-y-1.5">
              <Label
                htmlFor="prompt-citation-style"
                className="text-xs font-medium text-foreground"
              >
                Citation Style
              </Label>
              <SelectField
                id="prompt-citation-style"
                size="sm"
                value={promptConfig.citation_style}
                onValueChange={(val) =>
                  onPromptConfigChange({
                    ...promptConfig,
                    citation_style: val as CitationStyle,
                  })
                }
                disabled={!canEdit}
                options={[
                  { value: "inline_brackets", label: "Inline [1]" },
                  { value: "footnotes", label: "Footnotes" },
                  { value: "source_list_only", label: "Source List Only" },
                  { value: "hidden", label: "Hidden" },
                ]}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="prompt-disclaimer" className="text-xs font-medium text-foreground">
              Optional Response Disclaimer / Footer
            </Label>
            <Input
              id="prompt-disclaimer"
              value={promptConfig.disclaimer_text}
              onChange={(e) =>
                onPromptConfigChange({ ...promptConfig, disclaimer_text: e.target.value })
              }
              disabled={!canEdit}
              placeholder="Optional note appended below generated answers (e.g., Verify exceptions with HR)."
            />
          </div>
        </SectionRow>

        <SectionRow
          title="Starter Prompts"
          description="Configure up to 6 clickable questions shown in Playground and exposed via KB config."
          badge={
            <Badge variant="secondary" className="font-mono tabular-nums">
              {promptConfig.starter_prompts.length} / 6
            </Badge>
          }
        >
          {canEdit && promptConfig.starter_prompts.length < 6 && (
            <div className="flex items-center gap-2">
              <Input
                value={newStarterPrompt}
                onChange={(e) => setNewStarterPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleAddStarterPrompt();
                  }
                }}
                aria-label="New starter question"
                placeholder="Add a starter question (e.g., What is our PTO approval process?)"
                className="flex-1"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!newStarterPrompt.trim()}
                onClick={handleAddStarterPrompt}
                className="cursor-pointer"
              >
                <Plus aria-hidden="true" />
                Add
              </Button>
            </div>
          )}

          <DataTableShell
            empty={promptConfig.starter_prompts.length === 0}
            emptyState={
              <p className="text-xs text-muted-foreground">
                No custom starter prompts yet. Playground will show default questions until you add
                custom prompts here.
              </p>
            }
          >
            <div className="divide-y divide-border">
              {promptConfig.starter_prompts.map((item, idx) => (
                <div
                  key={`${idx}-${item.slice(0, 20)}`}
                  className="flex items-center gap-2 px-3.5 py-2"
                >
                  <span className="w-5 shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
                    {idx + 1}.
                  </span>
                  <span className="min-w-0 flex-1 truncate text-xs text-foreground">{item}</span>
                  {canEdit && (
                    <div className="flex shrink-0 items-center gap-0.5">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        disabled={idx === 0}
                        onClick={() => moveStarterPrompt(idx, -1)}
                        className="cursor-pointer"
                        aria-label={`Move starter prompt ${idx + 1} up`}
                      >
                        <ArrowUp aria-hidden="true" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        disabled={idx === promptConfig.starter_prompts.length - 1}
                        onClick={() => moveStarterPrompt(idx, 1)}
                        className="cursor-pointer"
                        aria-label={`Move starter prompt ${idx + 1} down`}
                      >
                        <ArrowDown aria-hidden="true" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        onClick={() => removeStarterPrompt(idx)}
                        className="cursor-pointer text-muted-foreground hover:text-destructive"
                        aria-label={`Remove starter prompt ${idx + 1}`}
                      >
                        <Trash2 aria-hidden="true" />
                      </Button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </DataTableShell>
        </SectionRow>

        <SectionRow
          title="Assembled Prompt Preview"
          description="Inspect the exact system instructions sent to your chat model after variable substitution and guardrail directives."
          badge={
            <Badge variant="outline" className="font-mono tabular-nums">
              ~{assembledTokens.toLocaleString()} tokens
            </Badge>
          }
        >
          <div className="rounded-lg border border-border bg-card px-4">
            <Accordion>
              <AccordionItem value="assembled-preview">
                <AccordionTrigger>Expand compiled system prompt</AccordionTrigger>
                <AccordionContent>
                  <pre className="overflow-x-auto rounded-md border border-border bg-muted/25 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap text-foreground">
                    {assembledPreview}
                  </pre>
                </AccordionContent>
              </AccordionItem>
            </Accordion>
          </div>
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
              {canEdit
                ? "Prompt and persona changes apply immediately to Playground and /v1 API chat."
                : "Read-only view (editor, admin, or owner role required to modify)."}
            </span>
          )}
        </div>
        {canEdit && (
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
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
              Save Prompt
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={saving}
              onClick={() => void onSaveAndTest()}
              className="cursor-pointer"
            >
              <ExternalLink aria-hidden="true" />
              Save &amp; Test in Playground
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
