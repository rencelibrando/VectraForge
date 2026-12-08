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

interface WorkspaceSwitcherBaseProps {
  triggerClassName?: string;
  showPlanBadge?: boolean;
  onNavigate?: () => void;
}

function WorkspaceSwitcherBase({
  triggerClassName,
  showPlanBadge = true,
  onNavigate,
}: WorkspaceSwitcherBaseProps) {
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
        settings: newCompany.trim()
          ? { company_name: newCompany.trim() }
          : undefined,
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
            "inline-flex h-8 cursor-pointer items-center gap-2 rounded-md border border-border bg-card px-2 text-left text-xs font-medium text-foreground transition-colors outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring/40",
            triggerClassName
          )}
          aria-label="Switch workspace"
        >
          <span className="flex size-5 shrink-0 items-center justify-center rounded bg-muted text-foreground">
            <Building2 className="size-3" aria-hidden="true" />
          </span>
          <span className="min-w-0 flex-1 truncate">
            {isLoading
              ? "Loading…"
              : activeWorkspace?.name || "Select Workspace"}
          </span>
          {activeWorkspace && showPlanBadge ? (
            <Badge
              variant="secondary"
              className="hidden h-4 shrink-0 px-1.5 text-[10px] font-medium capitalize md:inline-flex"
            >
              {PLAN_LABELS[activeWorkspace.plan_tier] ||
                activeWorkspace.plan_tier}
            </Badge>
          ) : null}
          <ChevronsUpDown
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
        </DropdownMenuTrigger>

        <DropdownMenuContent className="w-72" align="start">
          <DropdownMenuGroup>
            <DropdownMenuLabel className="text-[11px] font-medium tracking-wide uppercase">
              Workspaces ({workspaces.length})
            </DropdownMenuLabel>

            {isLoading && workspaces.length === 0 ? (
              <div className="flex items-center gap-2 px-2 py-2.5 text-xs text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                <span>Loading workspaces…</span>
              </div>
            ) : error && workspaces.length === 0 ? (
              <div className="space-y-1.5 px-2 py-2">
                <p className="text-xs text-destructive">{error}</p>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => void refreshWorkspaces()}
                >
                  Retry
                </Button>
              </div>
            ) : workspaces.length === 0 ? (
              <p className="px-2 py-2 text-xs text-muted-foreground">
                No workspaces available yet.
              </p>
            ) : (
              <div className="max-h-60 overflow-y-auto">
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
                        "flex items-center justify-between gap-2 py-1.5",
                        isSelected && "bg-muted font-medium"
                      )}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-[13px] text-foreground">
                            {ws.name}
                          </span>
                          <Badge
                            variant="outline"
                            className="h-4 shrink-0 px-1.5 text-[10px] capitalize"
                          >
                            {ws.role || "member"}
                          </Badge>
                        </div>
                        <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                          {ws.slug}
                          {typeof ws.member_count === "number"
                            ? ` · ${ws.member_count} ${ws.member_count === 1 ? "member" : "members"}`
                            : ""}
                        </p>
                      </div>
                      {isSelected ? (
                        <Check
                          className="size-3.5 shrink-0 text-primary"
                          aria-hidden="true"
                        />
                      ) : null}
                    </DropdownMenuItem>
                  );
                })}
              </div>
            )}
          </DropdownMenuGroup>

          <DropdownMenuSeparator />

          <DropdownMenuItem
            onClick={() => {
              setCreateError(null);
              setIsCreateOpen(true);
            }}
            className="font-medium text-primary"
          >
            <Plus className="size-3.5" aria-hidden="true" />
            Create Workspace
          </DropdownMenuItem>

          <DropdownMenuItem
            onClick={() => {
              router.push("/workspace");
              onNavigate?.();
            }}
          >
            <Settings2 className="size-3.5" aria-hidden="true" />
            Workspace &amp; Team Settings
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={isCreateOpen} onOpenChange={setIsCreateOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Create Workspace</DialogTitle>
            <DialogDescription>
              Isolate knowledge bases, model credentials, API keys, and team
              access.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreateSubmit} className="space-y-4">
            <DialogBody className="space-y-3.5">
              <div className="space-y-1.5">
                <Label htmlFor="create-ws-name">Workspace Name</Label>
                <Input
                  id="create-ws-name"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g. Acme Customer Support"
                  required
                  minLength={2}
                  maxLength={80}
                  disabled={isSubmitting}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="create-ws-company">
                  Company / Brand Name{" "}
                  <span className="font-normal text-muted-foreground">
                    (optional)
                  </span>
                </Label>
                <Input
                  id="create-ws-company"
                  value={newCompany}
                  onChange={(e) => setNewCompany(e.target.value)}
                  placeholder="Used for {{company_name}} prompt variables"
                  maxLength={120}
                  disabled={isSubmitting}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="create-ws-slug">
                  URL Slug{" "}
                  <span className="font-normal text-muted-foreground">
                    (optional)
                  </span>
                </Label>
                <Input
                  id="create-ws-slug"
                  value={newSlug}
                  onChange={(e) => setNewSlug(e.target.value)}
                  placeholder="auto-generated if left blank"
                  maxLength={63}
                  disabled={isSubmitting}
                  className="font-mono text-xs"
                />
              </div>

              {createError ? (
                <p
                  role="alert"
                  className="text-xs font-medium text-destructive"
                >
                  {createError}
                </p>
              ) : null}
            </DialogBody>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setIsCreateOpen(false)}
                disabled={isSubmitting}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={isSubmitting || newName.trim().length < 2}
              >
                {isSubmitting ? (
                  <>
                    <Loader2 className="animate-spin" aria-hidden="true" />
                    Creating…
                  </>
                ) : (
                  <>
                    <Plus aria-hidden="true" />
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

export function HeaderWorkspaceSwitcher({
  onNavigate,
}: {
  onNavigate?: () => void;
}) {
  return (
    <WorkspaceSwitcherBase
      triggerClassName="max-w-[240px]"
      showPlanBadge
      onNavigate={onNavigate}
    />
  );
}

export function MobileWorkspaceSwitcher({
  onNavigate,
}: {
  onNavigate?: () => void;
}) {
  return (
    <WorkspaceSwitcherBase
      triggerClassName="w-full justify-between"
      showPlanBadge={false}
      onNavigate={onNavigate}
    />
  );
}

export function WorkspaceSwitcher({
  compact = false,
  onNavigate,
}: {
  compact?: boolean;
  onNavigate?: () => void;
}) {
  return compact ? (
    <MobileWorkspaceSwitcher onNavigate={onNavigate} />
  ) : (
    <HeaderWorkspaceSwitcher onNavigate={onNavigate} />
  );
}
