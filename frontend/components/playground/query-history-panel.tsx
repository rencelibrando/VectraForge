"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  Calendar,
  Cpu,
  Database,
  History as HistoryIcon,
  Loader2,
  MessageSquare,
  Pencil,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useWorkspace } from "@/context/workspace-context";
import { apiFetch } from "@/lib/api-client";
import {
  TIME_GROUP_ORDER,
  filterAndSortSessions,
  formatRelativeTime,
  groupSessionsByTime,
} from "@/lib/history-utils";
import {
  DataTableShell,
  FilterToolbar,
} from "@/components/layout/structural-primitives";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import type { ChatSessionRecord, LLMConnection } from "@/types/rag-contracts";

export interface EnrichedSession extends ChatSessionRecord {
  kb_name?: string | null;
  kb_embedding_model_id?: string | null;
  llm_connection_name?: string | null;
  llm_provider?: string | null;
  llm_model_id?: string | null;
}

interface QueryHistoryPanelProps {
  activeSessionId?: string | null;
  onSelectSession: (sessionId: string) => void | Promise<void>;
  onNewChat: () => void;
  onSessionDeleted?: (sessionId: string) => void;
}

export function QueryHistoryPanel({
  activeSessionId,
  onSelectSession,
  onNewChat,
  onSessionDeleted,
}: QueryHistoryPanelProps) {
  const { activeWorkspaceId, knowledgeBases } = useWorkspace();

  const [sessions, setSessions] = useState<EnrichedSession[]>([]);
  const [llmConnections, setLlmConnections] = useState<LLMConnection[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [kbFilter, setKbFilter] = useState<string>("all");
  const [llmFilter, setLlmFilter] = useState<string>("all");
  const [isLoading, setIsLoading] = useState(true);

  const [renamingSession, setRenamingSession] =
    useState<EnrichedSession | null>(null);
  const [newTitle, setNewTitle] = useState("");
  const [isSubmittingRename, setIsSubmittingRename] = useState(false);

  const [deletingSession, setDeletingSession] =
    useState<EnrichedSession | null>(null);
  const [isSubmittingDelete, setIsSubmittingDelete] = useState(false);

  const prevWorkspaceRef = useRef<string | null>(activeWorkspaceId);

  useEffect(() => {
    if (
      prevWorkspaceRef.current &&
      prevWorkspaceRef.current !== activeWorkspaceId
    ) {
      setSearchQuery("");
      setKbFilter("all");
      setLlmFilter("all");
    }
    prevWorkspaceRef.current = activeWorkspaceId;
  }, [activeWorkspaceId]);

  useEffect(() => {
    if (!activeWorkspaceId) return;
    let cancelled = false;
    const loadConnections = async () => {
      try {
        const llmRes = await apiFetch<{ connections: LLMConnection[] }>(
          "/api/llm-connections?purpose=chat",
          { workspaceId: activeWorkspaceId }
        );
        if (!cancelled) {
          setLlmConnections(
            Array.isArray(llmRes?.connections) ? llmRes.connections : []
          );
        }
      } catch {
        if (!cancelled) setLlmConnections([]);
      }
    };
    void loadConnections();
    return () => {
      cancelled = true;
    };
  }, [activeWorkspaceId]);

  useEffect(() => {
    if (!activeWorkspaceId) return;
    let cancelled = false;

    const loadHistory = async () => {
      setIsLoading(true);
      const qs = new URLSearchParams();
      if (kbFilter !== "all") qs.set("kb_id", kbFilter);
      if (llmFilter !== "all") qs.set("llm_connection_id", llmFilter);
      const sessionsPath = qs.toString()
        ? `/api/sessions?${qs.toString()}`
        : "/api/sessions";

      try {
        const sessionData = await apiFetch<EnrichedSession[]>(sessionsPath, {
          workspaceId: activeWorkspaceId,
        }).catch(() => []);
        if (cancelled) return;
        setSessions(Array.isArray(sessionData) ? sessionData : []);
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };

    void loadHistory();
    return () => {
      cancelled = true;
    };
  }, [activeWorkspaceId, kbFilter, llmFilter]);

  const handleRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renamingSession || !newTitle.trim() || !activeWorkspaceId) return;

    setIsSubmittingRename(true);
    try {
      const updated = await apiFetch<EnrichedSession>(
        `/api/sessions/${encodeURIComponent(renamingSession.id)}`,
        {
          method: "PATCH",
          workspaceId: activeWorkspaceId,
          json: { title: newTitle.trim() },
        }
      );
      setSessions((prev) =>
        prev.map((s) =>
          s.id === renamingSession.id
            ? { ...s, title: updated.title || newTitle.trim() }
            : s
        )
      );
      setRenamingSession(null);
    } catch (err) {
      console.error("Failed to rename session", err);
    } finally {
      setIsSubmittingRename(false);
    }
  };

  const handleDeleteConfirm = async () => {
    if (!deletingSession || !activeWorkspaceId) return;

    const deletedId = deletingSession.id;
    setIsSubmittingDelete(true);
    try {
      await apiFetch(`/api/sessions/${encodeURIComponent(deletedId)}`, {
        method: "DELETE",
        workspaceId: activeWorkspaceId,
      });
      setSessions((prev) => prev.filter((s) => s.id !== deletedId));
      setDeletingSession(null);
      onSessionDeleted?.(deletedId);
    } catch (err) {
      console.error("Failed to delete session", err);
    } finally {
      setIsSubmittingDelete(false);
    }
  };

  const processedSessions = useMemo(() => {
    if (!activeWorkspaceId) return [];
    return filterAndSortSessions(sessions, searchQuery);
  }, [activeWorkspaceId, sessions, searchQuery]);

  const groupedSessions = useMemo(
    () => groupSessionsByTime(processedSessions),
    [processedSessions]
  );

  const hasActiveFilters =
    Boolean(searchQuery.trim()) || kbFilter !== "all" || llmFilter !== "all";

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="shrink-0 border-b border-border bg-muted/20 px-4 py-2.5 sm:px-6">
        <FilterToolbar>
          <div className="relative min-w-0 flex-1 sm:max-w-md">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              aria-label="Filter query history"
              placeholder="Search session title, Knowledge Base, or model…"
              className="h-8 bg-card pr-8 pl-8 text-xs"
            />
            {searchQuery ? (
              <button
                type="button"
                aria-label="Clear history search"
                onClick={() => setSearchQuery("")}
                className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer rounded p-0.5 text-muted-foreground hover:text-foreground"
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex w-44 items-center gap-1.5 sm:w-48">
              <Database
                className="size-3.5 shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
              <SelectField
                ariaLabel="Filter by Knowledge Base"
                size="sm"
                value={kbFilter}
                onValueChange={setKbFilter}
                options={[
                  { value: "all", label: "All Knowledge Bases" },
                  ...knowledgeBases.map((kb) => ({
                    value: kb.id,
                    label: kb.name,
                  })),
                ]}
              />
            </div>

            <div className="flex w-44 items-center gap-1.5 sm:w-48">
              <Cpu
                className="size-3.5 shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
              <SelectField
                ariaLabel="Filter by LLM Connection"
                size="sm"
                value={llmFilter}
                onValueChange={setLlmFilter}
                options={[
                  { value: "all", label: "All LLM Models" },
                  ...llmConnections.map((conn) => ({
                    value: conn.id,
                    label: conn.name,
                  })),
                ]}
              />
            </div>
          </div>
        </FilterToolbar>
      </div>

      <div className="custom-scrollbar min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-5 sm:px-6">
        {isLoading ? (
          <DataTableShell>
            <div className="divide-y divide-border">
              {[1, 2, 3, 4].map((i) => (
                <div
                  key={i}
                  className="flex items-center justify-between gap-3 px-4 py-3"
                >
                  <div className="flex flex-1 items-center gap-3">
                    <Skeleton className="size-8 rounded-md" />
                    <div className="max-w-md flex-1 space-y-1.5">
                      <Skeleton className="h-3.5 w-3/4" />
                      <Skeleton className="h-3 w-1/3" />
                    </div>
                  </div>
                  <Skeleton className="h-7 w-16" />
                </div>
              ))}
            </div>
          </DataTableShell>
        ) : processedSessions.length === 0 ? (
          <div className="space-y-2.5 rounded-lg border border-border bg-card px-6 py-12 text-center">
            <div className="mx-auto flex size-9 items-center justify-center rounded-md border border-border bg-muted text-muted-foreground">
              <HistoryIcon className="size-4" aria-hidden="true" />
            </div>
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-foreground">
                {hasActiveFilters
                  ? "No Playground sessions match your filters"
                  : "No Playground sessions recorded yet"}
              </h3>
              <p className="mx-auto max-w-md text-xs leading-relaxed text-muted-foreground">
                {hasActiveFilters
                  ? "Clear the search term or choose a different Knowledge Base or model filter."
                  : "Start a conversation in RAG Playground to inspect citations, grounding scores, and saved query threads."}
              </p>
            </div>
            {hasActiveFilters ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setSearchQuery("");
                  setKbFilter("all");
                  setLlmFilter("all");
                }}
              >
                Clear Filters
              </Button>
            ) : (
              <Button type="button" size="sm" onClick={onNewChat}>
                Start Playground Chat
              </Button>
            )}
          </div>
        ) : (
          TIME_GROUP_ORDER.map((groupTitle) => {
            const groupItems = groupedSessions[groupTitle];
            if (!groupItems || groupItems.length === 0) return null;

            return (
              <DataTableShell
                key={groupTitle}
                header={
                  <>
                    <div className="flex items-center gap-1.5">
                      <Calendar
                        className="size-3.5 text-muted-foreground"
                        aria-hidden="true"
                      />
                      <h2 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                        {groupTitle}
                      </h2>
                    </div>
                    <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                      {groupItems.length}{" "}
                      {groupItems.length === 1 ? "session" : "sessions"}
                    </span>
                  </>
                }
              >
                <div className="divide-y divide-border">
                  {groupItems.map((item) => {
                    const isCurrent = activeSessionId === item.id;

                    return (
                      <div
                        key={item.id}
                        className={`group flex items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-muted/30 ${
                          isCurrent ? "bg-muted/40" : ""
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => void onSelectSession(item.id)}
                          className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-md text-left focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
                        >
                          <div className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-muted/50 text-muted-foreground">
                            <MessageSquare
                              className="size-3.5"
                              aria-hidden="true"
                            />
                          </div>

                          <div className="min-w-0 space-y-1">
                            <div className="flex min-w-0 items-center gap-2">
                              <h3 className="line-clamp-1 text-[13px] font-medium text-foreground transition-colors group-hover:text-primary">
                                {item.title}
                              </h3>
                              {isCurrent ? (
                                <Badge
                                  variant="secondary"
                                  className="h-4 shrink-0 px-1.5 text-[10px]"
                                >
                                  Active
                                </Badge>
                              ) : null}
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                              <span className="tabular-nums">
                                {formatRelativeTime(item.created_at)}
                              </span>
                              {item.kb_name ? (
                                <Badge variant="info" className="text-[10px]">
                                  <Database
                                    className="size-2.5"
                                    aria-hidden="true"
                                  />
                                  {item.kb_name}
                                </Badge>
                              ) : null}
                              {item.llm_connection_name ||
                              item.llm_model_id ? (
                                <Badge
                                  variant="outline"
                                  className="font-mono text-[10px]"
                                >
                                  <Cpu
                                    className="size-2.5"
                                    aria-hidden="true"
                                  />
                                  {item.llm_connection_name ||
                                    item.llm_model_id}
                                </Badge>
                              ) : null}
                            </div>
                          </div>
                        </button>

                        <div className="flex shrink-0 items-center gap-1">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            aria-label={`Rename session ${item.title}`}
                            onClick={() => {
                              setRenamingSession(item);
                              setNewTitle(item.title);
                            }}
                            title="Rename session"
                          >
                            <Pencil className="size-3.5" aria-hidden="true" />
                          </Button>

                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            aria-label={`Delete session ${item.title}`}
                            onClick={() => setDeletingSession(item)}
                            className="text-muted-foreground hover:bg-destructive-soft hover:text-destructive"
                            title="Delete session"
                          >
                            <Trash2 className="size-3.5" aria-hidden="true" />
                          </Button>

                          <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            onClick={() => void onSelectSession(item.id)}
                            title="Resume in Playground"
                          >
                            <span className="hidden sm:inline">Resume</span>
                            <ArrowRight
                              className="size-3"
                              aria-hidden="true"
                            />
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </DataTableShell>
            );
          })
        )}
      </div>

      <Dialog
        open={Boolean(renamingSession)}
        onOpenChange={(open) => !open && setRenamingSession(null)}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Rename Playground Session</DialogTitle>
            <DialogDescription>
              Give this session a clear label so your team can locate it
              quickly.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleRenameSubmit} className="space-y-4">
            <DialogBody className="space-y-1.5">
              <Label htmlFor="history-rename-title">Session Title</Label>
              <Input
                id="history-rename-title"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="e.g., Q4 Onboarding Policy Verification"
                autoFocus
                required
              />
            </DialogBody>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setRenamingSession(null)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={isSubmittingRename || !newTitle.trim()}
              >
                {isSubmittingRename ? (
                  <>
                    <Loader2 className="animate-spin" aria-hidden="true" />
                    Saving…
                  </>
                ) : (
                  "Save Changes"
                )}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={Boolean(deletingSession)}
        onOpenChange={(open) => !open && setDeletingSession(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Playground Session?</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to permanently delete{" "}
              <span className="font-semibold text-foreground">
                &ldquo;{deletingSession?.title}&rdquo;
              </span>
              ? This removes all saved turns, retrieved citations, and grounding
              telemetry. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>

          <AlertDialogFooter>
            <AlertDialogCancel>Keep Session</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => void handleDeleteConfirm()}
              disabled={isSubmittingDelete}
            >
              {isSubmittingDelete ? (
                <>
                  <Loader2 className="animate-spin" aria-hidden="true" />
                  Deleting…
                </>
              ) : (
                "Delete Permanently"
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
