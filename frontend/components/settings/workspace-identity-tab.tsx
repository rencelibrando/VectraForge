"use client";

import React, { useState } from "react";
import { AlertTriangle, Check, Copy, Loader2, Trash2 } from "lucide-react";
import { useWorkspace } from "@/context/workspace-context";
import {
  PropertyList,
  PropertyRow,
  ReadOnlyNotice,
  SectionGroup,
  SectionRow,
  StatusBanner,
} from "@/components/layout/page-shell";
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
import type { Workspace } from "@/types/rag-contracts";

interface IdentityFormProps {
  workspace: Workspace;
  canAdmin: boolean;
  isOwner: boolean;
  activeRole: string | null;
  onUpdate: (
    workspaceId: string,
    payload: { name?: string; slug?: string }
  ) => Promise<Workspace>;
  onDelete: (workspaceId: string) => Promise<void>;
}

function WorkspaceIdentityForm({
  workspace,
  canAdmin,
  isOwner,
  activeRole,
  onUpdate,
  onDelete,
}: IdentityFormProps) {
  const [wsName, setWsName] = useState(workspace.name || "");
  const [wsSlug, setWsSlug] = useState(workspace.slug || "");
  const [savingIdentity, setSavingIdentity] = useState(false);
  const [identityFeedback, setIdentityFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);
  const [copiedId, setCopiedId] = useState(false);

  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState("");
  const [deletingWorkspace, setDeletingWorkspace] = useState(false);
  const [deleteWorkspaceError, setDeleteWorkspaceError] = useState<string | null>(null);

  const handleCopyWorkspaceId = async () => {
    try {
      await navigator.clipboard.writeText(workspace.id);
      setCopiedId(true);
      setTimeout(() => setCopiedId(false), 1800);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  const handleSaveIdentity = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canAdmin) return;
    if (wsName.trim().length < 2) {
      setIdentityFeedback({
        type: "error",
        message: "Workspace name must be at least 2 characters.",
      });
      return;
    }

    setSavingIdentity(true);
    setIdentityFeedback(null);
    try {
      await onUpdate(workspace.id, {
        name: wsName.trim(),
        slug: wsSlug.trim() || undefined,
      });
      setIdentityFeedback({ type: "success", message: "Workspace identity saved." });
    } catch (err) {
      setIdentityFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to save workspace identity.",
      });
    } finally {
      setSavingIdentity(false);
    }
  };

  const handleDeleteWorkspace = async () => {
    if (!isOwner) return;
    setDeletingWorkspace(true);
    setDeleteWorkspaceError(null);
    try {
      await onDelete(workspace.id);
      setDeleteDialogOpen(false);
      setDeleteConfirmText("");
    } catch (err) {
      setDeleteWorkspaceError(
        err instanceof Error ? err.message : "Failed to delete workspace."
      );
    } finally {
      setDeletingWorkspace(false);
    }
  };

  return (
    <div className="space-y-4">
      {!canAdmin && (
        <ReadOnlyNotice roleLabel={activeRole} scope="workspace identity" />
      )}

      <SectionGroup>
        <SectionRow
          title="Workspace Identity"
          description="Isolate knowledge bases, model connections, API keys, and audit logs per tenant."
          meta={
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant="outline" className="text-[11px] capitalize">
                Role: {activeRole || "member"}
              </Badge>
              <Badge variant="secondary" className="text-[11px] capitalize">
                Plan: {workspace.plan_tier}
              </Badge>
            </div>
          }
        >
          <form onSubmit={handleSaveIdentity} className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="ws-identity-name">Workspace Name</Label>
                <Input
                  id="ws-identity-name"
                  value={wsName}
                  onChange={(e) => setWsName(e.target.value)}
                  disabled={!canAdmin || savingIdentity}
                  minLength={2}
                  maxLength={80}
                  required
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="ws-identity-slug">Workspace Slug</Label>
                <Input
                  id="ws-identity-slug"
                  value={wsSlug}
                  onChange={(e) => setWsSlug(e.target.value)}
                  disabled={!canAdmin || savingIdentity}
                  maxLength={63}
                  spellCheck={false}
                  className="font-mono text-xs"
                />
              </div>
            </div>

            <PropertyList>
              <PropertyRow
                label="Workspace ID"
                description={
                  <span className="font-mono text-xs text-foreground">{workspace.id}</span>
                }
                control={
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={handleCopyWorkspaceId}
                  >
                    {copiedId ? (
                      <>
                        <Check className="size-3.5 text-green" aria-hidden="true" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="size-3.5" aria-hidden="true" />
                        Copy ID
                      </>
                    )}
                  </Button>
                }
              />
            </PropertyList>

            {identityFeedback && (
              <StatusBanner variant={identityFeedback.type}>
                {identityFeedback.message}
              </StatusBanner>
            )}

            {canAdmin && (
              <div className="flex justify-end">
                <Button
                  type="submit"
                  size="sm"
                  disabled={savingIdentity || wsName.trim().length < 2}
                >
                  {savingIdentity ? (
                    <>
                      <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                      Saving…
                    </>
                  ) : (
                    "Save Workspace"
                  )}
                </Button>
              </div>
            )}
          </form>
        </SectionRow>

        {isOwner && (
          <SectionRow
            title={<span className="text-destructive">Workspace Danger Zone</span>}
            description="Deleting a workspace permanently removes its knowledge bases, documents, indexed vectors, API keys, and chat history."
          >
            <div className="flex flex-col justify-between gap-4 rounded-lg border border-destructive/30 bg-card px-4 py-3.5 sm:flex-row sm:items-center">
              <div className="min-w-0 space-y-0.5">
                <h3 className="text-[13px] font-semibold text-foreground">
                  Delete &ldquo;{workspace.name}&rdquo;
                </h3>
                <p className="text-xs text-muted-foreground">
                  This action is permanent and cannot be undone.
                </p>
              </div>

              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={() => setDeleteDialogOpen(true)}
                className="shrink-0 self-start sm:self-center"
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
                Delete Workspace
              </Button>
            </div>

            <Dialog
              open={deleteDialogOpen}
              onOpenChange={(open) => {
                setDeleteDialogOpen(open);
                if (!open) {
                  setDeleteConfirmText("");
                  setDeleteWorkspaceError(null);
                }
              }}
            >
              <DialogContent className="flex flex-col gap-0 overflow-hidden p-0 sm:max-w-md">
                <DialogHeader className="border-b border-border px-5 py-4">
                  <DialogTitle className="flex items-center gap-2 text-destructive">
                    <AlertTriangle className="size-4" aria-hidden="true" />
                    Delete Workspace
                  </DialogTitle>
                  <DialogDescription>
                    Type{" "}
                    <span className="font-mono font-semibold text-foreground">
                      {workspace.slug}
                    </span>{" "}
                    to confirm permanent deletion of this workspace and all tenant data.
                  </DialogDescription>
                </DialogHeader>
                <DialogBody className="space-y-3 px-5 py-4">
                  <div className="space-y-1.5">
                    <Label htmlFor="confirm-delete-ws-slug" className="text-xs font-medium">
                      Confirmation slug
                    </Label>
                    <Input
                      id="confirm-delete-ws-slug"
                      value={deleteConfirmText}
                      onChange={(e) => setDeleteConfirmText(e.target.value)}
                      placeholder={workspace.slug}
                      spellCheck={false}
                      className="font-mono text-xs"
                    />
                  </div>
                  {deleteWorkspaceError && (
                    <StatusBanner variant="error">{deleteWorkspaceError}</StatusBanner>
                  )}
                </DialogBody>
                <DialogFooter className="mx-0 mb-0 px-5 py-3.5">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setDeleteDialogOpen(false)}
                    disabled={deletingWorkspace}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    onClick={handleDeleteWorkspace}
                    disabled={
                      deletingWorkspace ||
                      (deleteConfirmText !== workspace.slug &&
                        deleteConfirmText !== workspace.name)
                    }
                  >
                    {deletingWorkspace ? (
                      <>
                        <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                        Deleting…
                      </>
                    ) : (
                      "Delete Forever"
                    )}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </SectionRow>
        )}
      </SectionGroup>
    </div>
  );
}

export function WorkspaceIdentityTab() {
  const { activeWorkspace, activeRole, canAdmin, isOwner, updateWorkspace, deleteWorkspace } =
    useWorkspace();

  if (!activeWorkspace) {
    return (
      <div className="rounded-lg border border-border bg-card px-6 py-10 text-center text-sm text-muted-foreground">
        Select or create a workspace to manage identity settings.
      </div>
    );
  }

  return (
    <WorkspaceIdentityForm
      key={`${activeWorkspace.id}:${activeWorkspace.updated_at}`}
      workspace={activeWorkspace}
      canAdmin={canAdmin}
      isOwner={isOwner}
      activeRole={activeRole}
      onUpdate={updateWorkspace}
      onDelete={deleteWorkspace}
    />
  );
}
