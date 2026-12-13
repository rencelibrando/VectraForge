"use client";

import { useState } from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  Database,
  KeyRound,
  Loader2,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { MetricStrip, MetricStripItem } from "@/components/layout/page-shell";
import { apiFetch } from "@/lib/api-client";
import {
  API_KEY_SCOPE_DEFINITIONS,
  DEFAULT_CREATE_KEY_SCOPES,
} from "@/lib/api-key-scopes";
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
import { SegmentedControlField } from "@/components/ui/segmented-control";
import { SelectField } from "@/components/ui/select";
import type {
  ApiKeyCreateResponse,
  ApiKeyRecord,
  ApiKeyScope,
  KnowledgeBase,
} from "@/types/rag-contracts";

const EXPIRY_PRESETS = [
  { value: "never", label: "Never expires" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
  { value: "365", label: "1 year" },
] as const;

const KB_SCOPE_OPTIONS = [
  { value: "all" as const, label: "All Workspace KBs" },
  { value: "selected" as const, label: "Specific KBs Only" },
];

type ExpiryPreset = (typeof EXPIRY_PRESETS)[number]["value"];

interface CreateApiKeyModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string;
  knowledgeBases: KnowledgeBase[];
  onCreated: (created: ApiKeyRecord) => void;
}

export function CreateApiKeyModal({
  open,
  onOpenChange,
  workspaceId,
  knowledgeBases,
  onCreated,
}: CreateApiKeyModalProps) {
  const [name, setName] = useState("");
  const [kbScopeMode, setKbScopeMode] = useState<"all" | "selected">("all");
  const [selectedKbIds, setSelectedKbIds] = useState<string[]>([]);
  const [scopes, setScopes] = useState<ApiKeyScope[]>([...DEFAULT_CREATE_KEY_SCOPES]);
  const [rateLimitRpm, setRateLimitRpm] = useState("60");
  const [expiryPreset, setExpiryPreset] = useState<ExpiryPreset>("never");

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [revealedKey, setRevealedKey] = useState<ApiKeyCreateResponse | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [acknowledgedSaved, setAcknowledgedSaved] = useState(false);

  const resetForm = () => {
    setName("");
    setKbScopeMode("all");
    setSelectedKbIds([]);
    setScopes([...DEFAULT_CREATE_KEY_SCOPES]);
    setRateLimitRpm("60");
    setExpiryPreset("never");
    setError(null);
    setRevealedKey(null);
    setCopiedSecret(false);
    setAcknowledgedSaved(false);
  };

  const handleClose = (nextOpen: boolean) => {
    if (!nextOpen && revealedKey && !acknowledgedSaved) {
      return;
    }
    if (!nextOpen) {
      resetForm();
    }
    onOpenChange(nextOpen);
  };

  const toggleKb = (kbId: string) => {
    setSelectedKbIds((prev) =>
      prev.includes(kbId) ? prev.filter((id) => id !== kbId) : [...prev, kbId]
    );
  };

  const toggleScope = (scope: ApiKeyScope) => {
    setScopes((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope]
    );
  };

  const handleCopySecret = async () => {
    if (!revealedKey?.secret_key) return;
    try {
      await navigator.clipboard.writeText(revealedKey.secret_key);
      setCopiedSecret(true);
      setTimeout(() => setCopiedSecret(false), 2500);
    } catch {
      // Fallback: user can manually select the read-only input
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const trimmedName = name.trim();
    if (!trimmedName) {
      setError("Enter a descriptive name for this API key.");
      return;
    }
    if (kbScopeMode === "selected" && selectedKbIds.length === 0) {
      setError("Select at least one Knowledge Base or switch to All Knowledge Bases.");
      return;
    }
    if (scopes.length === 0) {
      setError("Select at least one permission scope.");
      return;
    }
    const parsedRpm = Number.parseInt(rateLimitRpm, 10);
    if (!Number.isInteger(parsedRpm) || parsedRpm < 1 || parsedRpm > 10000) {
      setError("Rate limit must be an integer between 1 and 10,000 requests per minute.");
      return;
    }

    setSubmitting(true);
    try {
      const payload: Record<string, unknown> = {
        name: trimmedName,
        allowed_kb_ids: kbScopeMode === "all" ? null : selectedKbIds,
        scopes,
        rate_limit_rpm: parsedRpm,
      };
      if (expiryPreset !== "never") {
        payload.expires_in_days = Number.parseInt(expiryPreset, 10);
      }

      const created = await apiFetch<ApiKeyCreateResponse>("/api/api-keys", {
        method: "POST",
        workspaceId,
        json: payload,
      });

      setRevealedKey(created);
      onCreated(created.api_key);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create API key.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="flex flex-col gap-0 overflow-hidden p-0 sm:max-w-xl">
        {revealedKey ? (
          <>
            <DialogHeader className="border-b border-border px-5 py-4">
              <DialogTitle className="flex items-center gap-2">
                <ShieldCheck className="size-4 text-green" aria-hidden="true" />
                Save Your New API Key
              </DialogTitle>
              <DialogDescription>
                This secret key is displayed once and stored only as a one-way SHA-256 hash.
              </DialogDescription>
            </DialogHeader>

            <DialogBody className="space-y-4 px-5 py-4">
              <div className="flex items-start gap-2.5 rounded-md border border-gold/30 bg-gold-soft px-3.5 py-2.5 text-xs text-foreground">
                <ShieldAlert className="mt-0.5 size-4 shrink-0 text-gold" aria-hidden="true" />
                <div>
                  <p className="font-semibold">Copy and store this key now.</p>
                  <p className="mt-0.5 text-muted-foreground">
                    After closing, you will only see the prefix{" "}
                    <code className="font-mono text-foreground">
                      {revealedKey.api_key.key_prefix}…
                    </code>
                    . If lost, rotate or revoke the key to issue a replacement.
                  </p>
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="revealed-secret-key" className="text-xs font-medium">
                  Secret Key ({revealedKey.api_key.name})
                </Label>
                <div className="flex items-center gap-2">
                  <Input
                    id="revealed-secret-key"
                    readOnly
                    value={revealedKey.secret_key}
                    onFocus={(e) => e.currentTarget.select()}
                    className="bg-muted/40 font-mono text-xs"
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => void handleCopySecret()}
                    className="shrink-0 cursor-pointer"
                  >
                    {copiedSecret ? (
                      <>
                        <Check className="text-green" aria-hidden="true" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy aria-hidden="true" />
                        Copy
                      </>
                    )}
                  </Button>
                </div>
              </div>

              <MetricStrip columns={2}>
                <MetricStripItem
                  label="Rate Limit"
                  value={`${revealedKey.api_key.rate_limit_rpm} req/min`}
                  valueClassName="text-sm font-mono"
                />
                <MetricStripItem
                  label="KB Access"
                  value={
                    revealedKey.api_key.allowed_kb_ids === null
                      ? "All workspace KBs"
                      : `${revealedKey.api_key.allowed_kb_ids.length} scoped KB(s)`
                  }
                  valueClassName="text-sm"
                />
              </MetricStrip>

              <div className="flex items-center gap-2.5 pt-1 text-xs">
                <Checkbox
                  id="api-key-acknowledged"
                  checked={acknowledgedSaved}
                  onCheckedChange={setAcknowledgedSaved}
                />
                <Label htmlFor="api-key-acknowledged" className="cursor-pointer text-xs font-normal">
                  I have copied and stored this secret key in a secure location.
                </Label>
              </div>
            </DialogBody>

            <DialogFooter className="mx-0 mb-0 px-5 py-3.5">
              <Button
                type="button"
                size="sm"
                disabled={!acknowledgedSaved}
                onClick={() => handleClose(false)}
                className="cursor-pointer"
              >
                Done
              </Button>
            </DialogFooter>
          </>
        ) : (
          <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <DialogHeader className="border-b border-border px-5 py-4">
              <DialogTitle className="flex items-center gap-2">
                <KeyRound className="size-4 text-primary" aria-hidden="true" />
                Create Scoped Developer API Key
              </DialogTitle>
              <DialogDescription>
                Issue a <code className="font-mono">rag_sk_live_</code> bearer token for external
                applications and agents calling <code className="font-mono">/v1</code>.
              </DialogDescription>
            </DialogHeader>

            <DialogBody className="space-y-4 px-5 py-4">
              {error && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive-soft px-3 py-2 text-xs text-destructive"
                >
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  <span>{error}</span>
                </div>
              )}

              <div className="space-y-1.5">
                <Label htmlFor="api-key-name" className="text-xs font-medium">
                  Key Name
                </Label>
                <Input
                  id="api-key-name"
                  placeholder="e.g. Customer Support Bot (Production)"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={120}
                  required
                />
              </div>

              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Label className="text-xs font-medium">Knowledge Base Scope</Label>
                  <SegmentedControlField
                    ariaLabel="Knowledge Base scope mode"
                    size="sm"
                    value={kbScopeMode}
                    onValueChange={setKbScopeMode}
                    options={KB_SCOPE_OPTIONS}
                  />
                </div>
                <p className="text-[11px] text-muted-foreground">
                  {kbScopeMode === "all"
                    ? "Access every current and future Knowledge Base in this workspace."
                    : "Least-privilege allowlist; requests targeting unlisted KBs return HTTP 403."}
                </p>

                {kbScopeMode === "selected" && (
                  <div className="max-h-40 divide-y divide-border overflow-y-auto rounded-lg border border-border bg-card">
                    {knowledgeBases.length === 0 ? (
                      <p className="px-3 py-3 text-xs text-muted-foreground">
                        No Knowledge Bases exist in this workspace yet. Create a KB first or choose
                        All Workspace KBs.
                      </p>
                    ) : (
                      knowledgeBases.map((kb) => {
                        const checked = selectedKbIds.includes(kb.id);
                        return (
                          <div
                            key={kb.id}
                            className="flex items-center justify-between gap-2 px-3 py-2 text-xs hover:bg-muted/40"
                          >
                            <div className="flex min-w-0 flex-1 items-center gap-2">
                              <Checkbox
                                id={`api-key-kb-${kb.id}`}
                                checked={checked}
                                onCheckedChange={() => toggleKb(kb.id)}
                              />
                              <Label
                                htmlFor={`api-key-kb-${kb.id}`}
                                className="flex min-w-0 cursor-pointer items-center gap-2 text-xs font-medium"
                              >
                                <Database
                                  className="size-3.5 shrink-0 text-muted-foreground"
                                  aria-hidden="true"
                                />
                                <span className="truncate">{kb.name}</span>
                              </Label>
                            </div>
                            <Badge variant="outline" className="shrink-0 font-mono text-[10px]">
                              {kb.embedding_dim}d
                            </Badge>
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Label className="text-xs font-medium">Permission Scopes</Label>
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => setScopes([...DEFAULT_CREATE_KEY_SCOPES])}
                    >
                      Core RAG
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() =>
                        setScopes(API_KEY_SCOPE_DEFINITIONS.map((item) => item.id))
                      }
                    >
                      Select All
                    </Button>
                  </div>
                </div>
                <div className="max-h-56 divide-y divide-border overflow-y-auto rounded-lg border border-border bg-card">
                  {API_KEY_SCOPE_DEFINITIONS.map((item) => {
                    const checked = scopes.includes(item.id);
                    return (
                      <div
                        key={item.id}
                        className="flex items-start gap-2.5 px-3 py-2.5 transition-colors hover:bg-muted/35"
                      >
                        <Checkbox
                          id={`api-key-scope-${item.id}`}
                          checked={checked}
                          onCheckedChange={() => toggleScope(item.id)}
                          className="mt-0.5 shrink-0"
                        />
                        <Label
                          htmlFor={`api-key-scope-${item.id}`}
                          className="block min-w-0 cursor-pointer font-normal"
                        >
                          <code className="font-mono text-xs font-semibold text-foreground">
                            {item.label}
                          </code>
                          <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
                            {item.description}
                          </p>
                        </Label>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="api-key-rpm" className="text-xs font-medium">
                    Rate Limit (Requests / Min)
                  </Label>
                  <Input
                    id="api-key-rpm"
                    type="number"
                    min={1}
                    max={10000}
                    value={rateLimitRpm}
                    onChange={(e) => setRateLimitRpm(e.target.value)}
                    required
                    className="tabular-nums"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="api-key-expiry" className="text-xs font-medium">
                    Expiration
                  </Label>
                  <SelectField
                    id="api-key-expiry"
                    size="sm"
                    value={expiryPreset}
                    onValueChange={(v) => setExpiryPreset(v as ExpiryPreset)}
                    options={EXPIRY_PRESETS}
                  />
                </div>
              </div>
            </DialogBody>

            <DialogFooter className="mx-0 mb-0 px-5 py-3.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => handleClose(false)}
                disabled={submitting}
                className="cursor-pointer"
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={submitting} className="cursor-pointer">
                {submitting && <Loader2 className="animate-spin" aria-hidden="true" />}
                Generate API Key
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
