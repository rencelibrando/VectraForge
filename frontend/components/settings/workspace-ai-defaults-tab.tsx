"use client";

import React, { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { useAuth } from "@/context/auth-context";
import { useWorkspace } from "@/context/workspace-context";
import { apiFetch } from "@/lib/api-client";
import {
  ReadOnlyNotice,
  SectionGroup,
  SectionRow,
  StatusBanner,
} from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { EmbeddingModel, Workspace } from "@/types/rag-contracts";

const GUARDRAIL_PRESET_OPTIONS = [
  { value: "balanced", label: "Balanced: Context-grounded with helpful tone" },
  {
    value: "strict_enterprise",
    label: "Strict Enterprise: Context-only with high abstention",
  },
  {
    value: "support_friendly",
    label: "Customer Support: Friendly escalation and citations",
  },
  {
    value: "compliance",
    label: "Strict Compliance: PII redaction and faithfulness checks",
  },
];

const PROMPT_VARIABLES = [
  "{{company_name}}",
  "{{kb_name}}",
  "{{assistant_name}}",
  "{{current_date}}",
  "{{response_language}}",
];

interface AiDefaultsFormProps {
  workspace: Workspace;
  canAdmin: boolean;
  activeRole: string | null;
  embeddingModels: EmbeddingModel[];
  onUpdate: (
    workspaceId: string,
    payload: { settings?: Record<string, unknown> }
  ) => Promise<Workspace>;
}

function WorkspaceAiDefaultsForm({
  workspace,
  canAdmin,
  activeRole,
  embeddingModels,
  onUpdate,
}: AiDefaultsFormProps) {
  const settings = workspace.settings || {};
  const [companyName, setCompanyName] = useState(
    typeof settings.company_name === "string" ? settings.company_name : ""
  );
  const [defaultEmbeddingId, setDefaultEmbeddingId] = useState(
    typeof settings.default_embedding_model_id === "string"
      ? settings.default_embedding_model_id
      : ""
  );
  const [defaultGuardrailPreset, setDefaultGuardrailPreset] = useState(
    typeof settings.default_guardrail_preset === "string"
      ? settings.default_guardrail_preset
      : "balanced"
  );
  const [defaultSystemPrompt, setDefaultSystemPrompt] = useState(
    typeof settings.default_system_prompt === "string" ? settings.default_system_prompt : ""
  );
  const [aiSaving, setAiSaving] = useState(false);
  const [aiFeedback, setAiFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  const embeddingOptions = [
    { value: "", label: "No workspace default (select per Knowledge Base)" },
    ...embeddingModels.map((m) => ({
      value: m.id,
      label: `${m.display_name} (${m.dimensions}d, ${m.deployment_type.replace("_", " ")})`,
    })),
  ];

  const handleSaveAiDefaults = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canAdmin) return;
    setAiSaving(true);
    setAiFeedback(null);
    try {
      await onUpdate(workspace.id, {
        settings: {
          company_name: companyName.trim() || undefined,
          default_embedding_model_id: defaultEmbeddingId || null,
          default_guardrail_preset: defaultGuardrailPreset || "balanced",
          default_system_prompt: defaultSystemPrompt.trim() || null,
        },
      });
      setAiFeedback({ type: "success", message: "Workspace AI defaults updated." });
    } catch (err) {
      setAiFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to save AI defaults.",
      });
    } finally {
      setAiSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      {!canAdmin && (
        <ReadOnlyNotice roleLabel={activeRole} scope="workspace AI defaults" />
      )}

      <SectionGroup>
        <SectionRow
          title="AI & Prompt Defaults"
          description="Inherited by new knowledge bases created inside this workspace. Individual KBs can override any of these defaults."
        >
          <form onSubmit={handleSaveAiDefaults} className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="ws-ai-company">Company / Brand Name</Label>
                <Input
                  id="ws-ai-company"
                  value={companyName}
                  onChange={(e) => setCompanyName(e.target.value)}
                  disabled={!canAdmin || aiSaving}
                  placeholder="Used for {{company_name}} variable"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="ws-ai-guardrail">Default Guardrail Preset</Label>
                <SelectField
                  id="ws-ai-guardrail"
                  value={defaultGuardrailPreset}
                  onValueChange={setDefaultGuardrailPreset}
                  disabled={!canAdmin || aiSaving}
                  options={GUARDRAIL_PRESET_OPTIONS}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="ws-ai-embed">Default Embedding Model</Label>
              <SelectField
                id="ws-ai-embed"
                value={defaultEmbeddingId}
                onValueChange={setDefaultEmbeddingId}
                disabled={!canAdmin || aiSaving}
                options={embeddingOptions}
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label htmlFor="ws-ai-prompt">Default System Prompt Template</Label>
                <span className="text-[11px] text-muted-foreground tabular-nums">
                  {defaultSystemPrompt.length} chars
                </span>
              </div>
              <Textarea
                id="ws-ai-prompt"
                value={defaultSystemPrompt}
                onChange={(e) => setDefaultSystemPrompt(e.target.value)}
                disabled={!canAdmin || aiSaving}
                rows={4}
                placeholder="You are the authoritative AI assistant for {{company_name}}. Answer strictly using the retrieved context…"
                className="font-mono text-xs leading-relaxed"
              />
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <span className="mr-1 text-[11px] text-muted-foreground">Insert variable:</span>
                {PROMPT_VARIABLES.map((tokenStr) => (
                  <button
                    key={tokenStr}
                    type="button"
                    disabled={!canAdmin || aiSaving}
                    onClick={() =>
                      setDefaultSystemPrompt((prev) =>
                        prev ? `${prev} ${tokenStr}` : tokenStr
                      )
                    }
                    className="cursor-pointer rounded-md border border-border bg-muted/50 px-2 py-0.5 font-mono text-[11px] text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                  >
                    {tokenStr}
                  </button>
                ))}
              </div>
            </div>

            {aiFeedback && (
              <StatusBanner variant={aiFeedback.type}>{aiFeedback.message}</StatusBanner>
            )}

            {canAdmin && (
              <div className="flex justify-end">
                <Button type="submit" size="sm" disabled={aiSaving}>
                  {aiSaving ? (
                    <>
                      <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                      Saving…
                    </>
                  ) : (
                    "Save AI Defaults"
                  )}
                </Button>
              </div>
            )}
          </form>
        </SectionRow>
      </SectionGroup>
    </div>
  );
}

export function WorkspaceAiDefaultsTab() {
  const { session, token } = useAuth();
  const authToken = token || session?.access_token || null;
  const { activeWorkspace, activeRole, canAdmin, updateWorkspace } = useWorkspace();
  const [embeddingModels, setEmbeddingModels] = useState<EmbeddingModel[]>([]);

  useEffect(() => {
    if (!authToken || !activeWorkspace?.id) return;
    let cancelled = false;
    apiFetch<{ models: EmbeddingModel[] }>("/api/models/embeddings", {
      token: authToken,
      workspaceId: activeWorkspace.id,
    })
      .then((res) => {
        if (!cancelled) {
          setEmbeddingModels(Array.isArray(res?.models) ? res.models : []);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [authToken, activeWorkspace?.id]);

  if (!activeWorkspace) {
    return (
      <div className="rounded-lg border border-border bg-card px-6 py-10 text-center text-sm text-muted-foreground">
        Select or create a workspace to manage AI defaults.
      </div>
    );
  }

  return (
    <WorkspaceAiDefaultsForm
      key={`${activeWorkspace.id}:${activeWorkspace.updated_at}`}
      workspace={activeWorkspace}
      canAdmin={canAdmin}
      activeRole={activeRole}
      embeddingModels={embeddingModels}
      onUpdate={updateWorkspace}
    />
  );
}
