"use client";

import { useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Loader2,
  Plus,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
} from "lucide-react";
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
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  DEFAULT_KB_SYSTEM_PROMPT,
  INDUSTRY_PROMPT_TEMPLATES,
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
  saving,
  feedback,
  onSave,
  onSaveAndTest,
}: PromptPersonaTabProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [newStarterPrompt, setNewStarterPrompt] = useState("");
  const [previewOpen, setPreviewOpen] = useState(false);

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
    <div className="space-y-4">
      {/* Starter Industry Templates */}
      <Card className="rounded-2xl border-border/80 bg-card shadow-xs">
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-sm font-semibold flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-primary" />
                System Prompt &amp; Industry Templates
              </CardTitle>
              <CardDescription className="text-xs">
                Apply a domain preset or tailor your Knowledge Base persona with safe template
                variables.
              </CardDescription>
            </div>
            {canEdit && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onSystemPromptChange(DEFAULT_KB_SYSTEM_PROMPT)}
                className="rounded-xl h-8 px-3 text-xs cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5 mr-1.5" />
                Reset to Default
              </Button>
            )}
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2">
            {INDUSTRY_PROMPT_TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                disabled={!canEdit}
                onClick={() => applyTemplate(tpl)}
                className="text-left rounded-xl border border-border/80 bg-muted/20 hover:border-primary/50 hover:bg-accent/40 p-2.5 transition-colors disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer space-y-1"
              >
                <p className="text-xs font-semibold text-foreground">{tpl.name}</p>
                <p className="text-[11px] text-muted-foreground leading-snug line-clamp-2">
                  {tpl.tagline}
                </p>
              </button>
            ))}
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs font-medium text-foreground">
                System Prompt Instructions
              </label>
              <div className="flex items-center gap-2 text-[11px] font-mono text-muted-foreground">
                <span>{systemPrompt.length.toLocaleString()} / 8,000 chars</span>
                <span>·</span>
                <span>~{promptTokens.toLocaleString()} tokens</span>
              </div>
            </div>

            <Textarea
              ref={textareaRef}
              rows={5}
              value={systemPrompt}
              onChange={(e) => onSystemPromptChange(e.target.value)}
              disabled={!canEdit}
              aria-label="System Prompt Instructions"
              placeholder={DEFAULT_KB_SYSTEM_PROMPT}
              className="text-xs sm:text-sm"
            />

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-muted-foreground mr-1">Insert variable:</span>
              {PROMPT_TEMPLATE_VARIABLES.map((v) => (
                <button
                  key={v.token}
                  type="button"
                  disabled={!canEdit}
                  title={v.description}
                  onClick={() => insertVariable(v.token)}
                  className="rounded-lg border border-border/80 bg-muted/40 hover:bg-primary/10 hover:border-primary/40 hover:text-primary px-2 py-0.5 text-[11px] font-mono text-foreground transition-colors disabled:opacity-50 cursor-pointer"
                >
                  {v.token}
                </button>
              ))}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Brand, Tone, Output Format, Citations & Disclaimer */}
      <Card className="rounded-2xl border-border/80 bg-card shadow-xs">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-semibold">Brand &amp; Response Style</CardTitle>
          <CardDescription className="text-xs">
            Declarative persona directives appended automatically to the system prompt at runtime.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
            <div className="space-y-1">
              <label className="text-xs font-medium text-foreground">Assistant Name</label>
              <Input
                value={promptConfig.assistant_name}
                onChange={(e) =>
                  onPromptConfigChange({ ...promptConfig, assistant_name: e.target.value })
                }
                disabled={!canEdit}
                placeholder="Knowledge Assistant"
                className="rounded-xl h-9 text-xs"
              />
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-foreground">Company Name</label>
              <Input
                value={promptConfig.company_name}
                onChange={(e) =>
                  onPromptConfigChange({ ...promptConfig, company_name: e.target.value })
                }
                disabled={!canEdit}
                placeholder={workspaceName || "Acme Corporation"}
                className="rounded-xl h-9 text-xs"
              />
            </div>

            <div className="space-y-1">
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

            <div className="space-y-1">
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

            <div className="space-y-1">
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
                  className="rounded-xl h-8 text-xs mt-1.5"
                />
              )}
            </div>

            <div className="space-y-1">
              <Label htmlFor="prompt-citation-style" className="text-xs font-medium text-foreground">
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

          <div className="space-y-1">
            <label className="text-xs font-medium text-foreground">
              Optional Response Disclaimer / Footer
            </label>
            <Input
              value={promptConfig.disclaimer_text}
              onChange={(e) =>
                onPromptConfigChange({ ...promptConfig, disclaimer_text: e.target.value })
              }
              disabled={!canEdit}
              placeholder="Optional note appended below generated answers (e.g., Verify exceptions with HR)."
              className="rounded-xl h-9 text-xs"
            />
          </div>
        </CardContent>
      </Card>

      {/* Starter Prompts Editor */}
      <Card className="rounded-2xl border-border/80 bg-card shadow-xs">
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="text-sm font-semibold">Starter Prompts</CardTitle>
              <CardDescription className="text-xs">
                Configure up to 6 clickable questions shown in Playground and exposed via KB config.
              </CardDescription>
            </div>
            <Badge variant="secondary" className="font-mono text-[11px]">
              {promptConfig.starter_prompts.length} / 6
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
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
                placeholder="Add a starter question (e.g., What is our PTO approval process?)"
                className="rounded-xl h-9 text-xs flex-1"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!newStarterPrompt.trim()}
                onClick={handleAddStarterPrompt}
                className="rounded-xl h-9 px-3 text-xs cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5 mr-1" />
                Add
              </Button>
            </div>
          )}

          {promptConfig.starter_prompts.length === 0 ? (
            <p className="text-xs text-muted-foreground rounded-xl border border-dashed border-border p-3 text-center">
              No custom starter prompts yet. Playground will show default questions until you add
              custom prompts here.
            </p>
          ) : (
            <div className="space-y-1.5">
              {promptConfig.starter_prompts.map((item, idx) => (
                <div
                  key={`${idx}-${item.slice(0, 20)}`}
                  className="flex items-center gap-2 rounded-xl border border-border/70 bg-muted/20 px-3 py-2"
                >
                  <span className="text-[11px] font-mono text-muted-foreground w-5 shrink-0">
                    {idx + 1}.
                  </span>
                  <span className="text-xs text-foreground flex-1 min-w-0 truncate">{item}</span>
                  {canEdit && (
                    <div className="flex items-center gap-0.5 shrink-0">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={idx === 0}
                        onClick={() => moveStarterPrompt(idx, -1)}
                        className="h-7 w-7 p-0 cursor-pointer"
                        title="Move up"
                      >
                        <ArrowUp className="w-3 h-3" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={idx === promptConfig.starter_prompts.length - 1}
                        onClick={() => moveStarterPrompt(idx, 1)}
                        className="h-7 w-7 p-0 cursor-pointer"
                        title="Move down"
                      >
                        <ArrowDown className="w-3 h-3" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => removeStarterPrompt(idx)}
                        className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive cursor-pointer"
                        title="Remove"
                      >
                        <Trash2 className="w-3 h-3" />
                      </Button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Live Assembled Prompt Preview (Collapsible) */}
      <Card className="rounded-2xl border-border/80 bg-card shadow-xs">
        <CardHeader className="pb-3">
          <button
            type="button"
            aria-expanded={previewOpen}
            onClick={() => setPreviewOpen((prev) => !prev)}
            className="w-full flex items-center justify-between text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-lg"
          >
            <div className="flex items-center gap-2">
              {previewOpen ? (
                <ChevronDown className="w-4 h-4 text-muted-foreground" aria-hidden="true" />
              ) : (
                <ChevronRight className="w-4 h-4 text-muted-foreground" aria-hidden="true" />
              )}
              <CardTitle className="text-sm font-semibold">Live Assembled Prompt Preview</CardTitle>
            </div>
            <Badge variant="outline" className="font-mono text-[10px]">
              ~{assembledTokens.toLocaleString()} tokens total
            </Badge>
          </button>
        </CardHeader>
        {previewOpen && (
          <CardContent className="pt-0 pb-4">
            <pre className="rounded-xl border border-border/70 bg-muted/30 p-3.5 text-xs font-mono whitespace-pre-wrap text-foreground leading-relaxed overflow-x-auto">
              {assembledPreview}
            </pre>
          </CardContent>
        )}
      </Card>

      {/* Dedicated Prompt Save Action Bar */}
      <Card className="rounded-2xl border-border/80 bg-card shadow-xs">
        <CardFooter className="py-3.5 flex flex-wrap items-center justify-between gap-2 bg-muted/15">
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
                className="rounded-xl h-9 px-3.5 text-xs cursor-pointer"
              >
                {saving ? (
                  <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Save className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
                )}
                Save Prompt
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={saving}
                onClick={() => void onSaveAndTest()}
                className="rounded-xl h-9 px-3.5 text-xs cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
                Save &amp; Test in Playground
              </Button>
            </div>
          )}
        </CardFooter>
      </Card>
    </div>
  );
}
