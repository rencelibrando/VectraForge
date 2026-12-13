"use client";

import React, { useState } from "react";
import { CheckCircle2, Loader2, Shield, Wifi, XCircle } from "lucide-react";
import { StatusBanner } from "@/components/layout/page-shell";
import { Badge } from "@/components/ui/badge";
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
import {
  COMPUTE_PROVIDER_LABELS,
  parseJsonObjectString,
  type TargetDraftState,
} from "@/lib/embedding-compute";
import type {
  EmbeddingComputeProbeResult,
  EmbeddingComputeProviderCatalogItem,
  EmbeddingComputeProviderType,
  EmbeddingModel,
} from "@/types/rag-contracts";

interface EmbeddingComputeTargetModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  draft: TargetDraftState;
  setDraft: React.Dispatch<React.SetStateAction<TargetDraftState>>;
  providers: EmbeddingComputeProviderCatalogItem[];
  localCatalogModels: EmbeddingModel[];
  saving: boolean;
  testing: boolean;
  error: string | null;
  probeResult: EmbeddingComputeProbeResult | null;
  hasExistingSecret: boolean;
  onTest: (catalogModelId: string) => Promise<void>;
  onSave: () => Promise<void>;
}

export function EmbeddingComputeTargetModal({
  open,
  onOpenChange,
  draft,
  setDraft,
  providers,
  localCatalogModels,
  saving,
  testing,
  error,
  probeResult,
  hasExistingSecret,
  onTest,
  onSave,
}: EmbeddingComputeTargetModalProps) {
  const [localError, setLocalError] = useState<string | null>(null);
  const [probeModelId, setProbeModelId] = useState<string>(
    localCatalogModels[0]?.id || "BAAI/bge-m3"
  );

  const selectedMeta = providers.find((p) => p.id === draft.provider);
  const displayError = localError || error;

  const handleProviderChange = (nextProvider: EmbeddingComputeProviderType) => {
    const meta = providers.find((p) => p.id === nextProvider);
    const nextConfig: Record<string, unknown> = {};
    for (const field of meta?.config_fields || []) {
      if (field.default_value !== undefined) {
        nextConfig[field.key] = field.default_value;
      }
    }
    setDraft((prev) => ({
      ...prev,
      provider: nextProvider,
      endpoint_url: meta?.default_endpoint_url || (prev.id ? prev.endpoint_url : ""),
      auth_header_name: meta?.default_auth_header_name || "Authorization",
      auth_header_prefix: meta?.default_auth_header_prefix ?? "Bearer ",
      max_batch_size: meta?.default_max_batch_size ?? prev.max_batch_size,
      max_concurrent_requests:
        meta?.default_max_concurrent_requests ?? prev.max_concurrent_requests,
      read_timeout_seconds: meta?.default_read_timeout_seconds ?? prev.read_timeout_seconds,
      provider_config: nextConfig,
    }));
  };

  const validateBeforeAction = (): boolean => {
    if (draft.name.trim().length < 2) {
      setLocalError("Target display name must be at least 2 characters.");
      return false;
    }
    if (!draft.endpoint_url.trim() && !selectedMeta?.default_endpoint_url) {
      setLocalError("Endpoint URL is required.");
      return false;
    }
    const headersCheck = parseJsonObjectString(draft.custom_headers_json, "Custom headers");
    if (!headersCheck.ok) {
      setLocalError(headersCheck.error);
      return false;
    }
    const overridesCheck = parseJsonObjectString(draft.model_overrides_json, "Model overrides");
    if (!overridesCheck.ok) {
      setLocalError(overridesCheck.error);
      return false;
    }
    setLocalError(null);
    return true;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validateBeforeAction()) return;
    await onSave();
  };

  const handleTestClick = async () => {
    if (!validateBeforeAction()) return;
    await onTest(probeModelId);
  };

  const providerOptions = (
    providers.length > 0
      ? providers.map((p) => ({ value: p.id, label: p.name }))
      : (Object.keys(COMPUTE_PROVIDER_LABELS) as EmbeddingComputeProviderType[]).map((key) => ({
          value: key,
          label: COMPUTE_PROVIDER_LABELS[key],
        }))
  );

  const probeModelOptions =
    localCatalogModels.length > 0
      ? localCatalogModels.map((m) => ({
          value: m.id,
          label: `${m.display_name} (${m.dimensions}d)`,
        }))
      : [{ value: "BAAI/bge-m3", label: "BAAI/bge-m3 (1024d)" }];

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setLocalError(null);
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {draft.id ? "Edit Embedding Compute Target" : "Add Remote Embedding Compute Target"}
          </DialogTitle>
          <DialogDescription>
            Offload open-weight embedding execution over HTTPS while keeping documents and vectors on-premises.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit}>
          <DialogBody className="max-h-[68vh] space-y-4 overflow-y-auto pr-1">
            {displayError && <StatusBanner variant="error">{displayError}</StatusBanner>}

            {probeResult && (
              <StatusBanner variant={probeResult.ok ? "success" : "error"}>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  {probeResult.ok ? (
                    <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />
                  ) : (
                    <XCircle className="size-3.5 shrink-0" aria-hidden="true" />
                  )}
                  <span className="font-medium">
                    {probeResult.ok
                      ? `Verified ${probeResult.discovered_dimensions}d output in ${probeResult.latency_ms}ms`
                      : probeResult.error || "Probe failed"}
                  </span>
                  {probeResult.worker_device && (
                    <Badge variant="outline" className="font-mono text-[10px]">
                      {probeResult.worker_device}
                      {probeResult.worker_gpu_name ? ` (${probeResult.worker_gpu_name})` : ""}
                    </Badge>
                  )}
                </div>
              </StatusBanner>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="ec-target-name" className="text-xs font-medium">
                  Target Name
                </Label>
                <Input
                  id="ec-target-name"
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  placeholder="e.g. Modal L4 GPU Worker"
                  className="text-xs"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="ec-provider" className="text-xs font-medium">
                  Compute Provider
                </Label>
                <SelectField
                  id="ec-provider"
                  value={draft.provider}
                  onValueChange={(v) => handleProviderChange(v as EmbeddingComputeProviderType)}
                  options={providerOptions}
                />
              </div>
            </div>

            {selectedMeta && (
              <p className="rounded-md border border-border bg-muted/30 px-3 py-2 text-[11px] text-muted-foreground">
                {selectedMeta.description}
              </p>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="ec-endpoint-url" className="text-xs font-medium">
                Endpoint URL
              </Label>
              <Input
                id="ec-endpoint-url"
                value={draft.endpoint_url}
                onChange={(e) => setDraft({ ...draft, endpoint_url: e.target.value })}
                placeholder={selectedMeta?.endpoint_placeholder || "https://..."}
                className="font-mono text-xs"
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="ec-api-key" className="text-xs font-medium">
                  API Key / Compute Token{" "}
                  {hasExistingSecret ? "(leave blank to keep saved)" : "(optional if unauthenticated)"}
                </Label>
                <Input
                  id="ec-api-key"
                  type="password"
                  autoComplete="new-password"
                  value={draft.api_key}
                  onChange={(e) =>
                    setDraft({ ...draft, api_key: e.target.value, clear_api_key: false })
                  }
                  placeholder={hasExistingSecret ? "Saved token encrypted at rest" : "Enter token"}
                  className="font-mono text-xs"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ec-auth-header" className="text-xs font-medium">
                  Auth Header
                </Label>
                <Input
                  id="ec-auth-header"
                  value={draft.auth_header_name}
                  onChange={(e) => setDraft({ ...draft, auth_header_name: e.target.value })}
                  className="font-mono text-xs"
                />
              </div>
            </div>

            {selectedMeta && selectedMeta.config_fields.length > 0 && (
              <div className="space-y-3 rounded-lg border border-border bg-muted/20 p-3">
                <p className="text-xs font-semibold text-foreground">Provider Options</p>
                <div className="grid gap-3 sm:grid-cols-2">
                  {selectedMeta.config_fields.map((field) => {
                    const currentVal = draft.provider_config[field.key];
                    if (field.type === "boolean") {
                      const checked =
                        currentVal !== undefined
                          ? Boolean(currentVal)
                          : Boolean(field.default_value);
                      return (
                        <div
                          key={field.key}
                          className="flex items-center justify-between gap-2 rounded-md border border-border bg-card px-3 py-2 sm:col-span-2"
                        >
                          <div>
                            <p className="text-xs font-medium text-foreground">{field.label}</p>
                            {field.help && (
                              <p className="text-[11px] text-muted-foreground">{field.help}</p>
                            )}
                          </div>
                          <Switch
                            aria-label={field.label}
                            checked={checked}
                            onCheckedChange={(next) =>
                              setDraft({
                                ...draft,
                                provider_config: {
                                  ...draft.provider_config,
                                  [field.key]: Boolean(next),
                                },
                              })
                            }
                          />
                        </div>
                      );
                    }
                    if (field.type === "select" && field.options) {
                      return (
                        <div key={field.key} className="space-y-1.5">
                          <Label className="text-xs font-medium">{field.label}</Label>
                          <SelectField
                            value={String(currentVal ?? field.default_value ?? "")}
                            onValueChange={(v) =>
                              setDraft({
                                ...draft,
                                provider_config: { ...draft.provider_config, [field.key]: v },
                              })
                            }
                            options={field.options}
                          />
                        </div>
                      );
                    }
                    if (field.type === "json") {
                      const strVal =
                        typeof currentVal === "string"
                          ? currentVal
                          : JSON.stringify(currentVal ?? field.default_value ?? {}, null, 2);
                      return (
                        <div key={field.key} className="space-y-1.5 sm:col-span-2">
                          <Label className="text-xs font-medium">{field.label}</Label>
                          <Textarea
                            rows={3}
                            value={strVal}
                            onChange={(e) => {
                              const text = e.target.value;
                              let nextVal: unknown = text;
                              try {
                                nextVal = JSON.parse(text);
                              } catch {
                                nextVal = text;
                              }
                              setDraft({
                                ...draft,
                                provider_config: { ...draft.provider_config, [field.key]: nextVal },
                              });
                            }}
                            className="font-mono text-[11px]"
                          />
                          {field.help && (
                            <p className="text-[11px] text-muted-foreground">{field.help}</p>
                          )}
                        </div>
                      );
                    }
                    return (
                      <div key={field.key} className="space-y-1.5">
                        <Label className="text-xs font-medium">{field.label}</Label>
                        <Input
                          type={field.type === "number" ? "number" : "text"}
                          value={String(currentVal ?? field.default_value ?? "")}
                          placeholder={field.placeholder}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              provider_config: {
                                ...draft.provider_config,
                                [field.key]:
                                  field.type === "number"
                                    ? Number(e.target.value || 0)
                                    : e.target.value,
                              },
                            })
                          }
                          className="font-mono text-xs"
                        />
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-4">
              <div className="space-y-1.5">
                <Label htmlFor="ec-batch-size" className="text-xs font-medium">
                  Max Batch
                </Label>
                <Input
                  id="ec-batch-size"
                  type="number"
                  min={1}
                  max={512}
                  value={draft.max_batch_size}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      max_batch_size: Math.max(1, Math.min(512, Number(e.target.value || 64))),
                    })
                  }
                  className="font-mono text-xs"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ec-concurrency" className="text-xs font-medium">
                  Concurrency
                </Label>
                <Input
                  id="ec-concurrency"
                  type="number"
                  min={1}
                  max={16}
                  value={draft.max_concurrent_requests}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      max_concurrent_requests: Math.max(
                        1,
                        Math.min(16, Number(e.target.value || 4))
                      ),
                    })
                  }
                  className="font-mono text-xs"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ec-connect-timeout" className="text-xs font-medium">
                  Connect (s)
                </Label>
                <Input
                  id="ec-connect-timeout"
                  type="number"
                  min={1}
                  max={60}
                  value={draft.connect_timeout_seconds}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      connect_timeout_seconds: Math.max(
                        1,
                        Math.min(60, Number(e.target.value || 10))
                      ),
                    })
                  }
                  className="font-mono text-xs"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ec-read-timeout" className="text-xs font-medium">
                  Read / Cold Start (s)
                </Label>
                <Input
                  id="ec-read-timeout"
                  type="number"
                  min={5}
                  max={300}
                  value={draft.read_timeout_seconds}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      read_timeout_seconds: Math.max(
                        5,
                        Math.min(300, Number(e.target.value || 120))
                      ),
                    })
                  }
                  className="font-mono text-xs"
                />
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-card px-3 py-2">
              <div>
                <p className="text-xs font-medium text-foreground">Enable Target</p>
                <p className="text-[11px] text-muted-foreground">
                  Disabled targets refuse offloaded traffic when Fail Closed is active.
                </p>
              </div>
              <Switch
                aria-label="Enable compute target"
                checked={draft.is_enabled}
                onCheckedChange={(checked) => setDraft({ ...draft, is_enabled: Boolean(checked) })}
              />
            </div>

            <div className="flex flex-wrap items-end justify-between gap-2 rounded-md border border-border bg-muted/20 p-3">
              <div className="min-w-[200px] flex-1 space-y-1">
                <Label htmlFor="ec-probe-model" className="text-xs font-medium">
                  Dimension Probe Model
                </Label>
                <SelectField
                  id="ec-probe-model"
                  size="sm"
                  value={probeModelId}
                  onValueChange={setProbeModelId}
                  options={probeModelOptions}
                />
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={testing || saving}
                onClick={() => void handleTestClick()}
              >
                {testing ? (
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Wifi className="size-3.5" aria-hidden="true" />
                )}
                Test &amp; Verify Dimensions
              </Button>
            </div>
          </DialogBody>

          <DialogFooter className="mt-3 flex-wrap justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <Shield className="size-3.5" aria-hidden="true" />
              AES-256-GCM encrypted &amp; SSRF DNS-pinned
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onOpenChange(false)}
                disabled={saving}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={saving || testing}>
                {saving && <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />}
                {draft.id ? "Save Changes" : "Create Target"}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
