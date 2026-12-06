"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { useAuth } from "@/context/auth-context";
import { useWorkspace } from "@/context/workspace-context";
import { apiFetch } from "@/lib/api-client";
import { resolveSidebarViewLabel } from "@/lib/team-ops";
import type {
  PipelineJobsSummary,
  WorkspaceOnlineMember,
  WorkspacePresenceResponse,
} from "@/types/rag-contracts";

const HEARTBEAT_INTERVAL_MS = 30_000;
const PRESENCE_POLL_MS = 20_000;
const JOBS_SUMMARY_POLL_MS = 15_000;

export function useWorkspacePresence() {
  const pathname = usePathname();
  const { user, session } = useAuth();
  const { activeWorkspaceId } = useWorkspace();

  const [presenceState, setPresenceState] = useState<{
    workspaceId: string | null;
    members: WorkspaceOnlineMember[];
    count: number;
  }>({ workspaceId: null, members: [], count: 0 });

  const [jobsState, setJobsState] = useState<{
    workspaceId: string | null;
    summary: PipelineJobsSummary | null;
  }>({ workspaceId: null, summary: null });

  const viewLabel = resolveSidebarViewLabel(pathname);
  const viewLabelRef = useRef(viewLabel);
  useEffect(() => {
    viewLabelRef.current = viewLabel;
  }, [viewLabel]);

  const sendWorkspaceHeartbeat = useCallback(
    async (wsId: string, label: string) => {
      if (!session?.access_token || !wsId) return;
      try {
        await apiFetch("/api/system/heartbeat", {
          method: "POST",
          workspaceId: wsId,
          json: {
            workspace_id: wsId,
            current_view: label,
            status: label,
          },
        });
      } catch {
        // Best-effort presence update
      }
    },
    [session?.access_token]
  );

  const refreshPresence = useCallback(
    async (wsId: string) => {
      if (!session?.access_token || !wsId) return;
      try {
        const data = await apiFetch<WorkspacePresenceResponse>(
          `/api/workspaces/${wsId}/presence`,
          { workspaceId: wsId }
        );
        setPresenceState({
          workspaceId: wsId,
          members: Array.isArray(data.members) ? data.members : [],
          count: Number(data.online_count || 0),
        });
      } catch {
        // Keep previous presence state on transient failure
      }
    },
    [session?.access_token]
  );

  const refreshJobsSummary = useCallback(
    async (wsIdOverride?: string) => {
      const targetWs = wsIdOverride || activeWorkspaceId;
      if (!session?.access_token || !targetWs) return;
      try {
        const data = await apiFetch<PipelineJobsSummary>("/api/jobs/summary", {
          workspaceId: targetWs,
        });
        setJobsState({ workspaceId: targetWs, summary: data });
      } catch {
        // Keep previous summary on transient failure
      }
    },
    [activeWorkspaceId, session?.access_token]
  );

  useEffect(() => {
    if (!user || !session?.access_token || !activeWorkspaceId) {
      return;
    }

    let cancelled = false;

    const runInitial = async () => {
      if (cancelled || document.visibilityState !== "visible") return;
      await Promise.all([
        sendWorkspaceHeartbeat(activeWorkspaceId, viewLabelRef.current).then(() =>
          cancelled ? undefined : refreshPresence(activeWorkspaceId)
        ),
        refreshJobsSummary(activeWorkspaceId),
      ]);
    };

    void runInitial();

    const hbTimer = setInterval(() => {
      if (document.visibilityState === "visible") {
        void sendWorkspaceHeartbeat(activeWorkspaceId, viewLabelRef.current);
      }
    }, HEARTBEAT_INTERVAL_MS);

    const presenceTimer = setInterval(() => {
      if (document.visibilityState === "visible") {
        void refreshPresence(activeWorkspaceId);
      }
    }, PRESENCE_POLL_MS);

    const jobsTimer = setInterval(() => {
      if (document.visibilityState === "visible") {
        void refreshJobsSummary(activeWorkspaceId);
      }
    }, JOBS_SUMMARY_POLL_MS);

    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void runInitial();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      cancelled = true;
      clearInterval(hbTimer);
      clearInterval(presenceTimer);
      clearInterval(jobsTimer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [
    activeWorkspaceId,
    refreshJobsSummary,
    refreshPresence,
    sendWorkspaceHeartbeat,
    session?.access_token,
    user,
  ]);

  useEffect(() => {
    if (!user || !session?.access_token || !activeWorkspaceId) return;
    const timer = setTimeout(() => {
      if (document.visibilityState === "visible") {
        void sendWorkspaceHeartbeat(activeWorkspaceId, viewLabel).then(() =>
          refreshPresence(activeWorkspaceId)
        );
      }
    }, 800);
    return () => clearTimeout(timer);
  }, [
    activeWorkspaceId,
    refreshPresence,
    sendWorkspaceHeartbeat,
    session?.access_token,
    user,
    viewLabel,
  ]);

  const isCurrentWorkspace = Boolean(activeWorkspaceId && user && session?.access_token);
  const onlineMembers =
    isCurrentWorkspace && presenceState.workspaceId === activeWorkspaceId
      ? presenceState.members
      : [];
  const onlineCount =
    isCurrentWorkspace && presenceState.workspaceId === activeWorkspaceId
      ? presenceState.count
      : 0;
  const jobsSummary =
    isCurrentWorkspace && jobsState.workspaceId === activeWorkspaceId
      ? jobsState.summary
      : null;

  return {
    onlineCount,
    onlineMembers,
    jobsSummary,
    refreshJobsSummary,
    refreshPresence: () => (activeWorkspaceId ? refreshPresence(activeWorkspaceId) : Promise.resolve()),
  };
}
