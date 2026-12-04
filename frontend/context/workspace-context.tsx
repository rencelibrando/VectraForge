"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useAuth } from "@/context/auth-context";
import {
  ApiError,
  apiFetch,
  getActiveWorkspaceId,
  setActiveWorkspaceId,
} from "@/lib/api-client";
import type {
  KnowledgeBase,
  Workspace,
  WorkspaceRole,
  WorkspaceSettings,
} from "@/types/rag-contracts";

export interface CreateWorkspaceInput {
  name: string;
  slug?: string;
  settings?: WorkspaceSettings;
}

export interface UpdateWorkspaceInput {
  name?: string;
  slug?: string;
  settings?: WorkspaceSettings;
}

interface WorkspaceContextValue {
  workspaces: Workspace[];
  activeWorkspace: Workspace | null;
  activeWorkspaceId: string | null;
  activeRole: WorkspaceRole | null;
  canEdit: boolean;
  canAdmin: boolean;
  isOwner: boolean;
  knowledgeBases: KnowledgeBase[];
  isLoading: boolean;
  isLoadingKbs: boolean;
  error: string | null;
  switchWorkspace: (workspaceId: string) => void;
  refreshWorkspaces: (preferredId?: string) => Promise<Workspace[]>;
  refreshKbs: (workspaceIdOverride?: string) => Promise<KnowledgeBase[]>;
  createWorkspace: (input: CreateWorkspaceInput) => Promise<Workspace>;
  updateWorkspace: (workspaceId: string, input: UpdateWorkspaceInput) => Promise<Workspace>;
  deleteWorkspace: (workspaceId: string) => Promise<void>;
}

const WorkspaceContext = createContext<WorkspaceContextValue | undefined>(undefined);

export function WorkspaceProvider({ children }: { children: React.ReactNode }) {
  const { user, session, token } = useAuth();
  const authToken = token || session?.access_token || null;
  const userId = user?.id || null;

  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceIdState] = useState<string | null>(null);
  const [knowledgeBases, setKnowledgeBases] = useState<KnowledgeBase[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isLoadingKbs, setIsLoadingKbs] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const applyActiveWorkspace = useCallback(
    (nextId: string | null) => {
      setActiveWorkspaceIdState(nextId);
      setActiveWorkspaceId(nextId, userId || undefined);
    },
    [userId]
  );

  const refreshKbs = useCallback(
    async (workspaceIdOverride?: string): Promise<KnowledgeBase[]> => {
      const targetWsId = workspaceIdOverride ?? activeWorkspaceId;
      if (!authToken || !targetWsId) {
        if (mountedRef.current) setKnowledgeBases([]);
        return [];
      }

      if (mountedRef.current) setIsLoadingKbs(true);
      try {
        const data = await apiFetch<{ knowledge_bases?: KnowledgeBase[]; kbs?: KnowledgeBase[] }>(
          "/api/kbs",
          {
            token: authToken,
            workspaceId: targetWsId,
          }
        );
        const list = data.knowledge_bases || data.kbs || [];
        if (mountedRef.current) {
          setKnowledgeBases(list);
        }
        return list;
      } catch (err) {
        // /api/kbs is introduced in Phase 2; gracefully tolerate 404 in Phase 1
        if (err instanceof ApiError && err.status === 404) {
          if (mountedRef.current) setKnowledgeBases([]);
          return [];
        }
        if (mountedRef.current) setKnowledgeBases([]);
        return [];
      } finally {
        if (mountedRef.current) setIsLoadingKbs(false);
      }
    },
    [authToken, activeWorkspaceId]
  );

  const refreshWorkspaces = useCallback(
    async (preferredId?: string): Promise<Workspace[]> => {
      if (!authToken || !userId) {
        if (mountedRef.current) {
          setWorkspaces([]);
          setActiveWorkspaceIdState(null);
          setKnowledgeBases([]);
          setIsLoading(false);
        }
        setActiveWorkspaceId(null);
        return [];
      }

      if (mountedRef.current) {
        setIsLoading(true);
        setError(null);
      }

      try {
        const data = await apiFetch<{ workspaces: Workspace[] }>("/api/workspaces", {
          token: authToken,
          skipWorkspace: true,
        });
        const list = Array.isArray(data?.workspaces) ? data.workspaces : [];

        if (!mountedRef.current) return list;

        setWorkspaces(list);

        const storedId = preferredId || activeWorkspaceId || getActiveWorkspaceId(userId);
        const matched = storedId ? list.find((ws) => ws.id === storedId) : null;
        const resolvedId = matched?.id ?? list[0]?.id ?? null;

        applyActiveWorkspace(resolvedId);
        return list;
      } catch (err) {
        const message =
          err instanceof Error ? err.message : "Failed to load workspaces.";
        if (mountedRef.current) {
          setError(message);
        }
        return [];
      } finally {
        if (mountedRef.current) {
          setIsLoading(false);
        }
      }
    },
    [authToken, userId, activeWorkspaceId, applyActiveWorkspace]
  );

  // Initial load on login / user change
  useEffect(() => {
    let cancelled = false;
    if (!authToken || !userId) {
      Promise.resolve().then(() => {
        if (cancelled) return;
        setWorkspaces([]);
        setActiveWorkspaceIdState(null);
        setKnowledgeBases([]);
        setActiveWorkspaceId(null);
        setIsLoading(false);
      });
      return () => {
        cancelled = true;
      };
    }
    Promise.resolve().then(() => {
      if (!cancelled) {
        void refreshWorkspaces();
      }
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authToken, userId]);

  // Refresh KBs whenever active workspace changes
  useEffect(() => {
    let cancelled = false;
    if (!authToken || !activeWorkspaceId) {
      Promise.resolve().then(() => {
        if (!cancelled) {
          setKnowledgeBases([]);
        }
      });
      return () => {
        cancelled = true;
      };
    }
    Promise.resolve().then(() => {
      if (!cancelled) {
        void refreshKbs(activeWorkspaceId);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [authToken, activeWorkspaceId, refreshKbs]);

  const switchWorkspace = useCallback(
    (workspaceId: string) => {
      if (!workspaces.some((w) => w.id === workspaceId)) return;
      applyActiveWorkspace(workspaceId);
    },
    [workspaces, applyActiveWorkspace]
  );

  const createWorkspace = useCallback(
    async (input: CreateWorkspaceInput): Promise<Workspace> => {
      if (!authToken) {
        throw new ApiError("Authentication required.", 401, "UNAUTHORIZED");
      }
      const data = await apiFetch<{ workspace: Workspace }>("/api/workspaces", {
        method: "POST",
        token: authToken,
        skipWorkspace: true,
        json: input,
      });
      const created = data.workspace;
      setWorkspaces((prev) => [...prev, created]);
      applyActiveWorkspace(created.id);
      return created;
    },
    [authToken, applyActiveWorkspace]
  );

  const updateWorkspace = useCallback(
    async (workspaceId: string, input: UpdateWorkspaceInput): Promise<Workspace> => {
      if (!authToken) {
        throw new ApiError("Authentication required.", 401, "UNAUTHORIZED");
      }
      const data = await apiFetch<{ workspace: Workspace }>(
        `/api/workspaces/${workspaceId}`,
        {
          method: "PATCH",
          token: authToken,
          workspaceId,
          json: input,
        }
      );
      const updated = data.workspace;
      setWorkspaces((prev) =>
        prev.map((ws) => (ws.id === updated.id ? { ...ws, ...updated } : ws))
      );
      return updated;
    },
    [authToken]
  );

  const deleteWorkspace = useCallback(
    async (workspaceId: string): Promise<void> => {
      if (!authToken) {
        throw new ApiError("Authentication required.", 401, "UNAUTHORIZED");
      }
      await apiFetch(`/api/workspaces/${workspaceId}`, {
        method: "DELETE",
        token: authToken,
        workspaceId,
      });
      await refreshWorkspaces();
    },
    [authToken, refreshWorkspaces]
  );

  const activeWorkspace = useMemo(
    () => workspaces.find((w) => w.id === activeWorkspaceId) || null,
    [workspaces, activeWorkspaceId]
  );

  const activeRole: WorkspaceRole | null = activeWorkspace?.role || null;
  const isOwner = activeRole === "owner";
  const canAdmin = activeRole === "owner" || activeRole === "admin";
  const canEdit =
    activeRole === "owner" || activeRole === "admin" || activeRole === "editor";

  const value = useMemo<WorkspaceContextValue>(
    () => ({
      workspaces,
      activeWorkspace,
      activeWorkspaceId,
      activeRole,
      canEdit,
      canAdmin,
      isOwner,
      knowledgeBases,
      isLoading,
      isLoadingKbs,
      error,
      switchWorkspace,
      refreshWorkspaces,
      refreshKbs,
      createWorkspace,
      updateWorkspace,
      deleteWorkspace,
    }),
    [
      workspaces,
      activeWorkspace,
      activeWorkspaceId,
      activeRole,
      canEdit,
      canAdmin,
      isOwner,
      knowledgeBases,
      isLoading,
      isLoadingKbs,
      error,
      switchWorkspace,
      refreshWorkspaces,
      refreshKbs,
      createWorkspace,
      updateWorkspace,
      deleteWorkspace,
    ]
  );

  return (
    <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>
  );
}

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) {
    throw new Error("useWorkspace must be used within a WorkspaceProvider");
  }
  return ctx;
}
