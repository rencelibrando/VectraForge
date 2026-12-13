"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  Play,
  Plus,
  Trash2,
} from "lucide-react";
import { apiFetch } from "@/lib/api-client";
import {
  buildCustomHttpTemplatePreview,
  DEFAULT_CUSTOM_HTTP_BODY_TEMPLATE,
  getProviderPreset,
  getProvidersForPurpose,
} from "@/lib/llm-provider-presets";
import {
  filterAndCapDiscoveredModels,
  formatContextWindowShort,
  pickAutoSelectedModel,
  shouldAutoDiscoverModels,
  supportsModelDiscovery,
} from "@/lib/model-discovery";
import { StatusBanner } from "@/components/layout/page-shell";
import {
  Autocomplete,
  AutocompleteClear,
  AutocompleteContent,
  AutocompleteEmpty,
  AutocompleteInput,
  AutocompleteItem,
  AutocompleteList,
  AutocompleteStatus,
  AutocompleteTrigger,
} from "@/components/ui/autocomplete";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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
import type {
  DiscoveredModelInfo,
  LLMConnection,
  LLMConnectionPurpose,
  LLMConnectionTestResult,
  LLMProviderType,
  ModelDiscoveryResponse,
  SupportedEmbeddingDim,
} from "@/types/rag-contracts";

interface HeaderPair {
  key: string;
  value: string;
}

interface LLMConnectionModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string;
  editingConnection: LLMConnection | null;
  onSaved: () => Promise<void> | void;
}

const SUPPORTED_DIMS: SupportedEmbeddingDim[] = [384, 512, 768, 1024, 1536, 3072];

function LLMConnectionForm({
  workspaceId,
  editingConnection,
  onOpenChange,
  onSaved,
}: Omit<LLMConnectionModalProps, "open">) {
  const isEditing = Boolean(editingConnection);
  const editingConnectionId = editingConnection?.id || null;
  const hasSavedKey = Boolean(editingConnection?.api_key_hint);
  const initialAdapter = editingConnection?.request_adapter || {};
  const initialParams = editingConnection?.default_params || {};
  const defaultPreset = getProviderPreset("openai");

  const [name, setName] = useState(editingConnection?.name || "");
  const [purpose, setPurpose] = useState<LLMConnectionPurpose>(
    editingConnection?.purpose || "chat"
  );
  const [provider, setProvider] = useState<LLMProviderType>(
    editingConnection?.provider || "openai"
  );
  const [modelId, setModelId] = useState(
    editingConnection?.model_id || defaultPreset.exampleChatModel
  );
  const [baseUrl, setBaseUrl] = useState(editingConnection?.base_url || "");
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [clearApiKey, setClearApiKey] = useState(false);

  const [authHeaderName, setAuthHeaderName] = useState(
    editingConnection?.auth_header_name || "Authorization"
  );
  const [authHeaderPrefix, setAuthHeaderPrefix] = useState(
    editingConnection?.auth_header_prefix ?? "Bearer "
  );
  const [customHeaders, setCustomHeaders] = useState<HeaderPair[]>(() =>
    Object.entries(editingConnection?.custom_headers || {}).map(([key, value]) => ({
      key,
      value: String(value),
    }))
  );

  const [contextWindow, setContextWindow] = useState(
    editingConnection?.context_window_tokens || defaultPreset.defaultContextWindow
  );
  const [temperature, setTemperature] = useState(
    typeof initialParams.temperature === "number" ? initialParams.temperature : 0.2
  );
  const [maxTokens, setMaxTokens] = useState(
    typeof initialParams.max_tokens === "number" ? initialParams.max_tokens : 2048
  );
  const [embeddingDim, setEmbeddingDim] = useState<string>(
    editingConnection?.embedding_dim ? String(editingConnection.embedding_dim) : ""
  );
  const [isDefault, setIsDefault] = useState(Boolean(editingConnection?.is_default));

  const [azureApiVersion, setAzureApiVersion] = useState(
    typeof initialAdapter.api_version === "string"
      ? initialAdapter.api_version
      : "2024-10-21"
  );
  const [stripThinkTags, setStripThinkTags] = useState(
    Boolean(initialAdapter.strip_think_tags)
  );
  const [httpMethod, setHttpMethod] = useState<"POST" | "PUT">(
    initialAdapter.method === "PUT" ? "PUT" : "POST"
  );
  const [streamMode, setStreamMode] = useState<"json" | "sse">(
    initialAdapter.stream_mode === "sse" ? "sse" : "json"
  );
  const [bodyTemplateText, setBodyTemplateText] = useState(() =>
    JSON.stringify(
      initialAdapter.body_template || DEFAULT_CUSTOM_HTTP_BODY_TEMPLATE,
      null,
      2
    )
  );
  const [responseTextPath, setResponseTextPath] = useState(
    typeof initialAdapter.response_text_path === "string"
      ? initialAdapter.response_text_path
      : "data.generated_text"
  );
  const [streamTextPath, setStreamTextPath] = useState(
    typeof initialAdapter.stream_text_path === "string"
      ? initialAdapter.stream_text_path
      : "delta.text"
  );
  const [usageInputPath, setUsageInputPath] = useState(
    typeof initialAdapter.usage_input_path === "string"
      ? initialAdapter.usage_input_path
      : "meta.prompt_tokens"
  );
  const [usageOutputPath, setUsageOutputPath] = useState(
    typeof initialAdapter.usage_output_path === "string"
      ? initialAdapter.usage_output_path
      : "meta.completion_tokens"
  );

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<LLMConnectionTestResult | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [modelTouched, setModelTouched] = useState(isEditing);
  const [contextWindowTouched, setContextWindowTouched] = useState(isEditing);
  const [modelListOpen, setModelListOpen] = useState(false);
  const [isFilteringModels, setIsFilteringModels] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [discoveredModels, setDiscoveredModels] = useState<DiscoveredModelInfo[]>([]);
  const [discoveryTotalCount, setDiscoveryTotalCount] = useState(0);
  const [discoveryError, setDiscoveryError] = useState<string | null>(null);
  const [hasAttemptedDiscovery, setHasAttemptedDiscovery] = useState(false);

  const discoveryAbortRef = useRef<AbortController | null>(null);
  const lastDiscoverySigRef = useRef<string | null>(null);
  const modelIdRef = useRef(modelId);
  const modelTouchedRef = useRef(modelTouched);
  const contextWindowTouchedRef = useRef(contextWindowTouched);

  useEffect(() => {
    modelIdRef.current = modelId;
  }, [modelId]);

  useEffect(() => {
    modelTouchedRef.current = modelTouched;
  }, [modelTouched]);

  useEffect(() => {
    contextWindowTouchedRef.current = contextWindowTouched;
  }, [contextWindowTouched]);

  const availableProviders = useMemo(() => getProvidersForPurpose(purpose), [purpose]);
  const preset = useMemo(() => getProviderPreset(provider), [provider]);
  const discoverySupported = supportsModelDiscovery(provider);

  const currentExampleModel = useMemo(() => {
    if (purpose === "embedding") {
      return preset.exampleEmbeddingModel || preset.exampleChatModel;
    }
    if (purpose === "rerank") {
      return preset.exampleRerankModel || preset.exampleChatModel;
    }
    return preset.exampleChatModel;
  }, [purpose, preset]);

  const runModelDiscovery = useCallback(
    async (options?: { force?: boolean }) => {
      if (!supportsModelDiscovery(provider)) {
        setDiscoveredModels([]);
        setDiscoveryTotalCount(0);
        setDiscoveryError(null);
        setHasAttemptedDiscovery(false);
        return;
      }

      const headersObj: Record<string, string> = {};
      for (const pair of customHeaders) {
        const k = pair.key.trim();
        if (k) headersObj[k] = pair.value.trim();
      }

      const trimmedKey = apiKey.trim();
      const trimmedBase = baseUrl.trim();
      const sig = JSON.stringify({
        connectionId: editingConnectionId,
        provider,
        purpose,
        baseUrl: trimmedBase,
        hasKey: Boolean(trimmedKey),
        key: trimmedKey,
        authHeaderName: authHeaderName.trim(),
        authHeaderPrefix,
        headersObj,
      });

      if (!options?.force && lastDiscoverySigRef.current === sig) {
        return;
      }

      discoveryAbortRef.current?.abort();
      const controller = new AbortController();
      discoveryAbortRef.current = controller;

      setDiscovering(true);
      setDiscoveryError(null);

      try {
        const discoverBody: Record<string, unknown> = {
          purpose,
          provider,
          base_url: trimmedBase || null,
          auth_header_name: authHeaderName.trim() || "Authorization",
          auth_header_prefix: authHeaderPrefix,
          custom_headers: headersObj,
        };
        if (editingConnectionId) {
          discoverBody.connection_id = editingConnectionId;
        }
        if (trimmedKey) {
          discoverBody.api_key = trimmedKey;
        }

        const res = await apiFetch<ModelDiscoveryResponse>(
          "/api/llm-connections/discover-models",
          {
            method: "POST",
            workspaceId,
            json: discoverBody,
            signal: controller.signal,
          }
        );

        if (controller.signal.aborted) return;

        lastDiscoverySigRef.current = sig;
        setHasAttemptedDiscovery(true);

        if (!res.discovery_supported) {
          setDiscoveredModels([]);
          setDiscoveryTotalCount(0);
          setDiscoveryError(null);
          return;
        }

        if (!res.ok) {
          setDiscoveredModels([]);
          setDiscoveryTotalCount(0);
          setDiscoveryError(res.error || "Could not detect models for this provider.");
          return;
        }

        const nextModels = Array.isArray(res.models) ? res.models : [];
        setDiscoveredModels(nextModels);
        setDiscoveryTotalCount(res.total_count || nextModels.length);
        setDiscoveryError(null);

        if (nextModels.length > 0 && trimmedKey.length >= 8) {
          setIsFilteringModels(false);
          setModelListOpen(true);
        }

        const autoPicked = pickAutoSelectedModel({
          currentModelId: modelIdRef.current,
          discoveredModels: nextModels,
          presetExampleModel: currentExampleModel,
          isEditing,
          modelTouched: modelTouchedRef.current,
        });
        if (autoPicked) {
          setModelId(autoPicked.id);
          setIsFilteringModels(false);
          if (
            autoPicked.context_window_tokens &&
            !contextWindowTouchedRef.current
          ) {
            setContextWindow(autoPicked.context_window_tokens);
          }
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        setHasAttemptedDiscovery(true);
        setDiscoveredModels([]);
        setDiscoveryTotalCount(0);
        setDiscoveryError(
          err instanceof Error ? err.message : "Failed to detect available models."
        );
      } finally {
        if (discoveryAbortRef.current === controller) {
          setDiscovering(false);
        }
      }
    },
    [
      apiKey,
      authHeaderName,
      authHeaderPrefix,
      baseUrl,
      currentExampleModel,
      customHeaders,
      editingConnectionId,
      isEditing,
      provider,
      purpose,
      workspaceId,
    ]
  );

  useEffect(() => {
    const canAutoDiscover = shouldAutoDiscoverModels({
      provider,
      purpose,
      requiresApiKey: preset.requiresApiKey,
      isLocalProvider: preset.category === "local",
      isEditing,
      apiKey,
      baseUrl,
      hasSavedKey,
      clearApiKey,
    });

    if (!canAutoDiscover) {
      discoveryAbortRef.current?.abort();
      return;
    }

    const delayMs =
      isEditing && apiKey.trim().length === 0
        ? 0
        : preset.category === "local"
          ? 300
          : 450;
    const timer = window.setTimeout(() => {
      void runModelDiscovery();
    }, delayMs);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    apiKey,
    baseUrl,
    clearApiKey,
    hasSavedKey,
    isEditing,
    preset.category,
    preset.requiresApiKey,
    provider,
    purpose,
    runModelDiscovery,
  ]);

  useEffect(() => {
    return () => {
      discoveryAbortRef.current?.abort();
    };
  }, []);

  const filteredModelResults = useMemo(
    () =>
      filterAndCapDiscoveredModels(
        discoveredModels,
        isFilteringModels ? modelId : "",
        120
      ),
    [discoveredModels, isFilteringModels, modelId]
  );

  const resetDiscoveryState = () => {
    discoveryAbortRef.current?.abort();
    lastDiscoverySigRef.current = null;
    setDiscovering(false);
    setModelListOpen(false);
    setDiscoveredModels([]);
    setDiscoveryTotalCount(0);
    setDiscoveryError(null);
    setHasAttemptedDiscovery(false);
    setIsFilteringModels(false);
  };

  const handlePurposeChange = (nextPurpose: LLMConnectionPurpose) => {
    setPurpose(nextPurpose);
    setTestResult(null);
    resetDiscoveryState();
    const matching = getProvidersForPurpose(nextPurpose);
    const nextProv = matching.some((p) => p.id === provider) ? provider : matching[0].id;
    const nextPreset = getProviderPreset(nextProv);
    setProvider(nextProv);
    if (!isEditing) {
      setModelTouched(false);
      setContextWindowTouched(false);
      if (nextPurpose === "embedding") {
        setModelId(nextPreset.exampleEmbeddingModel || nextPreset.exampleChatModel);
      } else if (nextPurpose === "rerank") {
        setModelId(nextPreset.exampleRerankModel || nextPreset.exampleChatModel);
      } else {
        setModelId(nextPreset.exampleChatModel);
      }
      setBaseUrl(
        nextPreset.category === "local" ? nextPreset.defaultBaseUrl : ""
      );
      setContextWindow(nextPreset.defaultContextWindow);
    }
  };

  const handleProviderChange = (nextProvider: LLMProviderType) => {
    setProvider(nextProvider);
    setTestResult(null);
    resetDiscoveryState();
    const nextPreset = getProviderPreset(nextProvider);
    if (!isEditing) {
      setModelTouched(false);
      setContextWindowTouched(false);
      if (purpose === "embedding") {
        setModelId(nextPreset.exampleEmbeddingModel || nextPreset.exampleChatModel);
      } else if (purpose === "rerank") {
        setModelId(nextPreset.exampleRerankModel || nextPreset.exampleChatModel);
      } else {
        setModelId(nextPreset.exampleChatModel);
      }
      setBaseUrl(
        nextPreset.category === "local" ? nextPreset.defaultBaseUrl : ""
      );
      setContextWindow(nextPreset.defaultContextWindow);
    }
  };

  const templatePreview = useMemo(() => {
    if (provider !== "custom_http") return null;
    return buildCustomHttpTemplatePreview(bodyTemplateText, {
      modelId,
      temperature,
      maxTokens,
    });
  }, [provider, bodyTemplateText, modelId, temperature, maxTokens]);

  const buildPayload = () => {
    const headersObj: Record<string, string> = {};
    for (const pair of customHeaders) {
      const k = pair.key.trim();
      if (k) headersObj[k] = pair.value.trim();
    }

    const requestAdapter: Record<string, unknown> = {};
    if (provider === "azure_openai") {
      requestAdapter.api_version = azureApiVersion.trim() || "2024-10-21";
    } else if (provider === "lmstudio" || provider === "ollama" || provider === "vllm") {
      requestAdapter.strip_think_tags = stripThinkTags;
    } else if (provider === "custom_http") {
      let parsedTemplate: unknown;
      try {
        parsedTemplate = JSON.parse(bodyTemplateText);
      } catch {
        throw new Error("Custom HTTP body_template must be valid JSON.");
      }
      requestAdapter.method = httpMethod;
      requestAdapter.stream_mode = streamMode;
      requestAdapter.body_template = parsedTemplate;
      requestAdapter.response_text_path = responseTextPath.trim() || "text";
      if (streamMode === "sse" && streamTextPath.trim()) {
        requestAdapter.stream_text_path = streamTextPath.trim();
      }
      if (usageInputPath.trim()) requestAdapter.usage_input_path = usageInputPath.trim();
      if (usageOutputPath.trim()) requestAdapter.usage_output_path = usageOutputPath.trim();
    }

    const payload: Record<string, unknown> = {
      name: name.trim(),
      purpose,
      provider,
      model_id: modelId.trim(),
      base_url: baseUrl.trim() || null,
      auth_header_name: authHeaderName.trim() || "Authorization",
      auth_header_prefix: authHeaderPrefix,
      custom_headers: headersObj,
      request_adapter: requestAdapter,
      default_params: {
        temperature,
        max_tokens: maxTokens,
      },
      context_window_tokens: contextWindow,
      embedding_dim:
        purpose === "embedding" && embeddingDim ? Number(embeddingDim) : null,
      is_default: isDefault,
    };

    if (apiKey.trim()) {
      payload.api_key = apiKey.trim();
    } else if (isEditing && clearApiKey) {
      payload.clear_api_key = true;
    }

    return payload;
  };

  const handleTest = async () => {
    setFormError(null);
    setTestResult(null);
    let payload: Record<string, unknown>;
    try {
      payload = buildPayload();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Invalid configuration.");
      return;
    }
    if (!modelId.trim()) {
      setFormError("Model ID is required before testing.");
      return;
    }

    setTesting(true);
    try {
      const testBody: Record<string, unknown> = {
        ...payload,
        persist_result: false,
      };
      if (editingConnection) {
        testBody.connection_id = editingConnection.id;
      }
      delete testBody.name;
      delete testBody.is_default;
      delete testBody.embedding_dim;
      delete testBody.clear_api_key;

      const res = await apiFetch<LLMConnectionTestResult>("/api/llm-connections/test", {
        method: "POST",
        workspaceId,
        json: testBody,
      });
      setTestResult(res);
      if (
        res.ok &&
        purpose === "embedding" &&
        res.discovered_dimensions &&
        SUPPORTED_DIMS.includes(res.discovered_dimensions as SupportedEmbeddingDim)
      ) {
        setEmbeddingDim(String(res.discovered_dimensions));
      }
    } catch (err) {
      setTestResult({
        ok: false,
        latency_ms: 0,
        models: [],
        discovered_dimensions: null,
        error_code: "TEST_FAILED",
        error: err instanceof Error ? err.message : "Connection test failed.",
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (name.trim().length < 2) {
      setFormError("Connection name must be at least 2 characters.");
      return;
    }
    if (!modelId.trim()) {
      setFormError("Model ID is required.");
      return;
    }
    if (preset.requiresBaseUrl && !baseUrl.trim()) {
      setFormError(`Base URL is required for ${preset.label}.`);
      return;
    }

    let payload: Record<string, unknown>;
    try {
      payload = buildPayload();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Invalid form values.");
      return;
    }

    setSaving(true);
    try {
      if (editingConnection) {
        await apiFetch(`/api/llm-connections/${editingConnection.id}`, {
          method: "PATCH",
          workspaceId,
          json: payload,
        });
      } else {
        await apiFetch("/api/llm-connections", {
          method: "POST",
          workspaceId,
          json: payload,
        });
      }
      await onSaved();
      onOpenChange(false);
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : "Failed to save model connection."
      );
    } finally {
      setSaving(false);
    }
  };

  const showCustomAuth = provider === "custom_openai" || provider === "custom_http";
  const isLocalProvider =
    provider === "lmstudio" || provider === "ollama" || provider === "vllm";

  return (
    <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <DialogBody className="space-y-4 px-5 py-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="conn-name">Connection Name</Label>
            <Input
              id="conn-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Production OpenAI GPT-4o"
              required
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="conn-purpose">Purpose</Label>
            <SelectField
              id="conn-purpose"
              value={purpose}
              onValueChange={(val) => handlePurposeChange(val as LLMConnectionPurpose)}
              options={[
                { value: "chat", label: "Chat LLM" },
                { value: "embedding", label: "Custom Embedding API" },
                { value: "rerank", label: "Reranker API" },
              ]}
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="conn-provider">Provider</Label>
            <SelectField
              id="conn-provider"
              value={provider}
              onValueChange={(val) => handleProviderChange(val as LLMProviderType)}
              options={availableProviders.map((item) => ({
                value: item.id,
                label: `${item.label} (${item.category})`,
              }))}
            />
            <p className="text-[11px] text-muted-foreground">{preset.description}</p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="conn-base-url">
              Base URL {preset.requiresBaseUrl ? "(Required)" : "(Optional override)"}
            </Label>
            <Input
              id="conn-base-url"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder={preset.defaultBaseUrl}
              spellCheck={false}
              className="font-mono text-xs"
              required={preset.requiresBaseUrl}
            />
            <p className="text-[11px] text-muted-foreground">Auth: {preset.authHint}</p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="conn-api-key">
              API Key{" "}
              {editingConnection?.api_key_hint && (
                <span className="font-mono text-xs text-muted-foreground">
                  (Saved: {editingConnection.api_key_hint})
                </span>
              )}
            </Label>
            <div className="relative">
              <Input
                id="conn-api-key"
                type={showKey ? "text" : "password"}
                value={apiKey}
                onChange={(e) => {
                  setApiKey(e.target.value);
                  if (e.target.value) setClearApiKey(false);
                }}
                placeholder={
                  isEditing && editingConnection?.api_key_hint
                    ? "Leave blank to keep existing key"
                    : preset.requiresApiKey
                      ? "Enter provider API key"
                      : "Optional"
                }
                className="pr-9"
              />
              <button
                type="button"
                onClick={() => setShowKey((prev) => !prev)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-label={showKey ? "Hide API key" : "Show API key"}
              >
                {showKey ? (
                  <EyeOff className="size-4" aria-hidden="true" />
                ) : (
                  <Eye className="size-4" aria-hidden="true" />
                )}
              </button>
            </div>
            {isEditing && editingConnection?.api_key_hint && (
              <div className="inline-flex items-center gap-2 pt-0.5 text-[11px] text-muted-foreground">
                <Checkbox
                  id="conn-clear-key"
                  checked={clearApiKey}
                  onCheckedChange={(checked) => {
                    setClearApiKey(checked);
                    if (checked) setApiKey("");
                  }}
                />
                <Label htmlFor="conn-clear-key" className="cursor-pointer text-[11px] font-normal">
                  Remove stored API key
                </Label>
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="conn-model-id">Model / Deployment ID</Label>
              {discoveredModels.length > 0 && (
                <Badge variant="secondary" className="font-mono text-[10px] tabular-nums">
                  {discoveryTotalCount} detected
                </Badge>
              )}
            </div>

            <Autocomplete
              value={modelId}
              open={modelListOpen}
              filter={false}
              modal={false}
              openOnFocus={discoverySupported}
              onOpenChange={(nextOpen, details) => {
                setModelListOpen(nextOpen);
                if (
                  nextOpen &&
                  (details.reason === "trigger-press" ||
                    details.reason === "trigger-focus")
                ) {
                  setIsFilteringModels(false);
                }
              }}
              onValueChange={(nextValue, details) => {
                setModelId(nextValue);
                setModelTouched(true);
                if (details.reason === "input-change" || details.reason === "clear-press") {
                  setIsFilteringModels(true);
                } else if (details.reason === "item-press") {
                  setIsFilteringModels(false);
                  setModelListOpen(false);
                  const chosen = discoveredModels.find((m) => m.id === nextValue);
                  if (chosen?.context_window_tokens && !contextWindowTouched) {
                    setContextWindow(chosen.context_window_tokens);
                  }
                }
              }}
            >
              <div className="relative min-w-0">
                <AutocompleteInput
                  id="conn-model-id"
                  placeholder={currentExampleModel}
                  className={discovering ? "pr-16 font-mono text-xs" : "pr-12 font-mono text-xs"}
                  required
                />
                <div className="absolute top-1/2 right-1.5 flex -translate-y-1/2 items-center gap-0.5">
                  {discovering && (
                    <Loader2
                      className="size-3.5 animate-spin text-muted-foreground"
                      aria-hidden="true"
                    />
                  )}
                  <AutocompleteClear aria-label="Clear model ID" />
                  <AutocompleteTrigger
                    aria-label="Browse detected models"
                    disabled={!discoverySupported}
                  />
                </div>
              </div>

              <AutocompleteContent>
                <AutocompleteEmpty>
                  {discovering
                    ? "Detecting available models…"
                    : discoveryError
                      ? discoveryError
                      : discoveredModels.length === 0
                        ? "No detected models yet. Type any model ID directly."
                        : "No detected models match your search. Press Enter to use typed ID."}
                </AutocompleteEmpty>
                <AutocompleteList>
                  {filteredModelResults.visible.map((item) => {
                    const ctxLabel = formatContextWindowShort(item.context_window_tokens);
                    const subLabel =
                      item.display_name && item.display_name !== item.id
                        ? item.display_name
                        : item.owned_by;
                    const isSelected = item.id === modelId;
                    return (
                      <AutocompleteItem
                        key={item.id}
                        value={item.id}
                        label={item.id}
                        keywords={[
                          item.id,
                          ...(item.display_name ? [item.display_name] : []),
                          ...(item.owned_by ? [item.owned_by] : []),
                        ]}
                      >
                        <Check
                          className={
                            isSelected
                              ? "size-3.5 shrink-0 text-primary opacity-100"
                              : "size-3.5 shrink-0 opacity-0"
                          }
                          aria-hidden="true"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-mono text-xs text-foreground">
                            {item.id}
                          </div>
                          {subLabel && (
                            <div className="truncate text-[11px] text-muted-foreground">
                              {subLabel}
                            </div>
                          )}
                        </div>
                        {ctxLabel && (
                          <span className="shrink-0 font-mono text-[10px] text-muted-foreground tabular-nums">
                            {ctxLabel}
                          </span>
                        )}
                      </AutocompleteItem>
                    );
                  })}
                </AutocompleteList>
                {filteredModelResults.truncated && (
                  <AutocompleteStatus>
                    Showing {filteredModelResults.visible.length} of{" "}
                    {filteredModelResults.totalMatched} matching models — type to narrow
                  </AutocompleteStatus>
                )}
              </AutocompleteContent>
            </Autocomplete>

            <p className="min-h-4 text-[11px] text-muted-foreground">
              {discovering ? (
                <span className="inline-flex items-center gap-1">
                  <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                  Detecting available models…
                </span>
              ) : discoveryError ? (
                <span className="text-destructive">{discoveryError}</span>
              ) : !discoverySupported ? (
                `Manual model or deployment ID entry required for ${preset.label}.`
              ) : discoveredModels.length > 0 ? (
                "Select from detected models or type a custom ID."
              ) : hasAttemptedDiscovery ? (
                "No models returned by provider endpoint. Enter a model ID manually."
              ) : preset.requiresApiKey && !hasSavedKey ? (
                "Enter an API key to auto-detect models, or type a model ID."
              ) : (
                "Auto-detecting available models, or type a custom ID."
              )}
            </p>
          </div>
        </div>

        {purpose === "chat" && (
          <div className="grid grid-cols-1 gap-3 border-t border-border pt-4 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="conn-ctx">Context Window (tokens)</Label>
              <Input
                id="conn-ctx"
                type="number"
                min={1024}
                max={2000000}
                value={contextWindow}
                onChange={(e) => {
                  setContextWindow(Number(e.target.value) || 8192);
                  setContextWindowTouched(true);
                }}
                className="tabular-nums"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="conn-temp">Default Temperature</Label>
              <Input
                id="conn-temp"
                type="number"
                step="0.05"
                min={0}
                max={2}
                value={temperature}
                onChange={(e) => setTemperature(Number(e.target.value))}
                className="tabular-nums"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="conn-max-tok">Default Max Tokens</Label>
              <Input
                id="conn-max-tok"
                type="number"
                min={64}
                max={100000}
                value={maxTokens}
                onChange={(e) => setMaxTokens(Number(e.target.value) || 2048)}
                className="tabular-nums"
              />
            </div>
          </div>
        )}

        {purpose === "embedding" && (
          <div className="space-y-1.5 border-t border-border pt-4">
            <Label htmlFor="conn-dim">Vector Dimensions</Label>
            <SelectField
              id="conn-dim"
              value={embeddingDim}
              onValueChange={setEmbeddingDim}
              options={[
                { value: "", label: "Auto-discover via Test Connection" },
                ...SUPPORTED_DIMS.map((dim) => ({
                  value: String(dim),
                  label: `${dim} dimensions`,
                })),
              ]}
            />
          </div>
        )}

        {provider === "azure_openai" && (
          <div className="space-y-1.5 border-t border-border pt-4">
            <Label htmlFor="conn-azure-version">Azure OpenAI api-version</Label>
            <Input
              id="conn-azure-version"
              value={azureApiVersion}
              onChange={(e) => setAzureApiVersion(e.target.value)}
              placeholder="2024-10-21"
              className="font-mono text-xs"
            />
          </div>
        )}

        {isLocalProvider && purpose === "chat" && (
          <div className="flex items-center justify-between gap-4 border-t border-border pt-4">
            <div className="min-w-0 space-y-0.5">
              <Label htmlFor="conn-strip-think" className="cursor-pointer text-xs font-medium">
                Strip &lt;think&gt; reasoning blocks
              </Label>
              <p className="text-[11px] text-muted-foreground">
                Hide internal chain-of-thought tags emitted by local reasoning models.
              </p>
            </div>
            <Switch
              id="conn-strip-think"
              checked={stripThinkTags}
              onCheckedChange={setStripThinkTags}
            />
          </div>
        )}

        {showCustomAuth && (
          <div className="space-y-3 border-t border-border pt-4">
            <p className="text-xs font-semibold text-foreground">
              Custom Authentication &amp; Headers
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="conn-auth-header">Auth Header Name</Label>
                <Input
                  id="conn-auth-header"
                  value={authHeaderName}
                  onChange={(e) => setAuthHeaderName(e.target.value)}
                  placeholder="Authorization"
                  className="font-mono text-xs"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="conn-auth-prefix">Auth Header Prefix</Label>
                <Input
                  id="conn-auth-prefix"
                  value={authHeaderPrefix}
                  onChange={(e) => setAuthHeaderPrefix(e.target.value)}
                  placeholder="Bearer "
                  className="font-mono text-xs"
                />
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label>Extra HTTP Headers</Label>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() =>
                    setCustomHeaders((prev) => [...prev, { key: "", value: "" }])
                  }
                >
                  <Plus className="size-3" aria-hidden="true" />
                  Add Header
                </Button>
              </div>
              {customHeaders.map((pair, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <Input
                    value={pair.key}
                    onChange={(e) =>
                      setCustomHeaders((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, key: e.target.value } : item
                        )
                      )
                    }
                    placeholder="X-Tenant-Id"
                    className="h-8 font-mono text-xs"
                  />
                  <Input
                    value={pair.value}
                    onChange={(e) =>
                      setCustomHeaders((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, value: e.target.value } : item
                        )
                      )
                    }
                    placeholder="acme-prod"
                    className="h-8 font-mono text-xs"
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="shrink-0 text-muted-foreground hover:text-destructive"
                    onClick={() =>
                      setCustomHeaders((prev) => prev.filter((_, i) => i !== idx))
                    }
                    aria-label="Remove header"
                  >
                    <Trash2 className="size-3.5" aria-hidden="true" />
                  </Button>
                </div>
              ))}
            </div>
          </div>
        )}

        {provider === "custom_http" && (
          <details open className="border-t border-border pt-4">
            <summary className="flex cursor-pointer select-none flex-wrap items-center justify-between gap-2 text-xs font-semibold text-foreground">
              <span>Typed JSON AST Request Adapter</span>
              <span className="font-mono text-[11px] font-normal text-muted-foreground">
                {httpMethod} &middot; {streamMode.toUpperCase()}
              </span>
            </summary>

            <div className="space-y-3 pt-3">
              <div className="grid grid-cols-2 gap-2.5">
                <div className="space-y-1">
                  <Label htmlFor="conn-http-method" className="text-xs">
                    HTTP Method
                  </Label>
                  <SelectField
                    id="conn-http-method"
                    size="sm"
                    value={httpMethod}
                    onValueChange={(v) => setHttpMethod(v as "POST" | "PUT")}
                    options={[
                      { value: "POST", label: "POST" },
                      { value: "PUT", label: "PUT" },
                    ]}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="conn-stream-mode" className="text-xs">
                    Response Mode
                  </Label>
                  <SelectField
                    id="conn-stream-mode"
                    size="sm"
                    value={streamMode}
                    onValueChange={(v) => setStreamMode(v as "json" | "sse")}
                    options={[
                      { value: "json", label: "JSON response" },
                      { value: "sse", label: "SSE stream" },
                    ]}
                  />
                </div>
              </div>

              <div className="space-y-1">
                <Label htmlFor="conn-body-template">Body Template (JSON)</Label>
                <Textarea
                  id="conn-body-template"
                  rows={5}
                  value={bodyTemplateText}
                  onChange={(e) => setBodyTemplateText(e.target.value)}
                  spellCheck={false}
                  className="font-mono text-xs"
                />
                <p className="text-[11px] text-muted-foreground">
                  Placeholders:{" "}
                  {`{{model_id}}, {{system_prompt}}, {{user_query}}, {{messages}}, {{temperature}}, {{max_tokens}}`}
                </p>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="conn-resp-path">
                    {streamMode === "sse" ? "Stream Chunk Path" : "Response Text Path"}
                  </Label>
                  <Input
                    id="conn-resp-path"
                    value={streamMode === "sse" ? streamTextPath : responseTextPath}
                    onChange={(e) =>
                      streamMode === "sse"
                        ? setStreamTextPath(e.target.value)
                        : setResponseTextPath(e.target.value)
                    }
                    placeholder={streamMode === "sse" ? "delta.text" : "data.generated_text"}
                    className="h-8 font-mono text-xs"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <Label htmlFor="conn-in-path">Input Tokens Path</Label>
                    <Input
                      id="conn-in-path"
                      value={usageInputPath}
                      onChange={(e) => setUsageInputPath(e.target.value)}
                      placeholder="meta.prompt_tokens"
                      className="h-8 font-mono text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="conn-out-path">Output Tokens Path</Label>
                    <Input
                      id="conn-out-path"
                      value={usageOutputPath}
                      onChange={(e) => setUsageOutputPath(e.target.value)}
                      placeholder="meta.completion_tokens"
                      className="h-8 font-mono text-xs"
                    />
                  </div>
                </div>
              </div>

              {templatePreview && (
                <div className="space-y-1">
                  <p className="text-[11px] font-medium text-muted-foreground">
                    Live Typed AST Preview
                  </p>
                  {templatePreview.ok ? (
                    <pre className="max-h-36 overflow-auto rounded-md border border-border bg-muted/30 p-2.5 font-mono text-[11px] text-foreground">
                      {templatePreview.formatted}
                    </pre>
                  ) : (
                    <p className="text-xs text-destructive">{templatePreview.error}</p>
                  )}
                </div>
              )}
            </div>
          </details>
        )}

        <div className="flex items-center justify-between gap-4 border-t border-border pt-4">
          <div className="min-w-0 space-y-0.5">
            <Label htmlFor="conn-is-default" className="cursor-pointer text-xs font-medium">
              Set as workspace default ({purpose})
            </Label>
            <p className="text-[11px] text-muted-foreground">
              Automatically pre-selected for new Knowledge Bases and Playground sessions.
            </p>
          </div>
          <Switch
            id="conn-is-default"
            checked={isDefault}
            onCheckedChange={setIsDefault}
          />
        </div>

        {testResult && (
          <div
            role={testResult.ok ? "status" : "alert"}
            className={
              testResult.ok
                ? "space-y-1 rounded-md border border-green/30 bg-green-soft p-3 text-xs"
                : "space-y-1 rounded-md border border-destructive/40 bg-destructive-soft p-3 text-xs"
            }
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-semibold tabular-nums">
                {testResult.ok ? (
                  <CheckCircle2 className="size-4 text-green" aria-hidden="true" />
                ) : (
                  <AlertTriangle className="size-4 text-destructive" aria-hidden="true" />
                )}
                {testResult.ok
                  ? `Connection verified (${testResult.latency_ms}ms)`
                  : `Connection failed${testResult.error_code ? ` (${testResult.error_code})` : ""}`}
              </span>
              {testResult.discovered_dimensions && (
                <Badge variant="secondary" className="font-mono text-[10px]">
                  {testResult.discovered_dimensions}d discovered
                </Badge>
              )}
            </div>
            {testResult.error && (
              <p className="break-words text-destructive">{testResult.error}</p>
            )}
            {testResult.ok && testResult.models.length > 0 && (
              <p className="truncate text-muted-foreground">
                Models detected: {testResult.models.slice(0, 5).join(", ")}
              </p>
            )}
          </div>
        )}

        {formError && <StatusBanner variant="error">{formError}</StatusBanner>}
      </DialogBody>

      <DialogFooter className="mx-0 mb-0 gap-2 px-5 py-3.5 sm:justify-between">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={handleTest}
          disabled={testing || saving}
        >
          {testing ? (
            <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <Play className="size-3.5" aria-hidden="true" />
          )}
          Test Connection
        </Button>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => onOpenChange(false)}
            disabled={saving}
          >
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={saving}>
            {saving && <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />}
            {isEditing ? "Save Changes" : "Save Connection"}
          </Button>
        </div>
      </DialogFooter>
    </form>
  );
}

export function LLMConnectionModal({
  open,
  onOpenChange,
  workspaceId,
  editingConnection,
  onSaved,
}: LLMConnectionModalProps) {
  const isEditing = Boolean(editingConnection);
  const formKey = editingConnection
    ? `edit-${editingConnection.id}-${editingConnection.updated_at}`
    : "create-new";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl">
        <DialogHeader className="border-b border-border px-5 py-4">
          <DialogTitle>
            {isEditing ? "Edit Model Connection" : "Add Model Connection"}
          </DialogTitle>
          <DialogDescription>
            API keys are encrypted at rest with AES-256-GCM bound to your workspace ID and
            are never returned after saving.
          </DialogDescription>
        </DialogHeader>

        {open && (
          <LLMConnectionForm
            key={formKey}
            workspaceId={workspaceId}
            editingConnection={editingConnection}
            onOpenChange={onOpenChange}
            onSaved={onSaved}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
