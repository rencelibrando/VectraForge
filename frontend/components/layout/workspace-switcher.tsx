"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  Building2,
  Check,
  ChevronsUpDown,
  Loader2,
  Plus,
  Settings2,
} from "lucide-react";
import { useWorkspace } from "@/context/workspace-context";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import type { PlanTier } from "@/types/rag-contracts";

const PLAN_LABELS: Record<PlanTier, string> = {
  starter: "Starter",
  pro: "Pro",
  enterprise: "Enterprise",
};

export function WorkspaceSwitcher({
  compact = false,
  onNavigate,
}: {
  compact?: boolean;
  onNavigate?: () => void;
}) {
  const router = useRouter();
  const {
    workspaces,
    activeWorkspace,
    isLoading,
    error,
    switchWorkspace,
    refreshWorkspaces,
    createWorkspace,
  } = useWorkspace();

  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newCompany, setNewCompany] = useState("");
  const [newSlug, setNewSlug] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newName.trim();
    if (trimmed.length < 2) {
      setCreateError("Workspace name must be at least 2 characters.");
      return;
    }

    setIsSubmitting(true);
    setCreateError(null);
    try {
      await createWorkspace({
        name: trimmed,
        slug: newSlug.trim() || undefined,
        settings: newCompany.trim() ? { company_name: newCompany.trim() } : undefined,
      });
      setNewName("");
      setNewCompany("");
      setNewSlug("");
      setIsCreateOpen(false);
    } catch (err) {
      setCreateError(
        err instanceof Error ? err.message : "Failed to create workspace."
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          className={cn(
            "inline-flex items-center gap-2 rounded-xl border border-border bg-card/70 hover:bg-accent/50 px-2.5 py-1.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer",
            compact ? "w-full justify-between" : "max-w-[220px] sm:max-w-[260px]"
          )}
          aria-label="Switch workspace"
        >
          <div className="flex items-center gap-2 min-w-0">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Building2 className="h-3.5 w-3.5" />
            </span>
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-xs sm:text-sm font-medium text-foreground truncate">
                {isLoading
                  ? "Loading…"
                  : activeWorkspace?.name || "Select Workspace"}
              </span>
              {activeWorkspace && !compact && (
                <Badge
                  variant="secondary"
                  className="hidden md:inline-flex text-[10px] h-4 px-1.5 font-medium capitalize shrink-0"
                >
                  {PLAN_LABELS[activeWorkspace.plan_tier] || activeWorkspace.plan_tier}
                </Badge>
              )}
            </div>
          </div>
          <ChevronsUpDown className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
        </DropdownMenuTrigger>

        <DropdownMenuContent className="w-72 p-1.5" align="start">
          <DropdownMenuGroup>
            <DropdownMenuLabel className="px-2 py-1.5 text-[11px] uppercase tracking-wider text-muted-foreground font-semibold">
              Workspaces ({workspaces.length})
            </DropdownMenuLabel>

            {isLoading && workspaces.length === 0 ? (
              <div className="px-2 py-3 text-xs text-muted-foreground flex items-center gap-2">
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                <span>Loading workspaces…</span>
              </div>
            ) : error && workspaces.length === 0 ? (
              <div className="px-2 py-2 space-y-1.5">
                <p className="text-xs text-destructive">{error}</p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void refreshWorkspaces()}
                  className="h-7 px-2.5 text-xs rounded-lg cursor-pointer"
                >
                  Retry
                </Button>
              </div>
            ) : workspaces.length === 0 ? (
              <p className="px-2 py-2 text-xs text-muted-foreground">
                No workspaces available yet.
              </p>
            ) : (
              <div className="max-h-60 overflow-y-auto space-y-0.5">
                {workspaces.map((ws) => {
                  const isSelected = ws.id === activeWorkspace?.id;
                  return (
                    <DropdownMenuItem
                      key={ws.id}
                      onClick={() => {
                        switchWorkspace(ws.id);
                        onNavigate?.();
                      }}
                      className={cn(
                        "flex items-center justify-between gap-2 px-2 py-2 rounded-lg cursor-pointer",
                        isSelected && "bg-accent/70 font-medium"
                      )}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="text-sm text-foreground truncate">
                            {ws.name}
                          </span>
                          <Badge
                            variant="outline"
                            className="text-[10px] h-4 px-1.5 capitalize shrink-0"
                          >
                            {ws.role || "member"}
                          </Badge>
                        </div>
                        <p className="text-[11px] text-muted-foreground truncate mt-0.5">
                          {ws.slug}
                          {typeof ws.member_count === "number"
                            ? ` · ${ws.member_count} ${ws.member_count === 1 ? "member" : "members"}`
                            : ""}
                        </p>
                      </div>
                      {isSelected && <Check className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />}
                    </DropdownMenuItem>
                  );
                })}
              </div>
            )}
          </DropdownMenuGroup>

          <DropdownMenuSeparator className="my-1.5" />

          <DropdownMenuItem
            onClick={() => {
              setCreateError(null);
              setIsCreateOpen(true);
            }}
            className="cursor-pointer px-2 py-2 rounded-lg text-primary focus:text-primary font-medium"
          >
            <Plus className="h-4 w-4 mr-1.5" aria-hidden="true" />
            Create Workspace
          </DropdownMenuItem>

          <DropdownMenuItem
            onClick={() => {
              router.push("/workspace");
              onNavigate?.();
            }}
            className="cursor-pointer px-2 py-2 rounded-lg"
          >
            <Settings2 className="h-4 w-4 mr-1.5" aria-hidden="true" />
            Workspace &amp; Team Settings
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={isCreateOpen} onOpenChange={setIsCreateOpen}>
        <DialogContent className="sm:max-w-md p-0 flex flex-col overflow-hidden bg-card border-border rounded-2xl">
          <DialogHeader className="p-5 pb-4 border-b border-border/60">
            <div className="flex items-center gap-2.5">
              <div className="h-8 w-8 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
                <Building2 className="h-4 w-4" />
              </div>
              <div>
                <DialogTitle className="text-base font-semibold text-foreground">
                  Create Workspace
                </DialogTitle>
                <DialogDescription className="text-xs text-muted-foreground mt-0.5">
                  Isolate knowledge bases, model credentials, API keys, and team access.
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>

          <form onSubmit={handleCreateSubmit} className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <DialogBody className="p-5 space-y-4">
              <div className="space-y-1.5">
                <Label
                  htmlFor="create-ws-name"
                  className="text-xs font-medium text-foreground"
                >
                  Workspace Name
                </Label>
                <Input
                  id="create-ws-name"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g. Acme Customer Support"
                  required
                  minLength={2}
                  maxLength={80}
                  disabled={isSubmitting}
                  className="rounded-xl h-10"
                />
              </div>

              <div className="space-y-1.5">
                <Label
                  htmlFor="create-ws-company"
                  className="text-xs font-medium text-foreground"
                >
                  Company / Brand Name{" "}
                  <span className="text-muted-foreground font-normal">(optional)</span>
                </Label>
                <Input
                  id="create-ws-company"
                  value={newCompany}
                  onChange={(e) => setNewCompany(e.target.value)}
                  placeholder="Used for {{company_name}} prompt variables"
                  maxLength={120}
                  disabled={isSubmitting}
                  className="rounded-xl h-10"
                />
              </div>

              <div className="space-y-1.5">
                <Label
                  htmlFor="create-ws-slug"
                  className="text-xs font-medium text-foreground"
                >
                  URL Slug{" "}
                  <span className="text-muted-foreground font-normal">(optional)</span>
                </Label>
                <Input
                  id="create-ws-slug"
                  value={newSlug}
                  onChange={(e) => setNewSlug(e.target.value)}
                  placeholder="auto-generated if left blank"
                  maxLength={63}
                  disabled={isSubmitting}
                  className="rounded-xl h-10 font-mono text-xs"
                />
              </div>

              {createError && (
                <p role="alert" className="text-xs font-medium text-destructive">
                  {createError}
                </p>
              )}
            </DialogBody>

            <DialogFooter className="mx-0 mb-0 p-4 bg-muted/30 border-t border-border">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setIsCreateOpen(false)}
                disabled={isSubmitting}
                className="rounded-xl cursor-pointer"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={isSubmitting || newName.trim().length < 2}
                className="rounded-xl cursor-pointer"
              >
                {isSubmitting ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                    Creating…
                  </>
                ) : (
                  <>
                    <Plus className="h-3.5 w-3.5 mr-1.5" />
                    Create Workspace
                  </>
                )}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
