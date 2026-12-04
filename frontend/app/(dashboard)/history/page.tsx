"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  Calendar,
  Cpu,
  Database,
  History as HistoryIcon,
  Loader2,
  MessageSquare,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useWorkspace } from "@/context/workspace-context";
import { apiFetch } from "@/lib/api-client";
import { PageHeader, PageShell } from "@/components/layout/page-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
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
import { SelectField } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import type { ChatSessionRecord, LLMConnection } from "@/types/rag-contracts";

interface EnrichedSession extends ChatSessionRecord {
  kb_name?: string | null;
  kb_embedding_model_id?: string | null;
  llm_connection_name?: string | null;
  llm_provider?: string | null;
  llm_model_id?: string | null;
}

function formatRelativeTime(dateString: string): string {
  const date = new Date(dateString);
  const diffMs = Date.now() - date.getTime();
  const diffMinutes = Math.floor(diffMs / (1000 * 60));
  const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

  if (diffMinutes < 1) return "Just now";
  if (diffMinutes < 60) return `${diffMinutes}m ago`;
  if (diffHours < 24) return `${diffHours}h ago`;
  if (diffDays === 1) return "Yesterday";
  if (diffDays < 7) return `${diffDays}d ago`;

  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function getTimeGroup(dateString: string): string {
  const date = new Date(dateString);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const itemDate = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const diffDays = Math.floor((today.getTime() - itemDate.getTime()) / (1000 * 60 * 60 * 24));

  if (diffDays <= 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  if (diffDays <= 7) return "Past 7 Days";
  if (diffDays <= 30) return "Earlier This Month";
  return "Older Archives";
}

const TIME_GROUP_ORDER = [
  "Today",
  "Yesterday",
  "Past 7 Days",
  "Earlier This Month",
  "Older Archives",
];

export default function HistoryPage() {
  const { activeWorkspaceId, knowledgeBases } = useWorkspace();

  const [sessions, setSessions] = useState<EnrichedSession[]>([]);
  const [llmConnections, setLlmConnections] = useState<LLMConnection[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [kbFilter, setKbFilter] = useState<string>("all");
  const [llmFilter, setLlmFilter] = useState<string>("all");
  const [isLoading, setIsLoading] = useState(true);

  const [renamingSession, setRenamingSession] = useState<EnrichedSession | null>(null);
  const [newTitle, setNewTitle] = useState("");
  const [isSubmittingRename, setIsSubmittingRename] = useState(false);

  const [deletingSession, setDeletingSession] = useState<EnrichedSession | null>(null);
  const [isSubmittingDelete, setIsSubmittingDelete] = useState(false);

  // Load workspace chat LLM connections once per workspace switch (independent of session filters)
  useEffect(() => {
    if (!activeWorkspaceId) {
      return;
    }
    let cancelled = false;
    const loadConnections = async () => {
      try {
        const llmRes = await apiFetch<{ connections: LLMConnection[] }>(
          "/api/llm-connections?purpose=chat",
          { workspaceId: activeWorkspaceId }
        );
        if (!cancelled) {
          setLlmConnections(Array.isArray(llmRes?.connections) ? llmRes.connections : []);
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
    if (!activeWorkspaceId) {
      return;
    }

    let cancelled = false;

    const loadHistory = async () => {
      setIsLoading(true);
      const qs = new URLSearchParams();
      if (kbFilter !== "all") qs.set("kb_id", kbFilter);
      if (llmFilter !== "all") qs.set("llm_connection_id", llmFilter);
      const sessionsPath = qs.toString() ? `/api/sessions?${qs.toString()}` : "/api/sessions";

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
          s.id === renamingSession.id ? { ...s, title: updated.title || newTitle.trim() } : s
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

    setIsSubmittingDelete(true);
    try {
      await apiFetch(`/api/sessions/${encodeURIComponent(deletingSession.id)}`, {
        method: "DELETE",
        workspaceId: activeWorkspaceId,
      });
      setSessions((prev) => prev.filter((s) => s.id !== deletingSession.id));
      setDeletingSession(null);
    } catch (err) {
      console.error("Failed to delete session", err);
    } finally {
      setIsSubmittingDelete(false);
    }
  };

  const processedSessions = useMemo(() => {
    if (!activeWorkspaceId) return [];
    let list = [...sessions];
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      list = list.filter(
        (s) =>
          s.title.toLowerCase().includes(q) ||
          (s.kb_name && s.kb_name.toLowerCase().includes(q)) ||
          (s.llm_connection_name && s.llm_connection_name.toLowerCase().includes(q))
      );
    }
    list.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
    return list;
  }, [activeWorkspaceId, sessions, searchQuery]);

  const groupedSessions = useMemo(() => {
    const groups: Record<string, EnrichedSession[]> = {};
    for (const item of processedSessions) {
      const group = getTimeGroup(item.created_at);
      if (!groups[group]) groups[group] = [];
      groups[group].push(item);
    }
    return groups;
  }, [processedSessions]);

  const hasActiveFilters = Boolean(searchQuery.trim()) || kbFilter !== "all" || llmFilter !== "all";

  return (
    <PageShell width="standard">
      <PageHeader
        title="Query History"
        description="Review, filter, and resume Playground conversations across your workspace Knowledge Bases and connected models."
        actions={
          <Link href="/playground">
            <Button size="sm" className="rounded-xl h-9 px-4 cursor-pointer">
              <Plus className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
              New Playground Chat
            </Button>
          </Link>
        }
      />

        {/* Search & Filter Controls */}
        <div className="flex flex-col md:flex-row items-stretch md:items-center gap-2.5">
          <div className="relative flex-1 min-w-0">
            <Search
              className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none"
              aria-hidden="true"
            />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              aria-label="Filter query history"
              placeholder="Search session title, Knowledge Base, or model…"
              className="pl-10 pr-9 bg-card border-border/80 rounded-xl h-9 text-xs sm:text-sm"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="Clear history search"
                onClick={() => setSearchQuery("")}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer p-0.5 rounded-full hover:bg-muted"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5 w-48">
              <Database className="w-3.5 h-3.5 text-muted-foreground shrink-0" aria-hidden="true" />
              <SelectField
                ariaLabel="Filter by Knowledge Base"
                size="sm"
                value={kbFilter}
                onValueChange={setKbFilter}
                options={[
                  { value: "all", label: "All Knowledge Bases" },
                  ...knowledgeBases.map((kb) => ({ value: kb.id, label: kb.name })),
                ]}
              />
            </div>

            <div className="flex items-center gap-1.5 w-48">
              <Cpu className="w-3.5 h-3.5 text-muted-foreground shrink-0" aria-hidden="true" />
              <SelectField
                ariaLabel="Filter by LLM Connection"
                size="sm"
                value={llmFilter}
                onValueChange={setLlmFilter}
                options={[
                  { value: "all", label: "All LLM Models" },
                  ...llmConnections.map((conn) => ({ value: conn.id, label: conn.name })),
                ]}
              />
            </div>
          </div>
        </div>

        {/* Session List */}
        {isLoading ? (
          <div className="space-y-2.5 pt-1">
            {[1, 2, 3, 4].map((i) => (
              <Card key={i} className="rounded-xl border-border/80 bg-card p-3.5">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 flex-1">
                    <Skeleton className="w-9 h-9 rounded-xl" />
                    <div className="space-y-1.5 flex-1 max-w-md">
                      <Skeleton className="h-4 w-3/4 rounded" />
                      <Skeleton className="h-3 w-1/3 rounded" />
                    </div>
                  </div>
                  <Skeleton className="h-7 w-16 rounded-lg" />
                </div>
              </Card>
            ))}
          </div>
        ) : processedSessions.length === 0 ? (
          <div className="text-center py-12 text-muted-foreground bg-card rounded-2xl border border-dashed border-border/80 p-6 my-3 space-y-2.5">
            <div className="w-10 h-10 rounded-xl bg-muted flex items-center justify-center mx-auto text-muted-foreground">
              <HistoryIcon className="w-5 h-5 opacity-60" />
            </div>
            <div className="space-y-0.5">
              <h3 className="text-xs sm:text-sm font-semibold text-foreground">
                {hasActiveFilters
                  ? "No Playground sessions match your current filters"
                  : "No Playground sessions recorded yet"}
              </h3>
              <p className="text-[11px] sm:text-xs text-muted-foreground max-w-md mx-auto">
                {hasActiveFilters
                  ? "Clear the search term or choose a different Knowledge Base or model filter."
                  : "Start a conversation in RAG Playground to inspect citations, grounding scores, and saved query threads."}
              </p>
            </div>
            {hasActiveFilters ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setSearchQuery("");
                  setKbFilter("all");
                  setLlmFilter("all");
                }}
                className="rounded-xl h-8 px-3 text-xs cursor-pointer"
              >
                Clear Filters
              </Button>
            ) : (
              <Link href="/playground">
                <Button size="sm" className="rounded-xl h-8 px-3.5 text-xs cursor-pointer">
                  Open RAG Playground
                </Button>
              </Link>
            )}
          </div>
        ) : (
          <div className="space-y-5 pt-1">
            {TIME_GROUP_ORDER.map((groupTitle) => {
              const groupItems = groupedSessions[groupTitle];
              if (!groupItems || groupItems.length === 0) return null;

              return (
                <div key={groupTitle} className="space-y-2">
                  <div className="flex items-center justify-between px-1">
                    <div className="flex items-center gap-1.5">
                      <Calendar className="w-3.5 h-3.5 text-muted-foreground" />
                      <h2 className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                        {groupTitle}
                      </h2>
                    </div>
                    <span className="text-[10px] text-muted-foreground font-mono">
                      {groupItems.length} {groupItems.length === 1 ? "session" : "sessions"}
                    </span>
                  </div>

                  <div className="space-y-2">
                    {groupItems.map((item) => {
                      const linkHref = `/playground?session=${encodeURIComponent(item.id)}`;

                      return (
                        <Card
                          key={item.id}
                          className="rounded-xl border-border/80 bg-card hover:border-primary/40 hover:shadow-xs transition-colors group overflow-hidden"
                        >
                          <CardContent className="p-3 flex items-center justify-between gap-3">
                            <Link
                              href={linkHref}
                              className="flex items-center gap-3 min-w-0 flex-1 cursor-pointer"
                            >
                              <div className="w-9 h-9 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
                                <MessageSquare className="w-4 h-4" aria-hidden="true" />
                              </div>

                              <div className="min-w-0 space-y-1">
                                <h3 className="font-semibold text-foreground text-xs sm:text-sm group-hover:text-primary transition-colors line-clamp-1 pr-2">
                                  {item.title}
                                </h3>
                                <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground flex-wrap">
                                  <span>{formatRelativeTime(item.created_at)}</span>
                                  {item.kb_name && (
                                    <Badge
                                      variant="outline"
                                      className="text-[10px] py-0 px-2 rounded-md bg-blue-soft text-blue-text border-blue-text/30"
                                    >
                                      <Database className="w-2.5 h-2.5 mr-1" aria-hidden="true" />
                                      {item.kb_name}
                                    </Badge>
                                  )}
                                  {(item.llm_connection_name || item.llm_model_id) && (
                                    <Badge
                                      variant="outline"
                                      className="text-[10px] py-0 px-2 rounded-md font-mono"
                                    >
                                      <Cpu className="w-2.5 h-2.5 mr-1" aria-hidden="true" />
                                      {item.llm_connection_name || item.llm_model_id}
                                    </Badge>
                                  )}
                                </div>
                              </div>
                            </Link>

                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                aria-label={`Rename session ${item.title}`}
                                onClick={() => {
                                  setRenamingSession(item);
                                  setNewTitle(item.title);
                                }}
                                className="p-1.5 text-muted-foreground hover:text-foreground hover:bg-muted rounded-lg transition-colors cursor-pointer"
                                title="Rename session"
                              >
                                <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>

                              <button
                                type="button"
                                aria-label={`Delete session ${item.title}`}
                                onClick={() => setDeletingSession(item)}
                                className="p-1.5 text-muted-foreground hover:text-destructive hover:bg-destructive/10 rounded-lg transition-colors cursor-pointer"
                                title="Delete session"
                              >
                                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>

                              <Link
                                href={linkHref}
                                className="inline-flex items-center gap-1 text-xs font-semibold transition-colors rounded-lg px-2.5 py-1 ml-0.5 border text-primary bg-primary/5 hover:bg-primary hover:text-primary-foreground border-primary/20"
                                title="Resume in Playground"
                              >
                                <span className="hidden sm:inline">Resume</span>
                                <ArrowRight className="w-3 h-3 group-hover:translate-x-0.5 transition-transform" aria-hidden="true" />
                              </Link>
                            </div>
                          </CardContent>
                        </Card>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Rename Session Dialog */}
        <Dialog
          open={Boolean(renamingSession)}
          onOpenChange={(open) => !open && setRenamingSession(null)}
        >
          <DialogContent className="sm:max-w-md bg-card border-border rounded-2xl p-0 flex flex-col overflow-hidden">
            <DialogHeader className="p-5 pb-4 border-b border-border/60">
              <DialogTitle className="text-base font-semibold flex items-center gap-2">
                <Pencil className="w-4 h-4 text-primary" aria-hidden="true" />
                Rename Playground Session
              </DialogTitle>
              <DialogDescription className="text-xs text-muted-foreground mt-1">
                Give this session a clear label so your team can locate it quickly.
              </DialogDescription>
            </DialogHeader>

            <form onSubmit={handleRenameSubmit} className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <DialogBody className="p-5 space-y-1.5">
                <label htmlFor="history-rename-title" className="text-xs font-medium text-foreground">
                  Session Title
                </label>
                <Input
                  id="history-rename-title"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="e.g., Q4 Onboarding Policy Verification"
                  className="bg-muted/40 border-border/80 rounded-xl text-sm"
                  autoFocus
                  required
                />
              </DialogBody>

              <DialogFooter className="mx-0 mb-0 p-4 bg-muted/30 border-t border-border">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setRenamingSession(null)}
                  className="rounded-xl text-xs cursor-pointer"
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  disabled={isSubmittingRename || !newTitle.trim()}
                  className="rounded-xl text-xs cursor-pointer"
                >
                  {isSubmittingRename ? (
                    <>
                      <Loader2 className="w-3 h-3 mr-1.5 animate-spin" aria-hidden="true" />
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

        {/* Delete Session Dialog */}
        <Dialog
          open={Boolean(deletingSession)}
          onOpenChange={(open) => !open && setDeletingSession(null)}
        >
          <DialogContent className="sm:max-w-md bg-card border-border rounded-2xl p-0 flex flex-col overflow-hidden">
            <DialogHeader className="p-5 pb-4 border-b border-border/60">
              <div className="w-10 h-10 rounded-xl bg-destructive/10 text-destructive flex items-center justify-center mb-2">
                <AlertTriangle className="w-5 h-5" aria-hidden="true" />
              </div>
              <DialogTitle className="text-base font-semibold text-foreground">
                Delete Playground Session?
              </DialogTitle>
              <DialogDescription className="text-xs text-muted-foreground leading-relaxed pt-1">
                Are you sure you want to permanently delete{" "}
                <span className="font-semibold text-foreground">
                  &ldquo;{deletingSession?.title}&rdquo;
                </span>
                ? This removes all saved turns, retrieved citations, and grounding telemetry. This
                action cannot be undone.
              </DialogDescription>
            </DialogHeader>

            <DialogFooter className="mx-0 mb-0 p-4 bg-muted/30 border-t border-border">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setDeletingSession(null)}
                className="rounded-xl text-xs cursor-pointer"
              >
                Keep Session
              </Button>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={handleDeleteConfirm}
                disabled={isSubmittingDelete}
                className="rounded-xl text-xs cursor-pointer"
              >
                {isSubmittingDelete ? (
                  <>
                    <Loader2 className="w-3 h-3 mr-1.5 animate-spin" aria-hidden="true" />
                    Deleting…
                  </>
                ) : (
                  "Delete Permanently"
                )}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
    </PageShell>
  );
}
