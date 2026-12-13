"use client";

import React, { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Loader2 } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { PageHeader, PageShell, SectionGroup } from "@/components/layout/page-shell";
import { ProfileInfoCard } from "@/components/settings/profile-info-card";
import { SecurityPasswordCard } from "@/components/settings/security-password-card";
import { AccountDangerCard } from "@/components/settings/account-danger-card";

const WORKSPACE_REDIRECT_TABS = new Set(["workspace", "ai-defaults", "team"]);
const RUNTIME_REDIRECT_TABS = new Set(["runtime", "embedding-compute", "backups"]);

function SettingsContent() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const [email, setEmail] = useState("");

  const requestedTab = searchParams.get("tab") || "profile";
  const isWorkspaceRedirect = WORKSPACE_REDIRECT_TABS.has(requestedTab);
  const isRuntimeRedirect = RUNTIME_REDIRECT_TABS.has(requestedTab);

  useEffect(() => {
    if (isWorkspaceRedirect) {
      router.replace(`/workspace?tab=${encodeURIComponent(requestedTab)}`);
    } else if (isRuntimeRedirect) {
      router.replace(`/runtime?tab=${encodeURIComponent(requestedTab)}`);
    }
  }, [isRuntimeRedirect, isWorkspaceRedirect, requestedTab, router]);

  useEffect(() => {
    let cancelled = false;
    async function loadSessionEmail() {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session || cancelled) return;
      setEmail(session.user.email || "");
    }
    void loadSessionEmail();
    return () => {
      cancelled = true;
    };
  }, []);

  if (isWorkspaceRedirect || isRuntimeRedirect) {
    return (
      <PageShell width="standard">
        <div className="flex items-center justify-center gap-2 py-16 text-xs text-muted-foreground">
          <Loader2 className="size-4 animate-spin" aria-hidden="true" />
          {isRuntimeRedirect
            ? "Redirecting to Runtime & Backups…"
            : "Redirecting to Workspace settings…"}
        </div>
      </PageShell>
    );
  }

  return (
    <PageShell width="standard">
      <div className="space-y-6">
        <PageHeader
          title="Settings"
          description="Manage your personal account profile, password, and security."
        />

        <SectionGroup>
          <ProfileInfoCard onEmailResolved={setEmail} />
          <SecurityPasswordCard email={email} />
          <AccountDangerCard />
        </SectionGroup>
      </div>
    </PageShell>
  );
}

export default function SettingsPage() {
  return (
    <Suspense
      fallback={
        <PageShell width="standard">
          <div className="flex items-center justify-center gap-2 py-16 text-xs text-muted-foreground">
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            Loading settings…
          </div>
        </PageShell>
      }
    >
      <SettingsContent />
    </Suspense>
  );
}
