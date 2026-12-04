"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Loader2, Trash2, UserPlus, Users } from "lucide-react";
import { useAuth } from "@/context/auth-context";
import { useWorkspace } from "@/context/workspace-context";
import { apiFetch } from "@/lib/api-client";
import { ReadOnlyNotice, StatusBanner } from "@/components/layout/page-shell";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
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
import type { WorkspaceMember, WorkspaceRole } from "@/types/rag-contracts";

const ROLE_OPTIONS: Array<{ value: WorkspaceRole; label: string }> = [
  { value: "viewer", label: "Viewer (Read-only)" },
  { value: "editor", label: "Editor (Manage KBs & chat)" },
  { value: "admin", label: "Admin (Manage workspace & team)" },
  { value: "owner", label: "Owner (Full control)" },
];

/**
 * Team & Access Management tab for inviting members, updating RBAC roles,
 * and safely removing collaborators via explicit confirmation.
 */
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
      <Card className="bg-card border border-border rounded-2xl p-6 text-sm text-muted-foreground">
        Select or create a workspace to manage team members.
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      {!canAdmin && (
        <ReadOnlyNotice roleLabel={activeRole} scope="workspace team memberships" />
      )}

      {canAdmin && (
        <Card className="bg-card border border-border rounded-2xl shadow-sm">
          <CardHeader className="pb-4 border-b border-border/60">
            <div className="flex items-center gap-2.5">
              <UserPlus className="w-5 h-5 text-primary" aria-hidden="true" />
              <CardTitle className="text-base font-semibold">Add Team Member</CardTitle>
            </div>
            <CardDescription className="text-xs">
              Grant access by registered account email and assign a workspace RBAC role.
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-5">
            <form onSubmit={handleInviteMember} className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
              <div className="md:col-span-6 space-y-1.5">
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
                  className="rounded-xl h-10"
                />
              </div>
              <div className="md:col-span-4 space-y-1.5">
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
              <div className="md:col-span-2">
                <Button
                  type="submit"
                  disabled={inviting || !inviteEmail.trim()}
                  className="w-full rounded-xl h-10 cursor-pointer"
                >
                  {inviting ? (
                    <>
                      <Loader2 className="h-4 w-4 mr-1.5 animate-spin" aria-hidden="true" />
                      Adding…
                    </>
                  ) : (
                    "Add Member"
                  )}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      {teamFeedback && <StatusBanner variant={teamFeedback.type}>{teamFeedback.message}</StatusBanner>}

      <Card className="bg-card border border-border rounded-2xl shadow-sm">
        <CardHeader className="pb-4 border-b border-border/60 flex flex-row items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-2.5">
              <Users className="w-5 h-5 text-primary" aria-hidden="true" />
              <CardTitle className="text-base font-semibold">Workspace Members</CardTitle>
            </div>
            <CardDescription className="text-xs mt-1">
              {members.length} {members.length === 1 ? "member" : "members"} in{" "}
              {activeWorkspace.name}
            </CardDescription>
          </div>
          {membersLoading && (
            <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-hidden="true" />
          )}
        </CardHeader>
        <CardContent className="pt-4 divide-y divide-border/60">
          {members.length === 0 && !membersLoading ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              No workspace members found.
            </p>
          ) : (
            members.map((member) => {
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
                  className="py-3.5 first:pt-1 last:pb-1 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <Avatar className="h-9 w-9 border border-border shrink-0">
                      <AvatarImage src={member.avatar_url || undefined} alt={displayName} />
                      <AvatarFallback className="text-xs font-semibold bg-primary/10 text-primary">
                        {initials}
                      </AvatarFallback>
                    </Avatar>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-medium text-foreground truncate">
                          {displayName}
                        </span>
                        {isSelf && (
                          <Badge variant="secondary" className="text-[10px]">
                            You
                          </Badge>
                        )}
                      </div>
                      {member.email && member.full_name && (
                        <p className="text-xs text-muted-foreground truncate">{member.email}</p>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {canEditRole ? (
                      <div className="w-48">
                        <SelectField
                          ariaLabel={`Role for ${displayName}`}
                          value={member.role}
                          onValueChange={(v) => void handleRoleChange(member, v as WorkspaceRole)}
                          disabled={updatingRoleUserId === member.user_id}
                          size="sm"
                          options={ROLE_OPTIONS.filter((opt) => isOwner || opt.value !== "owner")}
                        />
                      </div>
                    ) : (
                      <Badge variant="outline" className="capitalize text-xs">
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
                        className="text-muted-foreground hover:text-destructive hover:bg-destructive/10 cursor-pointer"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </Button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </CardContent>
      </Card>

      <Dialog
        open={Boolean(confirmRemoveTarget)}
        onOpenChange={(open) => {
          if (!open) setConfirmRemoveTarget(null);
        }}
      >
        <DialogContent className="sm:max-w-md p-0 flex flex-col overflow-hidden bg-card border-border rounded-2xl">
          <DialogHeader className="p-5 pb-4 border-b border-border/60">
            <DialogTitle className="text-base font-semibold">
              {confirmRemoveTarget?.user_id === user?.id
                ? "Leave Workspace"
                : "Remove Team Member"}
            </DialogTitle>
            <DialogDescription className="text-xs mt-1">
              {confirmRemoveTarget?.user_id === user?.id
                ? `You will lose access to ${activeWorkspace.name} unless re-invited by an admin.`
                : `${
                    confirmRemoveTarget?.full_name ||
                    confirmRemoveTarget?.email ||
                    "This member"
                  } will immediately lose access to ${activeWorkspace.name}.`}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="p-5 text-xs text-muted-foreground">
            Existing documents, knowledge bases, and conversations created by this member remain
            preserved in the workspace.
          </DialogBody>
          <DialogFooter className="mx-0 mb-0 p-4 bg-muted/30 border-t border-border">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setConfirmRemoveTarget(null)}
              disabled={Boolean(removingUserId)}
              className="rounded-xl cursor-pointer"
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={Boolean(removingUserId)}
              onClick={() => void handleConfirmRemove()}
              className="rounded-xl cursor-pointer"
            >
              {removingUserId ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" aria-hidden="true" />
                  Removing…
                </>
              ) : confirmRemoveTarget?.user_id === user?.id ? (
                "Leave Workspace"
              ) : (
                "Remove Member"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
