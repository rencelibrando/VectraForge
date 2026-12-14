"use client";

import React, { useEffect, useState } from "react";
import { GitBranch, Loader2, RefreshCw } from "lucide-react";
import { useAuth } from "@/context/auth-context";
import { useWorkspace } from "@/context/workspace-context";
import { apiFetch } from "@/lib/api-client";
import { MAX_SYSTEM_PROMPT_CHARS } from "@/lib/kb-prompt-templates";
import {
  ReadOnlyNotice,
  SectionGroup,
  SectionRow,
  StatusBanner,
} from "@/components/layout/page-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import type {
  ChunkingStrategy,
  CitationStyle,
  ConfigInheritanceSection,
  EmbeddingModel,
  KnowledgeBase,
  LLMConnection,
  OutputFormat,
  PromptTone,
  RerankerType,
  Workspace,
  WorkspaceRagDefaults,
} from "@/types/rag-contracts";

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

const CHUNKING_STRATEGY_OPTIONS = [
  { value: "recursive", label: "Recursive Character" },
  { value: "heading", label: "Heading / Markdown Sections" },
  { value: "sentence", label: "Sentence Grouping" },
  { value: "fixed_words", label: "Fixed Word Windows" },
  { value: "parent_child", label: "Parent-Child Hierarchy" },
  { value: "sentence_window", label: "Sentence Window" },
  { value: "semantic", label: "Semantic Similarity Breakpoints" },
  { value: "structure_aware", label: "Structure-Aware (PDF / Legal Sections)" },
  { value: "proposition", label: "Proposition Extraction" },
];

const RERANKER_OPTIONS = [
  { value: "none", label: "None (RRF Only)" },
  { value: "cross-encoder", label: "Local Cross-Encoder" },
  { value: "cohere", label: "Cohere Rerank" },
  { value: "jina", label: "Jina Rerank" },
];

const TONE_OPTIONS = [
  { value: "professional", label: "Professional" },
  { value: "formal", label: "Formal" },
  { value: "technical", label: "Technical" },
  { value: "concise", label: "Concise" },
  { value: "friendly", label: "Friendly" },
];

const OUTPUT_FORMAT_OPTIONS = [
  { value: "markdown", label: "Markdown" },
  { value: "bullet_points", label: "Bullet Points" },
  { value: "plain_text", label: "Plain Text" },
];

const CITATION_STYLE_OPTIONS = [
  { value: "inline_brackets", label: "Inline Brackets [1]" },
  { value: "footnotes", label: "Footnotes" },
  { value: "source_list_only", label: "Source List Only" },
  { value: "hidden", label: "Hidden" },
];

const SYNC_SECTIONS: Array<{ key: ConfigInheritanceSection; label: string }> = [
  { key: "llm", label: "LLM & Connections" },
  { key: "prompt", label: "System Prompt & Persona" },
  { key: "retrieval", label: "Retrieval & Exact Match" },
  { key: "generation", label: "Generation Parameters" },
  { key: "guardrails", label: "Guardrails & Grounding" },
  { key: "processing", label: "Chunking & Ingestion Processing" },
];

interface SyncResponse {
  mode: "set_inherit" | "copy_values";
  sections: ConfigInheritanceSection[];
  updated_count: number;
}

interface AiDefaultsFormProps {
  workspace: Workspace;
  canAdmin: boolean;
  activeRole: string | null;
  authToken: string | null;
  embeddingModels: EmbeddingModel[];
  chatConnections: LLMConnection[];
  knowledgeBases: KnowledgeBase[];
  onRefreshKbs: () => Promise<KnowledgeBase[]>;
  onUpdate: (
    workspaceId: string,
    payload: { settings?: Record<string, unknown> }
  ) => Promise<Workspace>;
}

function WorkspaceAiDefaultsForm({
  workspace,
  canAdmin,
  activeRole,
  authToken,
  embeddingModels,
  chatConnections,
  knowledgeBases,
  onRefreshKbs,
  onUpdate,
}: AiDefaultsFormProps) {
  const settings = workspace.settings || {};
  const ragDefaults = (settings.rag_defaults || {}) as WorkspaceRagDefaults;
  const ragPrompt = ragDefaults.prompt?.prompt_config || {};
  const ragRet = ragDefaults.retrieval?.retrieval_config || {};
  const ragGen = ragDefaults.generation?.generation_config || {};
  const ragGuard = ragDefaults.guardrails?.guardrail_config || {};
  const ragProc = ragDefaults.processing || {};
  const ragProcCfg = ragProc.processing_config || {};

  // Identity & top-level workspace AI defaults
  const [companyName, setCompanyName] = useState(
    typeof settings.company_name === "string" ? settings.company_name : ""
  );
  const [defaultEmbeddingSelection, setDefaultEmbeddingSelection] = useState(() => {
    const modelId =
      typeof settings.default_embedding_model_id === "string"
        ? settings.default_embedding_model_id
        : "";
    const connId =
      typeof settings.default_embedding_connection_id === "string"
        ? settings.default_embedding_connection_id
        : "";
    return connId && modelId === "custom/openai-compatible" ? `${modelId}::${connId}` : modelId;
  });
  const [defaultGuardrailPreset, setDefaultGuardrailPreset] = useState(
    typeof settings.default_guardrail_preset === "string"
      ? settings.default_guardrail_preset
      : "balanced"
  );

  // LLM section
  const defaultChatConn = chatConnections.find((c) => c.is_default);
  const [defaultLlmId, setDefaultLlmId] = useState(
    ragDefaults.llm?.default_llm_connection_id ||
      (typeof settings.default_llm_connection_id === "string"
        ? settings.default_llm_connection_id
        : "") ||
      defaultChatConn?.id ||
      ""
  );
  const [fallbackLlmId, setFallbackLlmId] = useState(
    ragDefaults.llm?.fallback_llm_connection_id || ""
  );

  // Prompt section
  const [defaultSystemPrompt, setDefaultSystemPrompt] = useState(
    ragDefaults.prompt?.system_prompt ||
      (typeof settings.default_system_prompt === "string"
        ? settings.default_system_prompt
        : "") ||
      ""
  );
  const [assistantName, setAssistantName] = useState(
    typeof ragPrompt.assistant_name === "string" ? ragPrompt.assistant_name : "Vectra Assistant"
  );
  const [tone, setTone] = useState<PromptTone>(ragPrompt.tone || "professional");
  const [outputFormat, setOutputFormat] = useState<OutputFormat>(
    ragPrompt.output_format || "markdown"
  );
  const [citationStyle, setCitationStyle] = useState<CitationStyle>(
    ragPrompt.citation_style || "inline_brackets"
  );
  const [responseLanguage, setResponseLanguage] = useState(
    typeof ragPrompt.response_language === "string" ? ragPrompt.response_language : "auto"
  );

  // Retrieval section
  const [topK, setTopK] = useState(String(ragRet.top_k ?? 8));
  const [vectorWeight, setVectorWeight] = useState(String(ragRet.vector_weight ?? 0.65));
  const [ftsWeight, setFtsWeight] = useState(String(ragRet.fts_weight ?? 0.35));
  const [minSimilarity, setMinSimilarity] = useState(String(ragRet.min_similarity ?? 0.25));
  const [reranker, setReranker] = useState<RerankerType>(ragRet.reranker || "none");
  const [rerankEnabled, setRerankEnabled] = useState(Boolean(ragRet.rerank_enabled ?? false));
  const [nliGroundingEnabled, setNliGroundingEnabled] = useState(
    Boolean(ragRet.nli_grounding_enabled ?? false)
  );
  const [neighborWindow, setNeighborWindow] = useState(String(ragRet.neighbor_window ?? 0));
  const [mmrEnabled, setMmrEnabled] = useState(Boolean(ragRet.mmr_enabled ?? false));
  const [exactMatchEnabled, setExactMatchEnabled] = useState(
    Boolean(ragRet.exact_match?.enabled ?? false)
  );

  // Generation section
  const [temperature, setTemperature] = useState(String(ragGen.temperature ?? 0.2));
  const [maxTokens, setMaxTokens] = useState(String(ragGen.max_tokens ?? 1024));
  const [topP, setTopP] = useState(String(ragGen.top_p ?? 0.95));
  const [memoryEnabled, setMemoryEnabled] = useState(Boolean(ragGen.memory_enabled ?? false));
  const [memoryMaxTurns, setMemoryMaxTurns] = useState(String(ragGen.memory_max_turns ?? 10));

  // Guardrails section
  const [strictContextOnly, setStrictContextOnly] = useState(
    ragGuard.strict_context_only ?? true
  );
  const [abstentionMinSim, setAbstentionMinSim] = useState(
    String(ragGuard.abstention_min_similarity ?? 0.25)
  );
  const [promptInjectionDefense, setPromptInjectionDefense] = useState(
    ragGuard.prompt_injection_defense ?? true
  );
  const [piiOutputEnabled, setPiiOutputEnabled] = useState(
    Boolean(ragGuard.pii_redaction?.enabled ?? false)
  );
  const [fallbackMessage, setFallbackMessage] = useState(
    typeof ragGuard.fallback_message === "string" ? ragGuard.fallback_message : ""
  );

  // Processing & Chunking section
  const [chunkingStrategy, setChunkingStrategy] = useState<ChunkingStrategy>(
    ragProc.chunking_strategy || "recursive"
  );
  const [chunkSize, setChunkSize] = useState(String(ragProc.chunk_size ?? 512));
  const [chunkOverlap, setChunkOverlap] = useState(String(ragProc.chunk_overlap ?? 64));
  const [stripHeadersFooters, setStripHeadersFooters] = useState(
    Boolean(ragProcCfg.strip_headers_footers ?? false)
  );
  const [extractTables, setExtractTables] = useState(
    Boolean(ragProcCfg.extract_tables ?? true)
  );
  const [ingestPiiEnabled, setIngestPiiEnabled] = useState(
    Boolean(ragProcCfg.ingest_pii_redaction?.enabled ?? false)
  );

  // Save state
  const [aiSaving, setAiSaving] = useState(false);
  const [aiFeedback, setAiFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  // Sync Across KBs state
  const [selectedSyncSections, setSelectedSyncSections] = useState<ConfigInheritanceSection[]>([
    "llm",
    "prompt",
    "retrieval",
    "generation",
    "guardrails",
    "processing",
  ]);
  const [syncAllKbs, setSyncAllKbs] = useState(true);
  const [selectedKbIds, setSelectedKbIds] = useState<string[]>([]);
  const [syncMode, setSyncMode] = useState<"set_inherit" | "copy_values">("set_inherit");
  const [syncing, setSyncing] = useState(false);
  const [syncFeedback, setSyncFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  const embeddingOptions = [
    { value: "", label: "No workspace default (select per Knowledge Base)" },
    ...embeddingModels.map((m) => {
      const value =
        m.metadata?.is_workspace_connection && m.connection_id
          ? `${m.id}::${m.connection_id}`
          : m.id;
      return {
        value,
        label: `${m.display_name} (${m.dimensions}d, ${m.deployment_type.replace("_", " ")})${
          m.is_default ? " · Default" : ""
        }`,
      };
    }),
  ];

  const llmOptions = [
    { value: "", label: "Use workspace default / KB override" },
    ...chatConnections.map((c) => ({
      value: c.id,
      label: `${c.name} (${c.provider} / ${c.model_id})${c.is_default ? " · Default" : ""}`,
    })),
  ];

  const handleSaveAllDefaults = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canAdmin) return;
    setAiSaving(true);
    setAiFeedback(null);

    const parsedPrompt = defaultSystemPrompt.trim();
    const nextRagDefaults: WorkspaceRagDefaults = {
      llm: {
        default_llm_connection_id: defaultLlmId || null,
        fallback_llm_connection_id: fallbackLlmId || null,
      },
      prompt: {
        system_prompt: parsedPrompt || null,
        prompt_config: {
          assistant_name: assistantName.trim() || "Vectra Assistant",
          company_name: companyName.trim(),
          tone,
          output_format: outputFormat,
          citation_style: citationStyle,
          response_language: responseLanguage.trim() || "auto",
        },
      },
      retrieval: {
        retrieval_config: {
          top_k: Number.parseInt(topK, 10) || 8,
          vector_weight: Number.parseFloat(vectorWeight) || 0,
          fts_weight: Number.parseFloat(ftsWeight) || 0,
          min_similarity: Number.parseFloat(minSimilarity) || 0,
          reranker,
          rerank_enabled: rerankEnabled,
          nli_grounding_enabled: nliGroundingEnabled,
          neighbor_window: (Number.parseInt(neighborWindow, 10) || 0) as 0 | 1 | 2,
          mmr_enabled: mmrEnabled,
          exact_match: {
            ...(ragRet.exact_match || {
              weight: 1.5,
              presets: [],
              metadata_keys: [],
              custom_patterns: [],
              max_terms: 12,
            }),
            enabled: exactMatchEnabled,
          },
        },
      },
      generation: {
        generation_config: {
          temperature: Number.parseFloat(temperature) || 0,
          max_tokens: Number.parseInt(maxTokens, 10) || 1024,
          top_p: Number.parseFloat(topP) || 0.95,
          memory_enabled: memoryEnabled,
          memory_max_turns: Number.parseInt(memoryMaxTurns, 10) || 10,
        },
      },
      guardrails: {
        guardrail_config: {
          strict_context_only: strictContextOnly,
          abstention_min_similarity: Number.parseFloat(abstentionMinSim) || 0,
          prompt_injection_defense: promptInjectionDefense,
          fallback_message: fallbackMessage.trim(),
          pii_redaction: {
            enabled: piiOutputEnabled,
            redact_input: false,
            redact_output: piiOutputEnabled,
            entities: ragGuard.pii_redaction?.entities || [
              "email",
              "phone",
              "credit_card",
              "ssn_id",
            ],
          },
        },
      },
      processing: {
        chunking_strategy: chunkingStrategy,
        chunk_size: Number.parseInt(chunkSize, 10) || 512,
        chunk_overlap: Number.parseInt(chunkOverlap, 10) || 0,
        processing_config: {
          ...ragProcCfg,
          strip_headers_footers: stripHeadersFooters,
          extract_tables: extractTables,
          ingest_pii_redaction: {
            enabled: ingestPiiEnabled,
            entities: ragProcCfg.ingest_pii_redaction?.entities || [
              "email",
              "phone",
              "credit_card",
              "ssn_id",
            ],
            custom_patterns: ragProcCfg.ingest_pii_redaction?.custom_patterns || [],
          },
        },
      },
    };

    const [parsedEmbedModelId, parsedEmbedConnId] = defaultEmbeddingSelection.includes("::")
      ? defaultEmbeddingSelection.split("::", 2)
      : [defaultEmbeddingSelection, ""];

    try {
      await onUpdate(workspace.id, {
        settings: {
          company_name: companyName.trim() || undefined,
          default_embedding_model_id: parsedEmbedModelId || null,
          default_embedding_connection_id: parsedEmbedConnId || null,
          default_guardrail_preset: defaultGuardrailPreset || "balanced",
          default_llm_connection_id: defaultLlmId || null,
          default_system_prompt: parsedPrompt || null,
          rag_defaults: nextRagDefaults,
        },
      });
      await onRefreshKbs();
      setAiFeedback({
        type: "success",
        message: "All-in-One Workspace RAG defaults updated.",
      });
    } catch (err) {
      setAiFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to save workspace defaults.",
      });
    } finally {
      setAiSaving(false);
    }
  };

  const toggleSyncSection = (section: ConfigInheritanceSection, checked: boolean) => {
    setSelectedSyncSections((prev) => {
      if (checked) {
        return prev.includes(section) ? prev : [...prev, section];
      }
      return prev.filter((item) => item !== section);
    });
  };

  const toggleSyncKb = (kbId: string, checked: boolean) => {
    setSelectedKbIds((prev) => {
      if (checked) {
        return prev.includes(kbId) ? prev : [...prev, kbId];
      }
      return prev.filter((id) => id !== kbId);
    });
  };

  const handleSyncToKbs = async () => {
    if (!canAdmin || !authToken || selectedSyncSections.length === 0) return;
    if (!syncAllKbs && selectedKbIds.length === 0) {
      setSyncFeedback({
        type: "error",
        message: "Select at least one target Knowledge Base or enable All Knowledge Bases.",
      });
      return;
    }
    setSyncing(true);
    setSyncFeedback(null);
    try {
      const result = await apiFetch<SyncResponse>(
        `/api/workspaces/${workspace.id}/rag-defaults/sync`,
        {
          method: "POST",
          token: authToken,
          workspaceId: workspace.id,
          body: JSON.stringify({
            sections: selectedSyncSections,
            kb_ids: syncAllKbs ? null : selectedKbIds,
            mode: syncMode,
          }),
        }
      );
      await onRefreshKbs();
      setSyncFeedback({
        type: "success",
        message: `Applied ${result.sections.length} section(s) to ${result.updated_count} Knowledge Base(s) using mode '${result.mode}'.`,
      });
    } catch (err) {
      setSyncFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to sync workspace defaults.",
      });
    } finally {
      setSyncing(false);
    }
  };

  const overPromptLimit = defaultSystemPrompt.length > MAX_SYSTEM_PROMPT_CHARS;

  return (
    <div className="space-y-4">
      {!canAdmin && (
        <ReadOnlyNotice roleLabel={activeRole} scope="workspace AI defaults" />
      )}

      <form onSubmit={handleSaveAllDefaults} className="space-y-4">
        <SectionGroup>
          <SectionRow
            title="Workspace Identity & Base Defaults"
            description="Applies workspace-wide brand variables, default embedding model, and chat LLM connections. Sections inherit live into KBs configured with Inherit mode."
          >
            <div className="space-y-4">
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
                  value={defaultEmbeddingSelection}
                  onValueChange={setDefaultEmbeddingSelection}
                  disabled={!canAdmin || aiSaving}
                  options={embeddingOptions}
                />
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="ws-ai-llm-default">Default Chat LLM Connection</Label>
                  <SelectField
                    id="ws-ai-llm-default"
                    value={defaultLlmId}
                    onValueChange={setDefaultLlmId}
                    disabled={!canAdmin || aiSaving}
                    options={llmOptions}
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="ws-ai-llm-fallback">Fallback LLM Connection (429/5xx)</Label>
                  <SelectField
                    id="ws-ai-llm-fallback"
                    value={fallbackLlmId}
                    onValueChange={setFallbackLlmId}
                    disabled={!canAdmin || aiSaving}
                    options={llmOptions}
                  />
                </div>
              </div>
            </div>
          </SectionRow>

          <SectionRow
            title="Default System Prompt & Persona"
            description="Shared instruction template (up to 64,000 characters) and persona formatting inherited by participating Knowledge Bases."
          >
            <div className="space-y-4">
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Label htmlFor="ws-ai-prompt">Default System Prompt Template</Label>
                  <span
                    className={`text-[11px] tabular-nums ${
                      overPromptLimit ? "text-destructive" : "text-muted-foreground"
                    }`}
                  >
                    {defaultSystemPrompt.length.toLocaleString()} /{" "}
                    {MAX_SYSTEM_PROMPT_CHARS.toLocaleString()} chars
                  </span>
                </div>
                <Textarea
                  id="ws-ai-prompt"
                  value={defaultSystemPrompt}
                  onChange={(e) => setDefaultSystemPrompt(e.target.value)}
                  disabled={!canAdmin || aiSaving}
                  rows={6}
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

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <div className="space-y-1.5">
                  <Label htmlFor="ws-ai-assistant-name">Assistant Name</Label>
                  <Input
                    id="ws-ai-assistant-name"
                    value={assistantName}
                    onChange={(e) => setAssistantName(e.target.value)}
                    disabled={!canAdmin || aiSaving}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ws-ai-tone">Tone</Label>
                  <SelectField
                    id="ws-ai-tone"
                    value={tone}
                    onValueChange={(v) => setTone(v as PromptTone)}
                    disabled={!canAdmin || aiSaving}
                    options={TONE_OPTIONS}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ws-ai-format">Output Format</Label>
                  <SelectField
                    id="ws-ai-format"
                    value={outputFormat}
                    onValueChange={(v) => setOutputFormat(v as OutputFormat)}
                    disabled={!canAdmin || aiSaving}
                    options={OUTPUT_FORMAT_OPTIONS}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ws-ai-citation">Citation Style</Label>
                  <SelectField
                    id="ws-ai-citation"
                    value={citationStyle}
                    onValueChange={(v) => setCitationStyle(v as CitationStyle)}
                    disabled={!canAdmin || aiSaving}
                    options={CITATION_STYLE_OPTIONS}
                  />
                </div>
              </div>

              <div className="max-w-xs space-y-1.5">
                <Label htmlFor="ws-ai-language">Response Language</Label>
                <Input
                  id="ws-ai-language"
                  value={responseLanguage}
                  onChange={(e) => setResponseLanguage(e.target.value)}
                  disabled={!canAdmin || aiSaving}
                  placeholder="auto"
                />
              </div>
            </div>
          </SectionRow>

          <SectionRow
            title="Default Retrieval & Generation"
            description="Hybrid search weights, reranking, grounding, and sampling defaults across Knowledge Bases."
          >
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                <div className="space-y-1.5">
                  <Label htmlFor="ws-ret-topk">Top-K Chunks</Label>
                  <Input
                    id="ws-ret-topk"
                    type="number"
                    min={1}
                    max={50}
                    value={topK}
                    onChange={(e) => setTopK(e.target.value)}
                    disabled={!canAdmin || aiSaving}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ws-ret-vec">Vector Weight</Label>
                  <Input
                    id="ws-ret-vec"
                    type="number"
                    step="0.05"
                    min={0}
                    max={1}
                    value={vectorWeight}
                    onChange={(e) => setVectorWeight(e.target.value)}
                    disabled={!canAdmin || aiSaving}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ws-ret-fts">FTS Weight</Label>
                  <Input
                    id="ws-ret-fts"
                    type="number"
                    step="0.05"
                    min={0}
                    max={1}
                    value={ftsWeight}
                    onChange={(e) => setFtsWeight(e.target.value)}
                    disabled={!canAdmin || aiSaving}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ws-ret-sim">Min Similarity</Label>
                  <Input
                    id="ws-ret-sim"
                    type="number"
                    step="0.05"
                    min={0}
                    max={1}
                    value={minSimilarity}
                    onChange={(e) => setMinSimilarity(e.target.value)}
                    disabled={!canAdmin || aiSaving}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <div className="space-y-1.5">
                  <Label htmlFor="ws-ret-reranker">Reranker</Label>
                  <SelectField
                    id="ws-ret-reranker"
                    value={reranker}
                    onValueChange={(v) => setReranker(v as RerankerType)}
                    disabled={!canAdmin || aiSaving}
                    options={RERANKER_OPTIONS}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ws-ret-neighbor">Neighbor Window (0-2)</Label>
                  <Input
                    id="ws-ret-neighbor"
                    type="number"
                    min={0}
                    max={2}
                    value={neighborWindow}
                    onChange={(e) => setNeighborWindow(e.target.value)}
                    disabled={!canAdmin || aiSaving}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ws-gen-temp">Temperature</Label>
                  <Input
                    id="ws-gen-temp"
                    type="number"
                    step="0.05"
                    min={0}
                    max={2}
                    value={temperature}
                    onChange={(e) => setTemperature(e.target.value)}
                    disabled={!canAdmin || aiSaving}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ws-gen-maxtokens">Max Output Tokens</Label>
                  <Input
                    id="ws-gen-maxtokens"
                    type="number"
                    min={64}
                    max={16384}
                    value={maxTokens}
                    onChange={(e) => setMaxTokens(e.target.value)}
                    disabled={!canAdmin || aiSaving}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <Label htmlFor="ws-gen-topp">Top-P</Label>
                  <Input
                    id="ws-gen-topp"
                    type="number"
                    step="0.05"
                    min={0.05}
                    max={1}
                    value={topP}
                    onChange={(e) => setTopP(e.target.value)}
                    disabled={!canAdmin || aiSaving}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ws-gen-turns">Memory Max Turns</Label>
                  <Input
                    id="ws-gen-turns"
                    type="number"
                    min={1}
                    max={50}
                    value={memoryMaxTurns}
                    onChange={(e) => setMemoryMaxTurns(e.target.value)}
                    disabled={!canAdmin || aiSaving || !memoryEnabled}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                <div className="flex items-center justify-between rounded-md border border-border bg-muted/25 px-3 py-2">
                  <Label htmlFor="ws-switch-rerank" className="text-xs font-normal">
                    Enable Reranking
                  </Label>
                  <Switch
                    id="ws-switch-rerank"
                    size="sm"
                    checked={rerankEnabled}
                    onCheckedChange={setRerankEnabled}
                    disabled={!canAdmin || aiSaving}
                  />
                </div>
                <div className="flex items-center justify-between rounded-md border border-border bg-muted/25 px-3 py-2">
                  <Label htmlFor="ws-switch-nli" className="text-xs font-normal">
                    NLI Grounding Check
                  </Label>
                  <Switch
                    id="ws-switch-nli"
                    size="sm"
                    checked={nliGroundingEnabled}
                    onCheckedChange={setNliGroundingEnabled}
                    disabled={!canAdmin || aiSaving}
                  />
                </div>
                <div className="flex items-center justify-between rounded-md border border-border bg-muted/25 px-3 py-2">
                  <Label htmlFor="ws-switch-mmr" className="text-xs font-normal">
                    MMR Diversity
                  </Label>
                  <Switch
                    id="ws-switch-mmr"
                    size="sm"
                    checked={mmrEnabled}
                    onCheckedChange={setMmrEnabled}
                    disabled={!canAdmin || aiSaving}
                  />
                </div>
                <div className="flex items-center justify-between rounded-md border border-border bg-muted/25 px-3 py-2">
                  <Label htmlFor="ws-switch-exact" className="text-xs font-normal">
                    Exact Citation Boost
                  </Label>
                  <Switch
                    id="ws-switch-exact"
                    size="sm"
                    checked={exactMatchEnabled}
                    onCheckedChange={setExactMatchEnabled}
                    disabled={!canAdmin || aiSaving}
                  />
                </div>
                <div className="flex items-center justify-between rounded-md border border-border bg-muted/25 px-3 py-2">
                  <Label htmlFor="ws-switch-memory" className="text-xs font-normal">
                    Multi-Turn Memory
                  </Label>
                  <Switch
                    id="ws-switch-memory"
                    size="sm"
                    checked={memoryEnabled}
                    onCheckedChange={setMemoryEnabled}
                    disabled={!canAdmin || aiSaving}
                  />
                </div>
              </div>
            </div>
          </SectionRow>

          <SectionRow
            title="Default Guardrails & Ingestion Processing"
            description="Shared abstention policies, PII defense, default chunking strategy, and PDF cleanup defaults."
          >
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <Label htmlFor="ws-guard-abs">Abstention Min Similarity</Label>
                  <Input
                    id="ws-guard-abs"
                    type="number"
                    step="0.05"
                    min={0}
                    max={1}
                    value={abstentionMinSim}
                    onChange={(e) => setAbstentionMinSim(e.target.value)}
                    disabled={!canAdmin || aiSaving}
                  />
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="ws-guard-fallback">Abstention Fallback Message</Label>
                  <Input
                    id="ws-guard-fallback"
                    value={fallbackMessage}
                    onChange={(e) => setFallbackMessage(e.target.value)}
                    disabled={!canAdmin || aiSaving}
                    placeholder="I do not have enough verified context to answer that."
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <Label htmlFor="ws-proc-strategy">Default Chunking Strategy</Label>
                  <SelectField
                    id="ws-proc-strategy"
                    value={chunkingStrategy}
                    onValueChange={(v) => setChunkingStrategy(v as ChunkingStrategy)}
                    disabled={!canAdmin || aiSaving}
                    options={CHUNKING_STRATEGY_OPTIONS}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ws-proc-size">Default Chunk Size</Label>
                  <Input
                    id="ws-proc-size"
                    type="number"
                    min={64}
                    max={4096}
                    value={chunkSize}
                    onChange={(e) => setChunkSize(e.target.value)}
                    disabled={!canAdmin || aiSaving}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ws-proc-overlap">Default Chunk Overlap</Label>
                  <Input
                    id="ws-proc-overlap"
                    type="number"
                    min={0}
                    max={2048}
                    value={chunkOverlap}
                    onChange={(e) => setChunkOverlap(e.target.value)}
                    disabled={!canAdmin || aiSaving}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                <div className="flex items-center justify-between rounded-md border border-border bg-muted/25 px-3 py-2">
                  <Label htmlFor="ws-switch-strict" className="text-xs font-normal">
                    Strict Context Only
                  </Label>
                  <Switch
                    id="ws-switch-strict"
                    size="sm"
                    checked={strictContextOnly}
                    onCheckedChange={setStrictContextOnly}
                    disabled={!canAdmin || aiSaving}
                  />
                </div>
                <div className="flex items-center justify-between rounded-md border border-border bg-muted/25 px-3 py-2">
                  <Label htmlFor="ws-switch-injection" className="text-xs font-normal">
                    Prompt Injection Defense
                  </Label>
                  <Switch
                    id="ws-switch-injection"
                    size="sm"
                    checked={promptInjectionDefense}
                    onCheckedChange={setPromptInjectionDefense}
                    disabled={!canAdmin || aiSaving}
                  />
                </div>
                <div className="flex items-center justify-between rounded-md border border-border bg-muted/25 px-3 py-2">
                  <Label htmlFor="ws-switch-pii-out" className="text-xs font-normal">
                    Output PII Redaction
                  </Label>
                  <Switch
                    id="ws-switch-pii-out"
                    size="sm"
                    checked={piiOutputEnabled}
                    onCheckedChange={setPiiOutputEnabled}
                    disabled={!canAdmin || aiSaving}
                  />
                </div>
                <div className="flex items-center justify-between rounded-md border border-border bg-muted/25 px-3 py-2">
                  <Label htmlFor="ws-switch-strip" className="text-xs font-normal">
                    Strip PDF Headers & Footers
                  </Label>
                  <Switch
                    id="ws-switch-strip"
                    size="sm"
                    checked={stripHeadersFooters}
                    onCheckedChange={setStripHeadersFooters}
                    disabled={!canAdmin || aiSaving}
                  />
                </div>
                <div className="flex items-center justify-between rounded-md border border-border bg-muted/25 px-3 py-2">
                  <Label htmlFor="ws-switch-tables" className="text-xs font-normal">
                    Extract Structured Tables
                  </Label>
                  <Switch
                    id="ws-switch-tables"
                    size="sm"
                    checked={extractTables}
                    onCheckedChange={setExtractTables}
                    disabled={!canAdmin || aiSaving}
                  />
                </div>
                <div className="flex items-center justify-between rounded-md border border-border bg-muted/25 px-3 py-2">
                  <Label htmlFor="ws-switch-pii-in" className="text-xs font-normal">
                    Ingest PII Redaction
                  </Label>
                  <Switch
                    id="ws-switch-pii-in"
                    size="sm"
                    checked={ingestPiiEnabled}
                    onCheckedChange={setIngestPiiEnabled}
                    disabled={!canAdmin || aiSaving}
                  />
                </div>
              </div>

              {aiFeedback && (
                <StatusBanner variant={aiFeedback.type}>{aiFeedback.message}</StatusBanner>
              )}

              {canAdmin && (
                <div className="flex justify-end">
                  <Button type="submit" size="sm" disabled={aiSaving || overPromptLimit}>
                    {aiSaving ? (
                      <>
                        <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                        Saving Workspace Defaults…
                      </>
                    ) : (
                      "Save All-in-One Workspace Defaults"
                    )}
                  </Button>
                </div>
              )}
            </div>
          </SectionRow>
        </SectionGroup>
      </form>

      <SectionGroup>
        <SectionRow
          title="Sync Defaults Across Knowledge Bases"
          description="Push selected sections to existing Knowledge Bases as live inheritance (Inherit) or as a one-time snapshot copy (Copy Values). Every sync records a rollback snapshot in KB version history."
        >
          <div className="space-y-4">
            <div className="space-y-2">
              <span className="text-xs font-medium text-foreground">Sections to Sync</span>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {SYNC_SECTIONS.map((item) => {
                  const checked = selectedSyncSections.includes(item.key);
                  return (
                    <label
                      key={item.key}
                      className="flex cursor-pointer items-center gap-2 rounded-md border border-border bg-muted/25 px-3 py-2 text-xs text-foreground"
                    >
                      <Checkbox
                        checked={checked}
                        disabled={!canAdmin || syncing}
                        onCheckedChange={(next) => toggleSyncSection(item.key, next)}
                      />
                      <span>{item.label}</span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-foreground">
                  Target Knowledge Bases ({knowledgeBases.length})
                </span>
                <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                  <Checkbox
                    checked={syncAllKbs}
                    disabled={!canAdmin || syncing}
                    onCheckedChange={(next) => setSyncAllKbs(next)}
                  />
                  <span>Apply to all Knowledge Bases in this workspace</span>
                </label>
              </div>

              {!syncAllKbs && (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {knowledgeBases.map((kb) => {
                    const inheritedCount = Object.values(kb.config_inheritance || {}).filter(
                      (m) => m === "inherit"
                    ).length;
                    return (
                      <label
                        key={kb.id}
                        className="flex cursor-pointer items-center justify-between gap-2 rounded-md border border-border bg-background px-3 py-2 text-xs"
                      >
                        <span className="flex items-center gap-2 truncate">
                          <Checkbox
                            checked={selectedKbIds.includes(kb.id)}
                            disabled={!canAdmin || syncing}
                            onCheckedChange={(next) => toggleSyncKb(kb.id, next)}
                          />
                          <span className="truncate font-medium text-foreground">{kb.name}</span>
                        </span>
                        <Badge variant="outline" className="shrink-0 text-[10px]">
                          {inheritedCount}/6 inherit
                        </Badge>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="ws-sync-mode">Sync Mode</Label>
              <SelectField
                id="ws-sync-mode"
                value={syncMode}
                onValueChange={(v) => setSyncMode(v as "set_inherit" | "copy_values")}
                disabled={!canAdmin || syncing}
                options={[
                  {
                    value: "set_inherit",
                    label: "Live Inherit (KBs follow future workspace default edits)",
                  },
                  {
                    value: "copy_values",
                    label: "Copy Snapshot Values (keep KBs in Override mode)",
                  },
                ]}
              />
            </div>

            {syncFeedback && (
              <StatusBanner variant={syncFeedback.type}>{syncFeedback.message}</StatusBanner>
            )}

            {canAdmin && (
              <div className="flex items-center justify-between gap-3">
                <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <GitBranch className="size-3.5" aria-hidden="true" />
                  Saves above first before pushing updated workspace defaults to KBs.
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={
                    syncing ||
                    selectedSyncSections.length === 0 ||
                    knowledgeBases.length === 0
                  }
                  onClick={handleSyncToKbs}
                >
                  {syncing ? (
                    <>
                      <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                      Syncing…
                    </>
                  ) : (
                    <>
                      <RefreshCw className="size-3.5" aria-hidden="true" />
                      Push Defaults to KBs
                    </>
                  )}
                </Button>
              </div>
            )}
          </div>
        </SectionRow>
      </SectionGroup>
    </div>
  );
}

export function WorkspaceAiDefaultsTab() {
  const { session, token } = useAuth();
  const authToken = token || session?.access_token || null;
  const {
    activeWorkspace,
    activeRole,
    canAdmin,
    knowledgeBases,
    refreshKbs,
    updateWorkspace,
  } = useWorkspace();
  const [embeddingModels, setEmbeddingModels] = useState<EmbeddingModel[]>([]);
  const [chatConnections, setChatConnections] = useState<LLMConnection[]>([]);

  useEffect(() => {
    if (!authToken || !activeWorkspace?.id) return;
    let cancelled = false;
    Promise.all([
      apiFetch<{ models: EmbeddingModel[] }>("/api/models/embeddings", {
        token: authToken,
        workspaceId: activeWorkspace.id,
      }).catch(() => ({ models: [] })),
      apiFetch<{ connections: LLMConnection[] }>("/api/llm-connections?purpose=chat", {
        token: authToken,
        workspaceId: activeWorkspace.id,
      }).catch(() => ({ connections: [] })),
    ]).then(([embedRes, llmRes]) => {
      if (cancelled) return;
      setEmbeddingModels(Array.isArray(embedRes?.models) ? embedRes.models : []);
      setChatConnections(Array.isArray(llmRes?.connections) ? llmRes.connections : []);
    });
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
      key={`${activeWorkspace.id}:${activeWorkspace.updated_at}:${chatConnections.find((c) => c.is_default)?.id || ""}`}
      workspace={activeWorkspace}
      canAdmin={canAdmin}
      activeRole={activeRole}
      authToken={authToken}
      embeddingModels={embeddingModels}
      chatConnections={chatConnections}
      knowledgeBases={knowledgeBases}
      onRefreshKbs={() => refreshKbs(activeWorkspace.id)}
      onUpdate={updateWorkspace}
    />
  );
}
