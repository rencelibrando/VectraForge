"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Ban,
  Check,
  Clock,
  Copy,
  Database,
  Globe,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  Search,
} from "lucide-react";
import { useWorkspace } from "@/context/workspace-context";
import { apiFetch } from "@/lib/api-client";
import { getApiBaseUrl } from "@/lib/config";
import { normalizeExternalApiBase } from "@/lib/api-quickstart-snippets";
import { PageHeader, PageShell, ReadOnlyNotice, StatusBanner } from "@/components/layout/page-shell";
import { ApiQuickstartPanel } from "@/components/api-keys/api-quickstart-panel";
import { CreateApiKeyModal } from "@/components/api-keys/create-api-key-modal";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import type {
  ApiKeyListResponse,
  ApiKeyRecord,
  ApiKeyRevokeResponse,
} from "@/types/rag-contracts";

type KeyStatusFilter = "all" | "active" | "revoked";

function getKeyStatus(key: ApiKeyRecord): "active" | "revoked" | "expired" {
  if (key.revoked_at) return "revoked";
  if (key.expires_at && Date.parse(key.expires_at) <= Date.now()) return "expired";
  return "active";
}

function formatDate(iso: string | null): string {
  if (!iso) return "Never";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return "Unknown";
  return dt.toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function formatRelativeTime(iso: string | null): string {
  if (!iso) return "Never";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "Unknown";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return `${Math.floor(diffHr / 24)}d ago`;
}

function resolveExternalApiBase(): string {
  const configured =
    process.env.NEXT_PUBLIC_API_URL ||
    process.env.NEXT_PUBLIC_BACKEND_URL ||
    getApiBaseUrl();
  if (configured) {
    return normalizeExternalApiBase(configured);
  }
  if (typeof window !== "undefined") {
    return normalizeExternalApiBase(window.location.origin);
  }
  return "http://localhost:4000";
}

export default function ApiKeysPage() {
  const { activeWorkspace, activeWorkspaceId, activeRole, canAdmin, knowledgeBases } =
    useWorkspace();

  const [keys, setKeys] = useState<ApiKeyRecord[]>([]);
  const [loadedWorkspaceId, setLoadedWorkspaceId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<KeyStatusFilter>("all");

  const [createOpen, setCreateOpen] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<ApiKeyRecord | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const [copiedBaseUrl, setCopiedBaseUrl] = useState(false);

  const externalApiBase = resolveExternalApiBase();
  const loading = Boolean(activeWorkspaceId) && (refreshing || loadedWorkspaceId !== activeWorkspaceId);

  const kbNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const kb of knowledgeBases) {
      map.set(kb.id, kb.name);
    }
    return map;
  }, [knowledgeBases]);

  useEffect(() => {
    if (!activeWorkspaceId) return;
    let cancelled = false;
    apiFetch<ApiKeyListResponse>("/api/api-keys?include_revoked=true", {
      workspaceId: activeWorkspaceId,
    })
      .then((res) => {
        if (cancelled) return;
        setKeys(Array.isArray(res?.api_keys) ? res.api_keys : []);
        setError(null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Failed to load API keys.");
      })
      .finally(() => {
        if (cancelled) return;
        setLoadedWorkspaceId(activeWorkspaceId);
        setRefreshing(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeWorkspaceId, refreshTick]);

  const handleRefresh = useCallback(() => {
    if (!activeWorkspaceId) return;
    setRefreshing(true);
    setRefreshTick((t) => t + 1);
  }, [activeWorkspaceId]);

  const counts = useMemo(() => {
    let active = 0;
    let inactive = 0;
    for (const item of keys) {
      if (getKeyStatus(item) === "active") active += 1;
      else inactive += 1;
    }
    return { active, inactive };
  }, [keys]);

  const filteredKeys = useMemo(() => {
    const q = search.trim().toLowerCase();
    return keys.filter((key) => {
      const status = getKeyStatus(key);
      if (statusFilter === "active" && status !== "active") return false;
      if (statusFilter === "revoked" && status === "active") return false;
      if (!q) return true;
      return (
        key.name.toLowerCase().includes(q) ||
        key.key_prefix.toLowerCase().includes(q) ||
        key.scopes.some((s) => s.toLowerCase().includes(q))
      );
    });
  }, [keys, search, statusFilter]);

  const firstActivePrefix = useMemo(() => {
    const first = keys.find((k) => getKeyStatus(k) === "active");
    return first?.key_prefix || null;
  }, [keys]);

  const handleCopyBaseUrl = async () => {
    try {
      await navigator.clipboard.writeText(`${externalApiBase}/v1`);
      setCopiedBaseUrl(true);
      setTimeout(() => setCopiedBaseUrl(false), 2000);
    } catch {
      // Ignore clipboard write errors
    }
  };

  const handleConfirmRevoke = async () => {
    if (!revokeTarget || !activeWorkspaceId) return;
    setRevoking(true);
    setRevokeError(null);
    try {
      const res = await apiFetch<ApiKeyRevokeResponse>(`/api/api-keys/${revokeTarget.id}`, {
        method: "DELETE",
        workspaceId: activeWorkspaceId,
      });
      setKeys((prev) =>
        prev.map((item) => (item.id === revokeTarget.id ? res.api_key : item))
      );
      setRevokeTarget(null);
    } catch (err) {
      setRevokeError(err instanceof Error ? err.message : "Failed to revoke API key.");
    } finally {
      setRevoking(false);
    }
  };

  return (
    <PageShell width="wide">
      <PageHeader
        title="Developer API Keys"
        description="Issue workspace-scoped rag_sk_live_ tokens with KB allowlists, granular scopes, and sliding-window rate limits."
        badge={
          activeWorkspace ? (
            <Badge variant="outline" className="text-xs font-normal">
              {activeWorkspace.name}
            </Badge>
          ) : null
        }
        actions={
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleRefresh}
              disabled={loading}
              className="gap-1.5 rounded-xl cursor-pointer"
            >
              <RefreshCw
                className={`w-4 h-4 ${loading ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
              Refresh
            </Button>
            {canAdmin && (
              <Button
                type="button"
                size="sm"
                onClick={() => setCreateOpen(true)}
                className="gap-1.5 rounded-xl cursor-pointer"
              >
                <Plus className="w-4 h-4" aria-hidden="true" />
                Create API Key
              </Button>
            )}
          </>
        }
      />

      {!canAdmin && (
        <ReadOnlyNotice roleLabel={activeRole} scope="workspace API keys" />
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card className="border-border/80">
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center gap-1.5 text-xs">
              <KeyRound className="w-3.5 h-3.5 text-primary" />
              Active API Keys
            </CardDescription>
            <CardTitle className="text-2xl font-bold">{counts.active}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            Authorized to authenticate against <code className="font-mono">/v1</code>.
          </CardContent>
        </Card>

        <Card className="border-border/80">
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center gap-1.5 text-xs">
              <Ban className="w-3.5 h-3.5 text-muted-foreground" />
              Revoked / Expired
            </CardDescription>
            <CardTitle className="text-2xl font-bold">{counts.inactive}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            Immediately rejected with HTTP 401 on any API request.
          </CardContent>
        </Card>

        <Card className="border-border/80">
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center gap-1.5 text-xs">
              <Globe className="w-3.5 h-3.5 text-primary" />
              External Developer API Endpoint
            </CardDescription>
            <div className="flex items-center justify-between gap-2 pt-1">
              <code className="text-xs font-mono font-semibold truncate">
                {externalApiBase}/v1
              </code>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => void handleCopyBaseUrl()}
                className="h-7 px-2 text-xs gap-1 shrink-0"
              >
                {copiedBaseUrl ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-green" aria-hidden="true" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                    Copy
                  </>
                )}
              </Button>
            </div>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            Authenticate with <code className="font-mono">Authorization: Bearer rag_sk_live_…</code>
          </CardContent>
        </Card>
      </div>

      {error && <StatusBanner variant="error">{error}</StatusBanner>}

      <Card className="border-border/80">
        <CardHeader className="pb-3">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <CardTitle className="text-base">Workspace API Keys</CardTitle>
              <CardDescription>
                Only key prefixes and SHA-256 hashes are stored. Create or revoke keys as a
                workspace owner or admin.
              </CardDescription>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  aria-label="Filter API keys"
                  placeholder="Filter keys…"
                  className="h-8 pl-8 w-44 text-xs"
                />
              </div>
              <div className="inline-flex rounded-lg border border-border p-0.5 bg-muted/30">
                {(["all", "active", "revoked"] as KeyStatusFilter[]).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setStatusFilter(tab)}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md capitalize transition-colors cursor-pointer ${
                      statusFilter === tab
                        ? "bg-background text-foreground shadow-2xs"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {tab}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </CardHeader>

        <CardContent>
          {loading ? (
            <div className="space-y-3">
              <Skeleton className="h-12 w-full rounded-xl" />
              <Skeleton className="h-12 w-full rounded-xl" />
              <Skeleton className="h-12 w-full rounded-xl" />
            </div>
          ) : filteredKeys.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border p-8 text-center space-y-3">
              <KeyRound className="w-8 h-8 mx-auto text-muted-foreground/70" />
              <div>
                <p className="text-sm font-semibold">
                  {keys.length === 0 ? "No API keys created yet" : "No keys match your filter"}
                </p>
                <p className="text-xs text-muted-foreground mt-1 max-w-md mx-auto">
                  {keys.length === 0
                    ? "Generate a scoped API key to query Knowledge Bases, upload documents, or stream RAG answers from your own backend."
                    : "Try clearing the search box or switching the status filter."}
                </p>
              </div>
              {keys.length === 0 && canAdmin && (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => setCreateOpen(true)}
                  className="gap-1.5"
                >
                  <Plus className="w-4 h-4" />
                  Create First API Key
                </Button>
              )}
            </div>
          ) : (
            <>
              <div className="space-y-3 md:hidden">
                {filteredKeys.map((key) => {
                  const status = getKeyStatus(key);
                  const isRevoked = status === "revoked";
                  const isExpired = status === "expired";
                  return (
                    <div
                      key={`m-${key.id}`}
                      className={`rounded-xl border border-border/80 p-3.5 space-y-2.5 text-xs ${
                        isRevoked || isExpired ? "opacity-65" : ""
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-semibold text-foreground truncate">{key.name}</p>
                          <code className="inline-block mt-1 rounded bg-muted px-2 py-0.5 text-[11px] font-mono">
                            {key.key_prefix}…
                          </code>
                        </div>
                        {status === "active" && (
                          <Badge
                            variant="outline"
                            className="text-[10px] bg-green-soft text-green border-green/30 shrink-0"
                          >
                            Active
                          </Badge>
                        )}
                        {isRevoked && (
                          <Badge variant="destructive" className="text-[10px] shrink-0">
                            Revoked
                          </Badge>
                        )}
                        {isExpired && (
                          <Badge
                            variant="outline"
                            className="text-[10px] bg-gold-soft text-gold border-gold/40 shrink-0"
                          >
                            Expired
                          </Badge>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {key.scopes.map((scope) => (
                          <Badge key={scope} variant="outline" className="text-[10px] font-mono">
                            {scope}
                          </Badge>
                        ))}
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground pt-1 border-t border-border/50">
                        <span>
                          {key.rate_limit_rpm} RPM &middot; Used {formatRelativeTime(key.last_used_at)}
                        </span>
                        {canAdmin && !isRevoked && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              setRevokeError(null);
                              setRevokeTarget(key);
                            }}
                            className="h-7 px-2 text-xs text-destructive hover:text-destructive hover:bg-destructive/10"
                          >
                            Revoke
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-sm border-collapse">
                <thead>
                  <tr className="border-b border-border text-left text-xs text-muted-foreground">
                    <th className="py-2.5 pr-4 font-medium">Name</th>
                    <th className="py-2.5 px-3 font-medium">Prefix</th>
                    <th className="py-2.5 px-3 font-medium">Allowed KBs</th>
                    <th className="py-2.5 px-3 font-medium">Scopes</th>
                    <th className="py-2.5 px-3 font-medium">RPM Limit</th>
                    <th className="py-2.5 px-3 font-medium">Last Used</th>
                    <th className="py-2.5 px-3 font-medium">Expires</th>
                    <th className="py-2.5 pl-3 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {filteredKeys.map((key) => {
                    const status = getKeyStatus(key);
                    const isRevoked = status === "revoked";
                    const isExpired = status === "expired";
                    return (
                      <tr
                        key={key.id}
                        className={isRevoked || isExpired ? "opacity-65" : undefined}
                      >
                        <td className="py-3 pr-4 align-top">
                          <div className="font-medium text-foreground">{key.name}</div>
                          <div className="mt-1 flex items-center gap-1.5">
                            {status === "active" && (
                              <Badge
                                variant="outline"
                                className="text-[10px] bg-green-soft text-green border-green/30"
                              >
                                Active
                              </Badge>
                            )}
                            {isRevoked && (
                              <Badge variant="destructive" className="text-[10px]">
                                Revoked
                              </Badge>
                            )}
                            {isExpired && (
                              <Badge
                                variant="outline"
                                className="text-[10px] bg-gold-soft text-gold border-gold/40"
                              >
                                Expired
                              </Badge>
                            )}
                            <span className="text-[11px] text-muted-foreground">
                              Created {formatDate(key.created_at)}
                            </span>
                          </div>
                        </td>

                        <td className="py-3 px-3 align-top">
                          <code className="rounded-md bg-muted px-2 py-0.5 text-xs font-mono">
                            {key.key_prefix}…
                          </code>
                        </td>

                        <td className="py-3 px-3 align-top">
                          {key.allowed_kb_ids === null ? (
                            <Badge variant="outline" className="text-[11px]">
                              All KBs
                            </Badge>
                          ) : (
                            <div className="flex flex-wrap gap-1 max-w-[200px]">
                              {key.allowed_kb_ids.map((kbId) => (
                                <Badge
                                  key={kbId}
                                  variant="secondary"
                                  className="text-[10px] gap-1 max-w-[180px]"
                                >
                                  <Database className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
                                  <span className="truncate">
                                    {kbNameMap.get(kbId) || `${kbId.slice(0, 8)}…`}
                                  </span>
                                </Badge>
                              ))}
                            </div>
                          )}
                        </td>

                        <td className="py-3 px-3 align-top">
                          <div className="flex flex-wrap gap-1 max-w-[220px]">
                            {key.scopes.map((scope) => (
                              <Badge
                                key={scope}
                                variant="outline"
                                className="text-[10px] font-mono"
                              >
                                {scope}
                              </Badge>
                            ))}
                          </div>
                        </td>

                        <td className="py-3 px-3 align-top whitespace-nowrap font-mono text-xs">
                          {key.rate_limit_rpm} / min
                        </td>

                        <td className="py-3 px-3 align-top whitespace-nowrap text-xs text-muted-foreground">
                          <span className="inline-flex items-center gap-1">
                            <Clock className="w-3 h-3" />
                            {formatRelativeTime(key.last_used_at)}
                          </span>
                        </td>

                        <td className="py-3 px-3 align-top whitespace-nowrap text-xs text-muted-foreground">
                          {formatDate(key.expires_at)}
                        </td>

                        <td className="py-3 pl-3 align-top text-right whitespace-nowrap">
                          {canAdmin && !isRevoked ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => {
                                setRevokeError(null);
                                setRevokeTarget(key);
                              }}
                              className="h-7 px-2.5 text-xs text-destructive hover:text-destructive hover:bg-destructive/10"
                            >
                              Revoke
                            </Button>
                          ) : (
                            <span className="text-xs text-muted-foreground">-</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            </>
          )}
        </CardContent>
      </Card>

      <ApiQuickstartPanel
        externalApiBase={externalApiBase}
        knowledgeBases={knowledgeBases}
        selectedKeyPrefix={firstActivePrefix}
      />

      {activeWorkspaceId && (
        <CreateApiKeyModal
          open={createOpen}
          onOpenChange={setCreateOpen}
          workspaceId={activeWorkspaceId}
          knowledgeBases={knowledgeBases}
          onCreated={(created) => {
            setKeys((prev) => [created, ...prev]);
          }}
        />
      )}

      <Dialog
        open={Boolean(revokeTarget)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !revoking) {
            setRevokeTarget(null);
            setRevokeError(null);
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-destructive">
              <Ban className="w-5 h-5" />
              Revoke API Key
            </DialogTitle>
            <DialogDescription>
              Revoking <strong>{revokeTarget?.name}</strong> (
              <code className="font-mono text-xs">{revokeTarget?.key_prefix}…</code>) immediately
              blocks all external requests using this key. This action cannot be undone.
            </DialogDescription>
          </DialogHeader>

          {revokeError && (
            <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive-soft p-3 text-xs text-destructive">
              {revokeError}
            </div>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={revoking}
              onClick={() => setRevokeTarget(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={revoking}
              onClick={() => void handleConfirmRevoke()}
              className="gap-1.5"
            >
              {revoking && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
              Revoke Key Immediately
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageShell>
  );
}
