"use client";

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { BookOpen, KeyRound, Loader2, Plus, RefreshCw } from "lucide-react";
import { useWorkspace } from "@/context/workspace-context";
import { apiFetch } from "@/lib/api-client";
import { getApiBaseUrl } from "@/lib/config";
import { getApiKeyStatus } from "@/lib/api-key-scopes";
import { normalizeExternalApiBase } from "@/lib/api-quickstart-snippets";
import {
  PageHeader,
  PageShell,
  ReadOnlyNotice,
} from "@/components/layout/page-shell";
import { ApiDocsTab } from "@/components/api-keys/api-docs-tab";
import { ApiKeysManagerTab } from "@/components/api-keys/api-keys-manager-tab";
import { CreateApiKeyModal } from "@/components/api-keys/create-api-key-modal";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type {
  ApiKeyListResponse,
  ApiKeyRecord,
  ApiKeyWorkspaceSummary,
} from "@/types/rag-contracts";

type DeveloperApiTabId = "keys" | "docs";

const DEVELOPER_TABS = new Set<DeveloperApiTabId>(["keys", "docs"]);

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
  return "http://localhost:4010";
}

function ApiKeysHubContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { activeWorkspace, activeWorkspaceId, activeRole, canAdmin, knowledgeBases } =
    useWorkspace();

  const rawTab = (searchParams.get("tab") || "keys") as DeveloperApiTabId;
  const activeTab: DeveloperApiTabId = DEVELOPER_TABS.has(rawTab) ? rawTab : "keys";

  const [keys, setKeys] = useState<ApiKeyRecord[]>([]);
  const [summary, setSummary] = useState<ApiKeyWorkspaceSummary | null>(null);
  const [loadedWorkspaceId, setLoadedWorkspaceId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);

  const externalApiBase = resolveExternalApiBase();
  const loading =
    Boolean(activeWorkspaceId) && (refreshing || loadedWorkspaceId !== activeWorkspaceId);

  useEffect(() => {
    if (!activeWorkspaceId) return;
    let cancelled = false;
    apiFetch<ApiKeyListResponse>("/api/api-keys?include_revoked=true", {
      workspaceId: activeWorkspaceId,
    })
      .then((res) => {
        if (cancelled) return;
        setKeys(Array.isArray(res?.api_keys) ? res.api_keys : []);
        setSummary(res?.summary || null);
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

  const handleTabChange = (nextTab: string) => {
    router.replace(`/api-keys?tab=${encodeURIComponent(nextTab)}`, { scroll: false });
  };

  const firstActivePrefix = useMemo(() => {
    const first = keys.find((k) => getApiKeyStatus(k) === "active");
    return first?.key_prefix || null;
  }, [keys]);

  return (
    <PageShell width="wide">
      <PageHeader
        title="Developer API & Keys"
        description="Manage workspace-scoped rag_sk_live_ bearer keys, monitor 30-day API telemetry, and explore the complete /v1 REST & SSE reference."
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
            >
              <RefreshCw className={loading ? "animate-spin" : undefined} aria-hidden="true" />
              Refresh
            </Button>
            {canAdmin && (
              <Button type="button" size="sm" onClick={() => setCreateOpen(true)}>
                <Plus aria-hidden="true" />
                Create API Key
              </Button>
            )}
          </>
        }
      />

      {!canAdmin && <ReadOnlyNotice roleLabel={activeRole} scope="workspace API keys" />}

      <Tabs value={activeTab} onValueChange={handleTabChange}>
        <TabsList aria-label="Developer API sections">
          <TabsTrigger value="keys">
            <KeyRound aria-hidden="true" />
            API Keys
          </TabsTrigger>
          <TabsTrigger value="docs">
            <BookOpen aria-hidden="true" />
            API Documentation
          </TabsTrigger>
        </TabsList>

        <TabsContent value="keys">
          {activeWorkspaceId ? (
            <ApiKeysManagerTab
              workspaceId={activeWorkspaceId}
              canAdmin={canAdmin}
              externalApiBase={externalApiBase}
              knowledgeBases={knowledgeBases}
              keys={keys}
              summary={summary}
              loading={loading}
              error={error}
              onOpenCreate={() => setCreateOpen(true)}
              onKeysChange={setKeys}
            />
          ) : null}
        </TabsContent>

        <TabsContent value="docs">
          <ApiDocsTab
            externalApiBase={externalApiBase}
            knowledgeBases={knowledgeBases}
            selectedKeyPrefix={firstActivePrefix}
          />
        </TabsContent>
      </Tabs>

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
    </PageShell>
  );
}

export default function ApiKeysPage() {
  return (
    <Suspense
      fallback={
        <PageShell width="wide">
          <div className="flex items-center justify-center gap-2 py-16 text-xs text-muted-foreground">
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            Loading Developer API console…
          </div>
        </PageShell>
      }
    >
      <ApiKeysHubContent />
    </Suspense>
  );
}
