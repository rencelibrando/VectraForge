"use client";

import React, { useState } from "react";
import { AlertTriangle, Building2, Check, Copy, Loader2, ShieldAlert, Trash2 } from "lucide-react";
import { useWorkspace } from "@/context/workspace-context";
import { ReadOnlyNotice, StatusBanner } from "@/components/layout/page-shell";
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
  DialogTrigger,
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
    <div className="space-y-6">
      {!canAdmin && (
        <ReadOnlyNotice roleLabel={activeRole} scope="workspace identity" />
      )}

      <Card className="bg-card border border-border rounded-2xl shadow-sm">
        <CardHeader className="pb-4 border-b border-border/60">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <Building2 className="w-5 h-5 text-primary" aria-hidden="true" />
              <CardTitle className="text-base font-semibold">Workspace Identity</CardTitle>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline" className="text-[11px] capitalize">
                Role: {activeRole || "member"}
              </Badge>
              <Badge variant="secondary" className="text-[11px] capitalize">
                Plan: {workspace.plan_tier}
              </Badge>
            </div>
          </div>
          <CardDescription className="text-xs">
            Isolate knowledge bases, model connections, API keys, and audit logs per tenant.
          </CardDescription>
        </CardHeader>
        <CardContent className="pt-5">
          <form onSubmit={handleSaveIdentity} className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="ws-identity-name" className="text-sm font-medium">
                  Workspace Name
                </Label>
                <Input
                  id="ws-identity-name"
                  value={wsName}
                  onChange={(e) => setWsName(e.target.value)}
                  disabled={!canAdmin || savingIdentity}
                  minLength={2}
                  maxLength={80}
                  required
                  className="rounded-xl h-10"
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="ws-identity-slug" className="text-sm font-medium">
                  Workspace Slug
                </Label>
                <Input
                  id="ws-identity-slug"
                  value={wsSlug}
                  onChange={(e) => setWsSlug(e.target.value)}
                  disabled={!canAdmin || savingIdentity}
                  maxLength={63}
                  spellCheck={false}
                  className="rounded-xl h-10 font-mono text-xs"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/70 bg-muted/30 px-3.5 py-2.5">
              <div className="min-w-0">
                <p className="text-[11px] font-medium text-muted-foreground">Workspace ID</p>
                <p className="text-xs font-mono text-foreground truncate">{workspace.id}</p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleCopyWorkspaceId}
                className="rounded-lg h-8 text-xs cursor-pointer shrink-0"
              >
                {copiedId ? (
                  <>
                    <Check className="h-3.5 w-3.5 mr-1 text-green" aria-hidden="true" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5 mr-1" aria-hidden="true" />
                    Copy ID
                  </>
                )}
              </Button>
            </div>

            {identityFeedback && (
              <StatusBanner variant={identityFeedback.type}>
                {identityFeedback.message}
              </StatusBanner>
            )}

            {canAdmin && (
              <div className="flex justify-end">
                <Button
                  type="submit"
                  disabled={savingIdentity || wsName.trim().length < 2}
                  className="rounded-xl px-5 cursor-pointer"
                >
                  {savingIdentity ? (
                    <>
                      <Loader2 className="w-4 h-4 mr-2 animate-spin" aria-hidden="true" />
                      Saving…
                    </>
                  ) : (
                    "Save Workspace"
                  )}
                </Button>
              </div>
            )}
          </form>
        </CardContent>
      </Card>

      {isOwner && (
        <Card className="bg-card border border-destructive/30 rounded-2xl shadow-sm">
          <CardHeader className="pb-3 border-b border-destructive/20">
            <div className="flex items-center gap-2.5">
              <ShieldAlert className="w-5 h-5 text-destructive" aria-hidden="true" />
              <CardTitle className="text-base font-semibold text-destructive">
                Workspace Danger Zone
              </CardTitle>
            </div>
            <CardDescription className="text-xs">
              Deleting a workspace permanently removes its knowledge bases, documents, indexed
              vectors, API keys, and chat history.
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h3 className="text-sm font-medium text-foreground">
                Delete &ldquo;{workspace.name}&rdquo;
              </h3>
              <p className="text-xs text-muted-foreground mt-0.5">
                This action is permanent and cannot be undone.
              </p>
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
              <DialogTrigger
                render={
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    className="rounded-xl shrink-0 cursor-pointer"
                  />
                }
              >
                <Trash2 className="h-4 w-4 mr-1.5" aria-hidden="true" />
                Delete Workspace
              </DialogTrigger>
              <DialogContent className="sm:max-w-md p-0 flex flex-col overflow-hidden bg-card border-border rounded-2xl">
                <DialogHeader className="p-5 pb-4 border-b border-border/60">
                  <DialogTitle className="text-base font-semibold text-destructive flex items-center gap-2">
                    <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                    Delete Workspace
                  </DialogTitle>
                  <DialogDescription className="text-xs text-muted-foreground mt-1">
                    Type{" "}
                    <span className="font-mono font-semibold text-foreground">
                      {workspace.slug}
                    </span>{" "}
                    to confirm permanent deletion of this workspace and all tenant data.
                  </DialogDescription>
                </DialogHeader>
                <DialogBody className="p-5 space-y-3">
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
                      className="rounded-xl h-10 font-mono text-xs"
                    />
                  </div>
                  {deleteWorkspaceError && (
                    <StatusBanner variant="error">{deleteWorkspaceError}</StatusBanner>
                  )}
                </DialogBody>
                <DialogFooter className="mx-0 mb-0 p-4 bg-muted/30 border-t border-border">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setDeleteDialogOpen(false)}
                    disabled={deletingWorkspace}
                    className="rounded-xl cursor-pointer"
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
                    className="rounded-xl cursor-pointer"
                  >
                    {deletingWorkspace ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" aria-hidden="true" />
                        Deleting…
                      </>
                    ) : (
                      "Delete Forever"
                    )}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

/**
 * Workspace Identity & Danger Zone settings tab.
 */
export function WorkspaceIdentityTab() {
  const { activeWorkspace, activeRole, canAdmin, isOwner, updateWorkspace, deleteWorkspace } =
    useWorkspace();

  if (!activeWorkspace) {
    return (
      <Card className="bg-card border border-border rounded-2xl p-6 text-sm text-muted-foreground">
        Select or create a workspace to manage identity settings.
      </Card>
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
