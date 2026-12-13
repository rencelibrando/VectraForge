"use client";

import { useState } from "react";
import { AlertTriangle, Database, KeyRound, Loader2 } from "lucide-react";
import { apiFetch } from "@/lib/api-client";
import { API_KEY_SCOPE_DEFINITIONS } from "@/lib/api-key-scopes";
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
  ApiKeyRecord,
  ApiKeyScope,
  ApiKeyUpdateResponse,
  KnowledgeBase,
} from "@/types/rag-contracts";

const EXPIRY_EDIT_OPTIONS = [
  { value: "keep", label: "Keep current expiration" },
  { value: "never", label: "Never expires" },
  { value: "30", label: "30 days from now" },
  { value: "90", label: "90 days from now" },
  { value: "365", label: "1 year from now" },
] as const;

const KB_SCOPE_OPTIONS = [
  { value: "all" as const, label: "All Workspace KBs" },
  { value: "selected" as const, label: "Specific KBs Only" },
];

type ExpiryEditMode = (typeof EXPIRY_EDIT_OPTIONS)[number]["value"];

interface EditApiKeyModalProps {
  apiKey: ApiKeyRecord | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string;
  knowledgeBases: KnowledgeBase[];
  onUpdated: (updated: ApiKeyRecord) => void;
}

export function EditApiKeyModal({
  apiKey,
  open,
  onOpenChange,
  workspaceId,
  knowledgeBases,
  onUpdated,
}: EditApiKeyModalProps) {
  const [name, setName] = useState(apiKey?.name || "");
  const [kbScopeMode, setKbScopeMode] = useState<"all" | "selected">(
    apiKey?.allowed_kb_ids === null ? "all" : "selected"
  );
  const [selectedKbIds, setSelectedKbIds] = useState<string[]>(apiKey?.allowed_kb_ids || []);
  const [scopes, setScopes] = useState<ApiKeyScope[]>(apiKey?.scopes || []);
  const [rateLimitRpm, setRateLimitRpm] = useState(String(apiKey?.rate_limit_rpm || 60));
  const [expiryMode, setExpiryMode] = useState<ExpiryEditMode>("keep");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!apiKey) return;
    setError(null);

    const trimmedName = name.trim();
    if (!trimmedName) {
      setError("Enter a descriptive name for this API key.");
      return;
    }
    if (kbScopeMode === "selected" && selectedKbIds.length === 0) {
      setError("Select at least one Knowledge Base or switch to All Workspace KBs.");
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
      if (expiryMode === "never") {
        payload.clear_expiry = true;
      } else if (expiryMode !== "keep") {
        payload.expires_in_days = Number.parseInt(expiryMode, 10);
      }

      const res = await apiFetch<ApiKeyUpdateResponse>(`/api/api-keys/${apiKey.id}`, {
        method: "PATCH",
        workspaceId,
        json: payload,
      });
      onUpdated(res.api_key);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update API key.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !submitting && onOpenChange(next)}>
      <DialogContent className="flex flex-col gap-0 overflow-hidden p-0 sm:max-w-xl">
        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <DialogHeader className="border-b border-border px-5 py-4">
            <DialogTitle className="flex items-center gap-2">
              <KeyRound className="size-4 text-primary" aria-hidden="true" />
              Edit API Key Settings
            </DialogTitle>
            <DialogDescription>
              Update permissions, Knowledge Base allowlist, rate limit, or expiration for{" "}
              <code className="font-mono text-foreground">{apiKey?.key_prefix}…</code> without
              changing the bearer secret.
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
              <Label htmlFor="edit-api-key-name" className="text-xs font-medium">
                Key Name
              </Label>
              <Input
                id="edit-api-key-name"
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

              {kbScopeMode === "selected" && (
                <div className="max-h-36 divide-y divide-border overflow-y-auto rounded-lg border border-border bg-card">
                  {knowledgeBases.length === 0 ? (
                    <p className="px-3 py-3 text-xs text-muted-foreground">
                      No Knowledge Bases exist in this workspace yet.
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
                              id={`edit-api-key-kb-${kb.id}`}
                              checked={checked}
                              onCheckedChange={() => toggleKb(kb.id)}
                            />
                            <Label
                              htmlFor={`edit-api-key-kb-${kb.id}`}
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
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => setScopes(API_KEY_SCOPE_DEFINITIONS.map((s) => s.id))}
                >
                  Select All
                </Button>
              </div>
              <div className="max-h-52 divide-y divide-border overflow-y-auto rounded-lg border border-border bg-card">
                {API_KEY_SCOPE_DEFINITIONS.map((item) => {
                  const checked = scopes.includes(item.id);
                  return (
                    <div
                      key={item.id}
                      className="flex items-start gap-2.5 px-3 py-2.5 transition-colors hover:bg-muted/35"
                    >
                      <Checkbox
                        id={`edit-api-key-scope-${item.id}`}
                        checked={checked}
                        onCheckedChange={() => toggleScope(item.id)}
                        className="mt-0.5 shrink-0"
                      />
                      <Label
                        htmlFor={`edit-api-key-scope-${item.id}`}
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
                <Label htmlFor="edit-api-key-rpm" className="text-xs font-medium">
                  Rate Limit (Requests / Min)
                </Label>
                <Input
                  id="edit-api-key-rpm"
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
                <Label htmlFor="edit-api-key-expiry" className="text-xs font-medium">
                  Expiration
                </Label>
                <SelectField
                  id="edit-api-key-expiry"
                  size="sm"
                  value={expiryMode}
                  onValueChange={(v) => setExpiryMode(v as ExpiryEditMode)}
                  options={EXPIRY_EDIT_OPTIONS}
                />
              </div>
            </div>
          </DialogBody>

          <DialogFooter className="mx-0 mb-0 px-5 py-3.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onOpenChange(false)}
              disabled={submitting}
              className="cursor-pointer"
            >
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={submitting} className="cursor-pointer">
              {submitting && <Loader2 className="animate-spin" aria-hidden="true" />}
              Save Changes
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
