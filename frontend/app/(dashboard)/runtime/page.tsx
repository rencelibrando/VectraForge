"use client";

import React, { Suspense, useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Cloud, Cpu, SlidersHorizontal } from "lucide-react";
import { PageHeader, PageShell, StatusBanner } from "@/components/layout/page-shell";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useWorkspace } from "@/context/workspace-context";
import { apiFetch } from "@/lib/api-client";

const RuntimeQueueSettingsTab = dynamic(
  () =>
    import("@/components/settings/runtime-queue-settings-tab").then(
      (mod) => mod.RuntimeQueueSettingsTab
    ),
  { ssr: false }
);

const EmbeddingComputeTab = dynamic(
  () =>
    import("@/components/settings/embedding-compute-tab").then(
      (mod) => mod.EmbeddingComputeTab
    ),
  { ssr: false }
);

const CloudBackupsTab = dynamic(
  () =>
    import("@/components/settings/cloud-backups-tab").then(
      (mod) => mod.CloudBackupsTab
    ),
  { ssr: false }
);

type RuntimeTabId = "runtime" | "embedding-compute" | "backups";

const VALID_TABS: ReadonlySet<RuntimeTabId> = new Set([
  "runtime",
  "embedding-compute",
  "backups",
]);

function normalizeRuntimeTab(raw: string | null): RuntimeTabId {
  if (raw && VALID_TABS.has(raw as RuntimeTabId)) {
    return raw as RuntimeTabId;
  }
  return "runtime";
}

function RuntimePageContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const { activeWorkspaceId, isOwner, isLoading: workspaceLoading } = useWorkspace();

  const [isPlatformOwner, setIsPlatformOwner] = useState(false);
  const [checkedOwner, setCheckedOwner] = useState(false);

  const activeTab = normalizeRuntimeTab(searchParams.get("tab"));

  useEffect(() => {
    let cancelled = false;

    async function verifyOwnerAccess() {
      try {
        const res = await apiFetch<{ is_platform_owner: boolean }>("/api/admin/me", {
          workspaceId: activeWorkspaceId,
        });
        if (!cancelled) {
          setIsPlatformOwner(Boolean(res?.is_platform_owner));
        }
      } catch {
        if (!cancelled) {
          setIsPlatformOwner(false);
        }
      } finally {
        if (!cancelled) {
          setCheckedOwner(true);
        }
      }
    }

    void verifyOwnerAccess();
    return () => {
      cancelled = true;
    };
  }, [activeWorkspaceId]);

  const handleTabChange = (nextTab: string) => {
    const normalized = normalizeRuntimeTab(nextTab);
    const params = new URLSearchParams(searchParams.toString());
    if (normalized === "runtime") {
      params.delete("tab");
    } else {
      params.set("tab", normalized);
    }
    const qs = params.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };

  const canManageRuntime = isOwner || isPlatformOwner;
  const workspaceKey = activeWorkspaceId ?? "default";

  return (
    <PageShell width="standard">
      <div className="space-y-6">
        <PageHeader
          title="Runtime & Backups"
          description="Configure live worker concurrency, remote embedding compute offload, and encrypted cloud snapshot destinations for your workspace."
        />

        {!workspaceLoading && checkedOwner && !canManageRuntime ? (
          <StatusBanner variant="warning" title="Workspace Owner Access Required">
            Only the active workspace owner or a platform administrator can manage Runtime & Queue,
            Embedding Compute, and Cloud Backups. Switch to a workspace you own or ask your workspace
            owner for assistance.
          </StatusBanner>
        ) : (
          <Tabs value={activeTab} onValueChange={handleTabChange} className="space-y-5">
            <TabsList aria-label="Runtime and backup sections">
              <TabsTrigger value="runtime">
                <SlidersHorizontal aria-hidden="true" />
                Runtime & Queue
              </TabsTrigger>
              <TabsTrigger value="embedding-compute">
                <Cpu aria-hidden="true" />
                Embedding Compute
              </TabsTrigger>
              <TabsTrigger value="backups">
                <Cloud aria-hidden="true" />
                Cloud Backups
              </TabsTrigger>
            </TabsList>

            <TabsContent value="runtime">
              <RuntimeQueueSettingsTab key={`runtime-${workspaceKey}`} />
            </TabsContent>

            <TabsContent value="embedding-compute">
              <EmbeddingComputeTab key={`embedding-compute-${workspaceKey}`} />
            </TabsContent>

            <TabsContent value="backups">
              <CloudBackupsTab key={`backups-${workspaceKey}`} />
            </TabsContent>
          </Tabs>
        )}
      </div>
    </PageShell>
  );
}

export default function RuntimePage() {
  return (
    <Suspense
      fallback={
        <PageShell width="standard">
          <PageHeader
            title="Runtime & Backups"
            description="Configure live worker concurrency, remote embedding compute offload, and encrypted cloud snapshot destinations for your workspace."
          />
        </PageShell>
      }
    >
      <RuntimePageContent />
    </Suspense>
  );
}
