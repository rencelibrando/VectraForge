"use client";

import React, { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { RefreshCw } from "lucide-react";
import {
  PageHeader,
  PageShell,
  ReadOnlyNotice,
  StatusBanner,
} from "@/components/layout/page-shell";
import { BlueprintsLibraryTab } from "@/components/templates/blueprints-library-tab";
import { KbVersionsTab } from "@/components/templates/kb-versions-tab";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useWorkspace } from "@/context/workspace-context";
import { ApiError, apiFetch } from "@/lib/api-client";
import type {
  BlueprintCategory,
  KbConfigVersion,
  PipelineBlueprint,
} from "@/types/rag-contracts";

export default function PipelineBlueprintsPage() {
  const { activeWorkspaceId, activeRole, canEdit, knowledgeBases, refreshKbs } = useWorkspace();
  return (
    <Suspense fallback={null}>
      <PipelineBlueprintsContent
        key={activeWorkspaceId || "none"}
        activeWorkspaceId={activeWorkspaceId}
        activeRole={activeRole}
        canEdit={canEdit}
        knowledgeBases={knowledgeBases}
        refreshKbs={refreshKbs}
      />
    </Suspense>
  );
}

function PipelineBlueprintsContent({
  activeWorkspaceId,
  activeRole,
  canEdit,
  knowledgeBases,
  refreshKbs,
}: Pick<
  ReturnType<typeof useWorkspace>,
  "activeWorkspaceId" | "activeRole" | "canEdit" | "knowledgeBases" | "refreshKbs"
>) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const initialTab = searchParams.get("tab") === "versions" ? "versions" : "blueprints";

  const scopedKnowledgeBases = knowledgeBases.filter((kb) => kb.workspace_id === activeWorkspaceId);
  const [activeTab, setActiveTab] = useState(initialTab);
  const [blueprints, setBlueprints] = useState<PipelineBlueprint[]>([]);
  const [loading, setLoading] = useState(Boolean(activeWorkspaceId));
  const [busy, setBusy] = useState(false);
  const [versionTick, setVersionTick] = useState(0);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; message: string } | null>(
    null
  );
  const reqSeqRef = useRef(0);

  const handleTabChange = (next: string) => {
    setActiveTab(next);
    const params = new URLSearchParams(searchParams.toString());
    if (next === "blueprints") params.delete("tab");
    else params.set("tab", next);
    const qs = params.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };

  const loadBlueprints = useCallback(async () => {
    if (!activeWorkspaceId) return;
    const reqId = ++reqSeqRef.current;
    setLoading(true);
    try {
      const res = await apiFetch<{ blueprints: PipelineBlueprint[] }>("/api/blueprints", {
        workspaceId: activeWorkspaceId,
      });
      if (reqId !== reqSeqRef.current) return;
      setBlueprints(res.blueprints || []);
    } catch (err) {
      if (reqId !== reqSeqRef.current) return;
      setFeedback({
        type: "error",
        message: err instanceof ApiError ? err.message : "Failed to load pipeline blueprints.",
      });
    } finally {
      if (reqId === reqSeqRef.current) setLoading(false);
    }
  }, [activeWorkspaceId]);

  useEffect(() => {
    let active = true;
    const run = async () => {
      if (!active) return;
      await loadBlueprints();
    };
    void run();
    return () => {
      active = false;
    };
  }, [loadBlueprints]);

  const handleCreate = async (payload: {
    name: string;
    description: string;
    category: BlueprintCategory;
    source_kb_id?: string | null;
    config?: Record<string, unknown>;
  }): Promise<boolean> => {
    if (!activeWorkspaceId) return false;
    setBusy(true);
    setFeedback(null);
    try {
      await apiFetch("/api/blueprints", {
        method: "POST",
        workspaceId: activeWorkspaceId,
        json: payload,
      });
      setFeedback({ type: "success", message: `Saved pipeline blueprint "${payload.name}".` });
      await loadBlueprints();
      return true;
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof ApiError ? err.message : "Failed to create blueprint.",
      });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const handleApply = async (
    blueprint: PipelineBlueprint,
    kbIds: string[],
    applyChunking: boolean
  ): Promise<boolean> => {
    if (!activeWorkspaceId) return false;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{ applied_count: number }>(
        `/api/blueprints/${blueprint.id}/apply`,
        {
          method: "POST",
          workspaceId: activeWorkspaceId,
          json: { kb_ids: kbIds, apply_chunking: applyChunking },
        }
      );
      setFeedback({
        type: "success",
        message: `Applied "${blueprint.name}" to ${res.applied_count} Knowledge Base(s).`,
      });
      await refreshKbs();
      setVersionTick((t) => t + 1);
      return true;
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof ApiError ? err.message : "Failed to apply blueprint.",
      });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (blueprint: PipelineBlueprint) => {
    if (!activeWorkspaceId) return;
    setBusy(true);
    setFeedback(null);
    try {
      await apiFetch(`/api/blueprints/${blueprint.id}`, {
        method: "DELETE",
        workspaceId: activeWorkspaceId,
      });
      setFeedback({ type: "success", message: `Deleted blueprint "${blueprint.name}".` });
      await loadBlueprints();
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof ApiError ? err.message : "Failed to delete blueprint.",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRollback = async (kbId: string, version: KbConfigVersion) => {
    if (!activeWorkspaceId) return;
    setBusy(true);
    setFeedback(null);
    try {
      await apiFetch(`/api/kbs/${kbId}/versions/${version.id}/rollback`, {
        method: "POST",
        workspaceId: activeWorkspaceId,
      });
      setFeedback({
        type: "success",
        message: `Rolled back Knowledge Base configuration to v${version.version_number}.`,
      });
      await refreshKbs();
      setVersionTick((t) => t + 1);
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof ApiError ? err.message : "Failed to rollback KB configuration.",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <PageShell width="wide">
      <PageHeader
        title="Blueprints"
        description="Save reusable RAG pipeline templates, roll configurations across Knowledge Bases, diff snapshots, and roll back safely."
        actions={
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              void loadBlueprints();
              setVersionTick((t) => t + 1);
            }}
            className="cursor-pointer"
          >
            <RefreshCw className={loading ? "animate-spin" : undefined} aria-hidden="true" />
            Refresh
          </Button>
        }
      />

      {!canEdit && <ReadOnlyNotice roleLabel={activeRole} scope="blueprints or KB versions" />}

      {feedback && (
        <StatusBanner
          variant={feedback.type === "error" ? "error" : "success"}
          onDismiss={() => setFeedback(null)}
        >
          {feedback.message}
        </StatusBanner>
      )}

      <Tabs value={activeTab} onValueChange={handleTabChange}>
        <TabsList>
          <TabsTrigger value="blueprints">Blueprints Library ({blueprints.length})</TabsTrigger>
          <TabsTrigger value="versions">KB Version History</TabsTrigger>
        </TabsList>

        <TabsContent value="blueprints">
          <BlueprintsLibraryTab
            blueprints={blueprints}
            knowledgeBases={scopedKnowledgeBases}
            loading={loading}
            canEdit={canEdit}
            busy={busy}
            onCreate={handleCreate}
            onApply={handleApply}
            onDelete={handleDelete}
          />
        </TabsContent>

        <TabsContent value="versions">
          <KbVersionsTab
            workspaceId={activeWorkspaceId}
            knowledgeBases={scopedKnowledgeBases}
            canEdit={canEdit}
            busy={busy}
            refreshTick={versionTick}
            onRollback={handleRollback}
          />
        </TabsContent>
      </Tabs>
    </PageShell>
  );
}
