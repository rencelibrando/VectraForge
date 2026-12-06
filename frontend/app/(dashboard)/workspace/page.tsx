"use client";

import React, { Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Building2, Loader2, ScrollText, Sparkles, Users } from "lucide-react";
import { useWorkspace } from "@/context/workspace-context";
import { PageHeader, PageShell } from "@/components/layout/page-shell";
import { WorkspaceAiDefaultsTab } from "@/components/settings/workspace-ai-defaults-tab";
import { WorkspaceAuditLogsTab } from "@/components/settings/workspace-audit-logs-tab";
import { WorkspaceIdentityTab } from "@/components/settings/workspace-identity-tab";
import { WorkspaceTeamTab } from "@/components/settings/workspace-team-tab";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

type WorkspaceTabId = "workspace" | "ai-defaults" | "team" | "audit-logs";

const WORKSPACE_TABS = new Set<WorkspaceTabId>([
  "workspace",
  "ai-defaults",
  "team",
  "audit-logs",
]);

function WorkspaceContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { activeWorkspace, activeRole, canAdmin } = useWorkspace();

  const rawTab = (searchParams.get("tab") || "workspace") as WorkspaceTabId;
  const activeTab: WorkspaceTabId = WORKSPACE_TABS.has(rawTab)
    ? rawTab
    : "workspace";

  const handleTabChange = (nextTab: string) => {
    router.replace(`/workspace?tab=${encodeURIComponent(nextTab)}`, {
      scroll: false,
    });
  };

  return (
    <PageShell width="standard">
      <PageHeader
        title="Workspace"
        description="Manage workspace identity, default AI behavior, and team access permissions."
        badge={
          activeWorkspace ? (
            <Badge variant="outline" className="text-xs font-normal">
              Workspace: {activeWorkspace.name}
              {activeRole ? ` (${activeRole})` : ""}
            </Badge>
          ) : null
        }
      />

      <Tabs
        value={activeTab}
        onValueChange={handleTabChange}
        className="space-y-6"
      >
        <TabsList aria-label="Workspace sections">
          <TabsTrigger value="workspace">
            <Building2 className="w-4 h-4" aria-hidden="true" />
            Workspace
          </TabsTrigger>
          <TabsTrigger value="ai-defaults">
            <Sparkles className="w-4 h-4" aria-hidden="true" />
            AI Defaults
          </TabsTrigger>
          <TabsTrigger value="team">
            <Users className="w-4 h-4" aria-hidden="true" />
            Team &amp; Access
          </TabsTrigger>
          {canAdmin && (
            <TabsTrigger value="audit-logs">
              <ScrollText className="w-4 h-4" aria-hidden="true" />
              Audit Logs
            </TabsTrigger>
          )}
        </TabsList>

        <TabsContent value="workspace">
          <WorkspaceIdentityTab />
        </TabsContent>

        <TabsContent value="ai-defaults">
          <WorkspaceAiDefaultsTab />
        </TabsContent>

        <TabsContent value="team">
          <WorkspaceTeamTab />
        </TabsContent>

        <TabsContent value="audit-logs">
          <WorkspaceAuditLogsTab />
        </TabsContent>
      </Tabs>
    </PageShell>
  );
}

export default function WorkspacePage() {
  return (
    <Suspense
      fallback={
        <PageShell width="standard">
          <div className="py-16 flex items-center justify-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            Loading workspace settings…
          </div>
        </PageShell>
      }
    >
      <WorkspaceContent />
    </Suspense>
  );
}
