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
import {
  DataTableShell,
  FilterToolbar,
  MetricStrip,
  MetricStripItem,
  PageHeader,
  PageShell,
  ReadOnlyNotice,
  StatusBanner,
} from "@/components/layout/page-shell";
import { ApiQuickstartPanel } from "@/components/api-keys/api-quickstart-panel";
import { CreateApiKeyModal } from "@/components/api-keys/create-api-key-modal";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SegmentedControlField } from "@/components/ui/segmented-control";
import { Skeleton } from "@/components/ui/skeleton";
import type {
  ApiKeyListResponse,
  ApiKeyRecord,
  ApiKeyRevokeResponse,
} from "@/types/rag-contracts";

type KeyStatusFilter = "all" | "active" | "revoked";

const STATUS_FILTER_OPTIONS = [
  { value: "all" as const, label: "All" },
  { value: "active" as const, label: "Active" },
  { value: "revoked" as const, label: "Revoked" },
];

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
  const loading =
    Boolean(activeWorkspaceId) && (refreshing || loadedWorkspaceId !== activeWorkspaceId);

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
            <Badge variant="outline" className="font-normal">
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
              className="cursor-pointer"
            >
              <RefreshCw className={loading ? "animate-spin" : undefined} aria-hidden="true" />
              Refresh
            </Button>
            {canAdmin && (
              <Button
                type="button"
                size="sm"
                onClick={() => setCreateOpen(true)}
                className="cursor-pointer"
              >
                <Plus aria-hidden="true" />
                Create API Key
              </Button>
            )}
          </>
        }
      />

      {!canAdmin && <ReadOnlyNotice roleLabel={activeRole} scope="workspace API keys" />}

      <MetricStrip columns={3}>
        <MetricStripItem
          label="Active API Keys"
          value={counts.active.toLocaleString()}
          subtext="Authorized to authenticate against /v1"
          icon={<KeyRound className="size-3.5" aria-hidden="true" />}
        />
        <MetricStripItem
          label="Revoked / Expired"
          value={counts.inactive.toLocaleString()}
          subtext="Immediately rejected with HTTP 401"
          icon={<Ban className="size-3.5" aria-hidden="true" />}
        />
        <MetricStripItem
          label="External API Endpoint"
          value={`${externalApiBase}/v1`}
          valueClassName="text-sm font-mono"
          subtext="Authorization: Bearer rag_sk_live_…"
          icon={
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => void handleCopyBaseUrl()}
              className="h-6 px-1.5 text-[11px] cursor-pointer"
            >
              {copiedBaseUrl ? (
                <>
                  <Check className="text-green" aria-hidden="true" />
                  Copied
                </>
              ) : (
                <>
                  <Globe className="sr-only" aria-hidden="true" />
                  <Copy aria-hidden="true" />
                  Copy
                </>
              )}
            </Button>
          }
        />
      </MetricStrip>

      {error && <StatusBanner variant="error">{error}</StatusBanner>}

      <FilterToolbar>
        <div className="relative w-full max-w-xs flex-1">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Filter API keys"
            placeholder="Filter keys by name, prefix, or scope…"
            className="bg-card pl-8"
          />
        </div>
        <SegmentedControlField
          ariaLabel="Filter API keys by status"
          value={statusFilter}
          onValueChange={setStatusFilter}
          options={STATUS_FILTER_OPTIONS}
        />
      </FilterToolbar>

      <DataTableShell
        header={
          <>
            <span className="text-xs font-semibold text-foreground tabular-nums">
              Workspace API Keys ({filteredKeys.length})
            </span>
            <span className="text-[11px] text-muted-foreground">
              Only key prefixes and SHA-256 hashes are stored.
            </span>
          </>
        }
        loading={loading}
        loadingState={
          <div className="space-y-2.5">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        }
        empty={!loading && filteredKeys.length === 0}
        emptyState={
          <div className="mx-auto flex max-w-md flex-col items-center gap-2">
            <KeyRound className="size-6 text-muted-foreground" aria-hidden="true" />
            <p className="text-sm font-semibold text-foreground">
              {keys.length === 0 ? "No API keys created yet" : "No keys match your filter"}
            </p>
            <p className="text-xs text-muted-foreground">
              {keys.length === 0
                ? "Generate a scoped API key to query Knowledge Bases, upload documents, or stream RAG answers from your own backend."
                : "Try clearing the search box or switching the status filter."}
            </p>
            {keys.length === 0 && canAdmin && (
              <Button
                type="button"
                size="sm"
                onClick={() => setCreateOpen(true)}
                className="mt-2 cursor-pointer"
              >
                <Plus aria-hidden="true" />
                Create First API Key
              </Button>
            )}
          </div>
        }
      >
        <table className="w-full min-w-[780px] border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-border bg-muted/30 text-[11px] font-medium text-muted-foreground">
              <th scope="col" className="px-4 py-2.5 font-medium">
                Name
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                Prefix
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                Allowed KBs
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                Scopes
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                RPM Limit
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                Last Used
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                Expires
              </th>
              <th scope="col" className="px-4 py-2.5 text-right font-medium">
                Actions
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {filteredKeys.map((key) => {
              const status = getKeyStatus(key);
              const isRevoked = status === "revoked";
              const isExpired = status === "expired";
              return (
                <tr
                  key={key.id}
                  className={`transition-colors hover:bg-muted/40 ${
                    isRevoked || isExpired ? "opacity-65" : ""
                  }`}
                >
                  <td className="px-4 py-3 align-top">
                    <div className="font-medium text-foreground">{key.name}</div>
                    <div className="mt-1 flex items-center gap-1.5">
                      {status === "active" && <Badge variant="success">Active</Badge>}
                      {isRevoked && <Badge variant="destructive">Revoked</Badge>}
                      {isExpired && <Badge variant="warning">Expired</Badge>}
                      <span className="text-[11px] text-muted-foreground">
                        Created {formatDate(key.created_at)}
                      </span>
                    </div>
                  </td>

                  <td className="px-4 py-3 align-top">
                    <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">
                      {key.key_prefix}…
                    </code>
                  </td>

                  <td className="px-4 py-3 align-top">
                    {key.allowed_kb_ids === null ? (
                      <Badge variant="outline">All KBs</Badge>
                    ) : (
                      <div className="flex max-w-[200px] flex-wrap gap-1">
                        {key.allowed_kb_ids.map((kbId) => (
                          <Badge key={kbId} variant="secondary" className="max-w-[180px] gap-1">
                            <Database aria-hidden="true" />
                            <span className="truncate">
                              {kbNameMap.get(kbId) || `${kbId.slice(0, 8)}…`}
                            </span>
                          </Badge>
                        ))}
                      </div>
                    )}
                  </td>

                  <td className="px-4 py-3 align-top">
                    <div className="flex max-w-[220px] flex-wrap gap-1">
                      {key.scopes.map((scope) => (
                        <Badge key={scope} variant="outline" className="font-mono text-[10px]">
                          {scope}
                        </Badge>
                      ))}
                    </div>
                  </td>

                  <td className="px-4 py-3 align-top font-mono whitespace-nowrap tabular-nums">
                    {key.rate_limit_rpm} / min
                  </td>

                  <td className="px-4 py-3 align-top whitespace-nowrap text-muted-foreground tabular-nums">
                    <span className="inline-flex items-center gap-1">
                      <Clock className="size-3" aria-hidden="true" />
                      {formatRelativeTime(key.last_used_at)}
                    </span>
                  </td>

                  <td className="px-4 py-3 align-top whitespace-nowrap text-muted-foreground tabular-nums">
                    {formatDate(key.expires_at)}
                  </td>

                  <td className="px-4 py-3 text-right align-top whitespace-nowrap">
                    {canAdmin && !isRevoked ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() => {
                          setRevokeError(null);
                          setRevokeTarget(key);
                        }}
                        className="cursor-pointer text-destructive hover:bg-destructive/10 hover:text-destructive"
                      >
                        Revoke
                      </Button>
                    ) : (
                      <span className="text-muted-foreground">--</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </DataTableShell>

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

      <AlertDialog
        open={Boolean(revokeTarget)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !revoking) {
            setRevokeTarget(null);
            setRevokeError(null);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Revoke API Key</AlertDialogTitle>
            <AlertDialogDescription>
              Revoking <strong>{revokeTarget?.name}</strong> (
              <code className="font-mono text-xs">{revokeTarget?.key_prefix}…</code>) immediately
              blocks all external requests using this key. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>

          {revokeError && (
            <p
              role="alert"
              className="rounded-md border border-destructive/30 bg-destructive-soft px-3 py-2 text-xs text-destructive"
            >
              {revokeError}
            </p>
          )}

          <AlertDialogFooter>
            <AlertDialogCancel disabled={revoking}>Cancel</AlertDialogCancel>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={revoking}
              onClick={() => void handleConfirmRevoke()}
              className="cursor-pointer"
            >
              {revoking && <Loader2 className="animate-spin" aria-hidden="true" />}
              Revoke Key Immediately
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </PageShell>
  );
}
