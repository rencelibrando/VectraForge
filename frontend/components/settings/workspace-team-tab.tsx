"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Loader2, Trash2 } from "lucide-react";
import { useAuth } from "@/context/auth-context";
import { useWorkspace } from "@/context/workspace-context";
import { apiFetch } from "@/lib/api-client";
import {
  DataTableShell,
  ReadOnlyNotice,
  SectionGroup,
  SectionRow,
  StatusBanner,
} from "@/components/layout/page-shell";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select";
import type { WorkspaceMember, WorkspaceRole } from "@/types/rag-contracts";

const ROLE_OPTIONS: Array<{ value: WorkspaceRole; label: string }> = [
  { value: "viewer", label: "Viewer (Read-only)" },
  { value: "editor", label: "Editor (Manage KBs & chat)" },
  { value: "admin", label: "Admin (Manage workspace & team)" },
  { value: "owner", label: "Owner (Full control)" },
];

export function WorkspaceTeamTab() {
  const { user, session, token } = useAuth();
  const authToken = token || session?.access_token || null;
  const { activeWorkspace, activeRole, canAdmin, isOwner, refreshWorkspaces } = useWorkspace();
  const workspaceId = activeWorkspace?.id ?? null;

  const [members, setMembers] = useState<WorkspaceMember[]>([]);
  const [membersLoading, setMembersLoading] = useState(false);

  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<WorkspaceRole>("editor");
  const [inviting, setInviting] = useState(false);
  const [teamFeedback, setTeamFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  const [updatingRoleUserId, setUpdatingRoleUserId] = useState<string | null>(null);
  const [confirmRemoveTarget, setConfirmRemoveTarget] = useState<WorkspaceMember | null>(null);
  const [removingUserId, setRemovingUserId] = useState<string | null>(null);

  const fetchMembers = useCallback(
    async (targetWorkspaceId: string, tokenValue: string) => {
      const data = await apiFetch<{ members: WorkspaceMember[] }>(
        `/api/workspaces/${targetWorkspaceId}/members`,
        { token: tokenValue, skipWorkspace: true }
      );
      return Array.isArray(data?.members) ? data.members : [];
    },
    []
  );

  useEffect(() => {
    if (!workspaceId || !authToken) return;
    let cancelled = false;

    const load = async () => {
      await Promise.resolve();
      if (cancelled) return;
      setMembersLoading(true);
      try {
        const list = await fetchMembers(workspaceId, authToken);
        if (!cancelled) setMembers(list);
      } catch (err) {
        if (!cancelled) {
          setTeamFeedback({
            type: "error",
            message: err instanceof Error ? err.message : "Failed to load workspace members.",
          });
        }
      } finally {
        if (!cancelled) setMembersLoading(false);
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [authToken, fetchMembers, workspaceId]);

  const handleInviteMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!workspaceId || !authToken || !canAdmin) return;
    const email = inviteEmail.trim().toLowerCase();
    if (!email || !email.includes("@")) {
      setTeamFeedback({ type: "error", message: "Enter a valid member email address." });
      return;
    }

    setInviting(true);
    setTeamFeedback(null);
    try {
      await apiFetch(`/api/workspaces/${workspaceId}/members`, {
        method: "POST",
        token: authToken,
        skipWorkspace: true,
        json: { email, role: inviteRole },
      });
      setInviteEmail("");
      setTeamFeedback({ type: "success", message: `Added ${email} as ${inviteRole}.` });
      const updated = await fetchMembers(workspaceId, authToken);
      setMembers(updated);
      await refreshWorkspaces();
    } catch (err) {
      setTeamFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to add workspace member.",
      });
    } finally {
      setInviting(false);
    }
  };

  const handleRoleChange = async (member: WorkspaceMember, nextRole: WorkspaceRole) => {
    if (!workspaceId || !authToken || !canAdmin || nextRole === member.role) return;
    setUpdatingRoleUserId(member.user_id);
    setTeamFeedback(null);
    try {
      await apiFetch(`/api/workspaces/${workspaceId}/members/${member.user_id}`, {
        method: "PATCH",
        token: authToken,
        skipWorkspace: true,
        json: { role: nextRole },
      });
      setTeamFeedback({ type: "success", message: "Member role updated." });
      const updated = await fetchMembers(workspaceId, authToken);
      setMembers(updated);
    } catch (err) {
      setTeamFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to update member role.",
      });
    } finally {
      setUpdatingRoleUserId(null);
    }
  };

  const handleConfirmRemove = async () => {
    if (!workspaceId || !authToken || !confirmRemoveTarget) return;
    setRemovingUserId(confirmRemoveTarget.user_id);
    setTeamFeedback(null);
    try {
      await apiFetch(`/api/workspaces/${workspaceId}/members/${confirmRemoveTarget.user_id}`, {
        method: "DELETE",
        token: authToken,
        skipWorkspace: true,
      });
      const isSelf = confirmRemoveTarget.user_id === user?.id;
      setConfirmRemoveTarget(null);
      setTeamFeedback({
        type: "success",
        message: isSelf ? "You left the workspace." : "Member removed from workspace.",
      });
      const updated = await fetchMembers(workspaceId, authToken);
      setMembers(updated);
      await refreshWorkspaces();
    } catch (err) {
      setTeamFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to remove member.",
      });
    } finally {
      setRemovingUserId(null);
    }
  };

  if (!activeWorkspace) {
    return (
      <div className="rounded-lg border border-border bg-card px-6 py-10 text-center text-sm text-muted-foreground">
        Select or create a workspace to manage team members.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {!canAdmin && (
        <ReadOnlyNotice roleLabel={activeRole} scope="workspace team memberships" />
      )}

      {teamFeedback && (
        <StatusBanner
          variant={teamFeedback.type}
          onDismiss={() => setTeamFeedback(null)}
        >
          {teamFeedback.message}
        </StatusBanner>
      )}

      <SectionGroup>
        {canAdmin && (
          <SectionRow
            title="Add Team Member"
            description="Grant access by registered account email and assign a workspace RBAC role."
          >
            <form
              onSubmit={handleInviteMember}
              className="grid grid-cols-1 items-end gap-3 sm:grid-cols-12"
            >
              <div className="space-y-1.5 sm:col-span-6">
                <Label htmlFor="team-invite-email" className="text-xs font-medium">
                  Member Email
                </Label>
                <Input
                  id="team-invite-email"
                  type="email"
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  placeholder="teammate@company.com"
                  spellCheck={false}
                  disabled={inviting}
                />
              </div>
              <div className="space-y-1.5 sm:col-span-4">
                <Label htmlFor="team-invite-role" className="text-xs font-medium">
                  Role
                </Label>
                <SelectField
                  id="team-invite-role"
                  value={inviteRole}
                  onValueChange={(v) => setInviteRole(v as WorkspaceRole)}
                  disabled={inviting}
                  options={ROLE_OPTIONS.filter((opt) => isOwner || opt.value !== "owner")}
                />
              </div>
              <div className="sm:col-span-2">
                <Button
                  type="submit"
                  disabled={inviting || !inviteEmail.trim()}
                  className="h-9 w-full"
                >
                  {inviting ? (
                    <>
                      <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                      Adding…
                    </>
                  ) : (
                    "Add"
                  )}
                </Button>
              </div>
            </form>
          </SectionRow>
        )}

        <SectionRow
          title="Workspace Members"
          description={`Collaborators with access to ${activeWorkspace.name}.`}
          badge={
            <Badge variant="secondary" className="tabular-nums">
              {members.length}
            </Badge>
          }
        >
          <DataTableShell
            header={
              <>
                <span className="text-xs font-medium text-foreground">Members</span>
                {membersLoading ? (
                  <Loader2
                    className="size-3.5 animate-spin text-muted-foreground"
                    aria-hidden="true"
                  />
                ) : (
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {members.length} {members.length === 1 ? "member" : "members"}
                  </span>
                )}
              </>
            }
            empty={!membersLoading && members.length === 0}
            emptyState={
              <p className="text-xs text-muted-foreground">No workspace members found.</p>
            }
          >
            <div className="divide-y divide-border">
              {members.map((member) => {
                const displayName = member.full_name || member.email || member.user_id;
                const isSelf = member.user_id === user?.id;
                const isMemberOwner = member.role === "owner";
                const canEditRole = canAdmin && (!isMemberOwner || isOwner);
                const canRemove = (canAdmin && !isMemberOwner) || (isSelf && !isMemberOwner);
                const initials = displayName
                  .split(/[\s@]+/)
                  .filter(Boolean)
                  .map((p) => p[0])
                  .slice(0, 2)
                  .join("")
                  .toUpperCase();

                return (
                  <div
                    key={member.user_id}
                    className="flex flex-col justify-between gap-3 px-4 py-3 transition-colors hover:bg-muted/25 sm:flex-row sm:items-center"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <Avatar className="size-8 shrink-0 border border-border">
                        <AvatarImage src={member.avatar_url || undefined} alt={displayName} />
                        <AvatarFallback className="bg-muted text-xs font-semibold text-foreground">
                          {initials}
                        </AvatarFallback>
                      </Avatar>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-[13px] font-medium text-foreground">
                            {displayName}
                          </span>
                          {isSelf && (
                            <Badge variant="secondary" className="text-[10px]">
                              You
                            </Badge>
                          )}
                        </div>
                        {member.email && member.full_name && (
                          <p className="truncate text-xs text-muted-foreground">{member.email}</p>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      {canEditRole ? (
                        <div className="w-48">
                          <SelectField
                            ariaLabel={`Role for ${displayName}`}
                            value={member.role}
                            onValueChange={(v) =>
                              void handleRoleChange(member, v as WorkspaceRole)
                            }
                            disabled={updatingRoleUserId === member.user_id}
                            size="sm"
                            options={ROLE_OPTIONS.filter(
                              (opt) => isOwner || opt.value !== "owner"
                            )}
                          />
                        </div>
                      ) : (
                        <Badge variant="outline" className="text-xs capitalize">
                          {member.role}
                        </Badge>
                      )}

                      {canRemove && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          disabled={removingUserId === member.user_id}
                          onClick={() => setConfirmRemoveTarget(member)}
                          aria-label={
                            isSelf
                              ? "Leave workspace"
                              : `Remove ${displayName} from workspace`
                          }
                          className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                        >
                          <Trash2 className="size-3.5" aria-hidden="true" />
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </DataTableShell>
        </SectionRow>
      </SectionGroup>

      <AlertDialog
        open={Boolean(confirmRemoveTarget)}
        onOpenChange={(open) => {
          if (!open && !removingUserId) setConfirmRemoveTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirmRemoveTarget?.user_id === user?.id
                ? "Leave Workspace"
                : "Remove Team Member"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirmRemoveTarget?.user_id === user?.id
                ? `You will lose access to ${activeWorkspace.name} unless re-invited by an admin. Existing documents and conversations remain preserved.`
                : `${
                    confirmRemoveTarget?.full_name ||
                    confirmRemoveTarget?.email ||
                    "This member"
                  } will immediately lose access to ${activeWorkspace.name}. Existing documents and conversations remain preserved.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={Boolean(removingUserId)}>Cancel</AlertDialogCancel>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={Boolean(removingUserId)}
              onClick={() => void handleConfirmRemove()}
            >
              {removingUserId ? (
                <>
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                  Removing…
                </>
              ) : confirmRemoveTarget?.user_id === user?.id ? (
                "Leave Workspace"
              ) : (
                "Remove Member"
              )}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
