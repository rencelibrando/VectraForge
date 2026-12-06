"use client";

import React, { Suspense, useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";
import { Cloud, Cpu, Loader2, User } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { apiFetch } from "@/lib/api-client";
import { PageHeader, PageShell } from "@/components/layout/page-shell";
import { ProfileInfoCard } from "@/components/settings/profile-info-card";
import { SecurityPasswordCard } from "@/components/settings/security-password-card";
import { AccountDangerCard } from "@/components/settings/account-danger-card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

const RuntimeQueueSettingsTab = dynamic(
  () =>
    import("@/components/settings/runtime-queue-settings-tab").then(
      (mod) => mod.RuntimeQueueSettingsTab
    ),
  {
    ssr: false,
    loading: () => (
      <div className="py-12 flex items-center justify-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
        Loading platform runtime settings…
      </div>
    ),
  }
);

const CloudBackupsTab = dynamic(
  () =>
    import("@/components/settings/cloud-backups-tab").then((mod) => mod.CloudBackupsTab),
  {
    ssr: false,
    loading: () => (
      <div className="py-12 flex items-center justify-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
        Loading cloud backup settings…
      </div>
    ),
  }
);

type SettingsTabId = "profile" | "runtime" | "backups";

const WORKSPACE_REDIRECT_TABS = new Set(["workspace", "ai-defaults", "team"]);

function SettingsContent() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const [email, setEmail] = useState("");
  const [isPlatformOwner, setIsPlatformOwner] = useState(false);
  const [ownerChecked, setOwnerChecked] = useState(false);

  const requestedTab = searchParams.get("tab") || "profile";
  const isWorkspaceRedirect = WORKSPACE_REDIRECT_TABS.has(requestedTab);

  useEffect(() => {
    if (isWorkspaceRedirect) {
      router.replace(`/workspace?tab=${encodeURIComponent(requestedTab)}`);
    }
  }, [isWorkspaceRedirect, requestedTab, router]);

  useEffect(() => {
    let cancelled = false;
    async function checkOwner() {
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (!session || cancelled) return;

        setEmail(session.user.email || "");

        const res = await apiFetch<{ is_platform_owner: boolean }>("/api/admin/me", {
          token: session.access_token,
          skipWorkspace: true,
        }).catch(() => ({ is_platform_owner: false }));

        if (!cancelled) {
          setIsPlatformOwner(Boolean(res?.is_platform_owner));
        }
      } finally {
        if (!cancelled) setOwnerChecked(true);
      }
    }
    void checkOwner();
    return () => {
      cancelled = true;
    };
  }, []);

  if (isWorkspaceRedirect) {
    return (
      <PageShell width="standard">
        <div className="py-16 flex items-center justify-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
          Redirecting to Workspace settings…
        </div>
      </PageShell>
    );
  }

  const activeTab: SettingsTabId = (() => {
    if (requestedTab === "profile") return "profile";
    if (requestedTab === "runtime" || requestedTab === "backups") {
      if (!ownerChecked || isPlatformOwner) return requestedTab;
      return "profile";
    }
    return "profile";
  })();

  const handleTabChange = (nextTab: string) => {
    router.replace(`/settings?tab=${encodeURIComponent(nextTab)}`, { scroll: false });
  };

  return (
    <PageShell width="standard">
      <PageHeader
        title="Settings"
        description="Manage personal account security and platform operations."
      />

      <Tabs value={activeTab} onValueChange={handleTabChange} className="space-y-6">
        <TabsList aria-label="Settings sections">
          <TabsTrigger value="profile">
            <User className="w-4 h-4" aria-hidden="true" />
            Profile &amp; Security
          </TabsTrigger>
          {isPlatformOwner && (
            <TabsTrigger value="runtime">
              <Cpu className="w-4 h-4" aria-hidden="true" />
              Runtime &amp; Queue
            </TabsTrigger>
          )}
          {isPlatformOwner && (
            <TabsTrigger value="backups">
              <Cloud className="w-4 h-4" aria-hidden="true" />
              Cloud Backups
            </TabsTrigger>
          )}
        </TabsList>

        <TabsContent value="profile" className="space-y-6">
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-6 items-start">
            <ProfileInfoCard onEmailResolved={setEmail} />
            <SecurityPasswordCard email={email} />
          </div>
          <AccountDangerCard />
        </TabsContent>

        {isPlatformOwner && (
          <TabsContent value="runtime">
            <RuntimeQueueSettingsTab />
          </TabsContent>
        )}

        {isPlatformOwner && (
          <TabsContent value="backups">
            <CloudBackupsTab />
          </TabsContent>
        )}
      </Tabs>
    </PageShell>
  );
}

export default function SettingsPage() {
  return (
    <Suspense
      fallback={
        <PageShell width="standard">
          <div className="py-16 flex items-center justify-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            Loading settings…
          </div>
        </PageShell>
      }
    >
      <SettingsContent />
    </Suspense>
  );
}
