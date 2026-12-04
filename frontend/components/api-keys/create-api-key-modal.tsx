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
import { apiFetch } from "@/lib/api-client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type {
  ApiKeyCreateResponse,
  ApiKeyRecord,
  ApiKeyScope,
  KnowledgeBase,
} from "@/types/rag-contracts";

const SCOPE_OPTIONS: ReadonlyArray<{
  id: ApiKeyScope;
  label: string;
  description: string;
}> = [
  {
    id: "retrieve",
    label: "retrieve",
    description: "Run hybrid vector + keyword retrieval via POST /v1/kbs/:kbId/retrieve.",
  },
  {
    id: "chat",
    label: "chat",
    description: "Stream or request grounded RAG answers via POST /v1/kbs/:kbId/chat.",
  },
  {
    id: "documents:read",
    label: "documents:read",
    description: "List documents and poll ingestion status via GET /v1/kbs/:kbId/documents.",
  },
  {
    id: "documents:write",
    label: "documents:write",
    description: "Upload, replace, and delete KB documents via POST/DELETE /v1/kbs/:kbId/documents.",
  },
];

const EXPIRY_PRESETS = [
  { value: "never", label: "Never expires" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
  { value: "365", label: "1 year" },
] as const;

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
  const [scopes, setScopes] = useState<ApiKeyScope[]>([
    "retrieve",
    "chat",
    "documents:read",
    "documents:write",
  ]);
  const [rateLimitRpm, setRateLimitRpm] = useState("60");
  const [expiryPreset, setExpiryPreset] = useState<ExpiryPreset>("never");

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // One-time reveal state after creation
  const [revealedKey, setRevealedKey] = useState<ApiKeyCreateResponse | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [acknowledgedSaved, setAcknowledgedSaved] = useState(false);

  const resetForm = () => {
    setName("");
    setKbScopeMode("all");
    setSelectedKbIds([]);
    setScopes(["retrieve", "chat", "documents:read", "documents:write"]);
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
      <DialogContent className="sm:max-w-xl max-h-[90vh] overflow-y-auto">
        {revealedKey ? (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <ShieldCheck className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
                Save Your New API Key
              </DialogTitle>
              <DialogDescription>
                This secret key is displayed once and stored only as a one-way SHA-256 hash.
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4 py-2">
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs text-amber-800 dark:text-amber-300 flex items-start gap-2.5">
                <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold">Copy and store this key now.</p>
                  <p className="mt-0.5">
                    After you close this dialog, you will only see the prefix{" "}
                    <code className="font-mono">{revealedKey.api_key.key_prefix}...</code>. If lost,
                    revoke the key and generate a replacement.
                  </p>
                </div>
              </div>

              <div className="space-y-2">
                <Label htmlFor="revealed-secret-key">Secret Key ({revealedKey.api_key.name})</Label>
                <div className="flex items-center gap-2">
                  <Input
                    id="revealed-secret-key"
                    readOnly
                    value={revealedKey.secret_key}
                    onFocus={(e) => e.currentTarget.select()}
                    className="font-mono text-xs bg-muted/40"
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => void handleCopySecret()}
                    className="shrink-0 gap-1.5"
                  >
                    {copiedSecret ? (
                      <>
                        <Check className="w-4 h-4 text-emerald-600" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-4 h-4" />
                        Copy
                      </>
                    )}
                  </Button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 rounded-xl border border-border bg-muted/20 p-3 text-xs">
                <div>
                  <span className="text-muted-foreground block">Rate Limit</span>
                  <span className="font-semibold">{revealedKey.api_key.rate_limit_rpm} req/min</span>
                </div>
                <div>
                  <span className="text-muted-foreground block">KB Access</span>
                  <span className="font-semibold">
                    {revealedKey.api_key.allowed_kb_ids === null
                      ? "All workspace KBs"
                      : `${revealedKey.api_key.allowed_kb_ids.length} scoped KB(s)`}
                  </span>
                </div>
              </div>

              <label className="flex items-center gap-2.5 text-sm cursor-pointer select-none pt-1">
                <input
                  type="checkbox"
                  checked={acknowledgedSaved}
                  onChange={(e) => setAcknowledgedSaved(e.target.checked)}
                  className="h-4 w-4 rounded border-border accent-primary"
                />
                <span>I have copied and stored this secret key in a secure location.</span>
              </label>
            </div>

            <DialogFooter>
              <Button
                type="button"
                disabled={!acknowledgedSaved}
                onClick={() => handleClose(false)}
              >
                Done
              </Button>
            </DialogFooter>
          </>
        ) : (
          <form onSubmit={handleSubmit}>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <KeyRound className="w-5 h-5 text-primary" />
                Create Scoped Developer API Key
              </DialogTitle>
              <DialogDescription>
                Issue a <code className="font-mono">rag_sk_live_</code> bearer token for external
                applications and agents calling <code className="font-mono">/v1</code>.
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4 py-4">
              {error && (
                <div className="rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              <div className="space-y-1.5">
                <Label htmlFor="api-key-name">Key Name</Label>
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
                <Label>Knowledge Base Scope</Label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setKbScopeMode("all")}
                    className={`rounded-xl border p-3 text-left transition-colors cursor-pointer ${
                      kbScopeMode === "all"
                        ? "border-primary bg-primary/5"
                        : "border-border hover:bg-muted/40"
                    }`}
                  >
                    <p className="text-sm font-medium">All Workspace KBs</p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Access every current and future KB in this workspace.
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => setKbScopeMode("selected")}
                    className={`rounded-xl border p-3 text-left transition-colors cursor-pointer ${
                      kbScopeMode === "selected"
                        ? "border-primary bg-primary/5"
                        : "border-border hover:bg-muted/40"
                    }`}
                  >
                    <p className="text-sm font-medium">Specific KBs Only</p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Least-privilege allowlist; other KBs return 403.
                    </p>
                  </button>
                </div>

                {kbScopeMode === "selected" && (
                  <div className="rounded-xl border border-border bg-muted/20 p-3 max-h-44 overflow-y-auto space-y-2">
                    {knowledgeBases.length === 0 ? (
                      <p className="text-xs text-muted-foreground">
                        No Knowledge Bases exist in this workspace yet. Create a KB first or choose
                        All Workspace KBs.
                      </p>
                    ) : (
                      knowledgeBases.map((kb) => {
                        const checked = selectedKbIds.includes(kb.id);
                        return (
                          <label
                            key={kb.id}
                            className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 hover:bg-muted/50 cursor-pointer text-sm"
                          >
                            <span className="flex items-center gap-2 min-w-0">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleKb(kb.id)}
                                className="h-4 w-4 rounded border-border accent-primary shrink-0"
                              />
                              <Database className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                              <span className="truncate font-medium">{kb.name}</span>
                            </span>
                            <Badge variant="outline" className="text-[10px] font-mono shrink-0">
                              {kb.embedding_dim}d
                            </Badge>
                          </label>
                        );
                      })
                    )}
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <Label>Permission Scopes</Label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {SCOPE_OPTIONS.map((item) => {
                    const checked = scopes.includes(item.id);
                    return (
                      <label
                        key={item.id}
                        className={`flex items-start gap-2.5 rounded-xl border p-2.5 cursor-pointer transition-colors ${
                          checked
                            ? "border-primary/60 bg-primary/5"
                            : "border-border hover:bg-muted/40"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleScope(item.id)}
                          className="h-4 w-4 rounded border-border accent-primary mt-0.5 shrink-0"
                        />
                        <div className="min-w-0">
                          <code className="text-xs font-semibold font-mono">{item.label}</code>
                          <p className="text-[11px] text-muted-foreground mt-0.5 leading-snug">
                            {item.description}
                          </p>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="api-key-rpm">Rate Limit (Requests / Min)</Label>
                  <Input
                    id="api-key-rpm"
                    type="number"
                    min={1}
                    max={10000}
                    value={rateLimitRpm}
                    onChange={(e) => setRateLimitRpm(e.target.value)}
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="api-key-expiry">Expiration</Label>
                  <select
                    id="api-key-expiry"
                    value={expiryPreset}
                    onChange={(e) => setExpiryPreset(e.target.value as ExpiryPreset)}
                    className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {EXPIRY_PRESETS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => handleClose(false)}
                disabled={submitting}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={submitting} className="gap-1.5">
                {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
                Generate API Key
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
