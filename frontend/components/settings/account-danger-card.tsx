"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Loader2, Trash2 } from "lucide-react";
import { supabase, signOutUser } from "@/lib/supabase";
import { apiUrl } from "@/lib/config";
import { SectionRow, StatusBanner } from "@/components/layout/page-shell";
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

export function AccountDangerCard() {
  const router = useRouter();
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState("");
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  const handleDeleteAccount = async () => {
    if (deleteConfirmText !== "DELETE") return;
    setIsDeletingAccount(true);
    setDeleteError("");
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session?.access_token) {
        throw new Error("No active session found. Please sign in again.");
      }
      const response = await fetch(apiUrl("/api/profiles/me"), {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${session.access_token}`,
        },
      });
      const result = await response.json();
      if (!response.ok) {
        throw new Error(result.error || "Failed to delete account.");
      }
      await signOutUser("Your account has been permanently deleted.");
      router.replace("/login?deleted=true");
    } catch (err: unknown) {
      setDeleteError(
        err instanceof Error ? err.message : "Failed to delete account. Please try again."
      );
      setIsDeletingAccount(false);
    }
  };

  return (
    <SectionRow
      title={<span className="text-destructive">Danger Zone</span>}
      description="Irreversible operations that permanently terminate your account and profile records."
    >
      <div className="flex flex-col justify-between gap-4 rounded-lg border border-destructive/30 bg-card px-4 py-3.5 sm:flex-row sm:items-center">
        <div className="min-w-0 space-y-0.5">
          <h3 className="text-[13px] font-semibold text-foreground">Delete Account</h3>
          <p className="max-w-md text-xs leading-relaxed text-muted-foreground">
            Permanently delete your account, profile settings, and uploaded avatar. Workspaces
            solely owned by you should be transferred or deleted first.
          </p>
        </div>

        <Button
          type="button"
          variant="destructive"
          size="sm"
          onClick={() => setIsDeleteModalOpen(true)}
          className="shrink-0 self-start sm:self-center"
        >
          <Trash2 className="size-3.5" aria-hidden="true" />
          Delete Account
        </Button>
      </div>

      <Dialog
        open={isDeleteModalOpen}
        onOpenChange={(open) => {
          setIsDeleteModalOpen(open);
          if (!open) {
            setDeleteConfirmText("");
            setDeleteError("");
          }
        }}
      >
        <DialogContent className="flex flex-col gap-0 overflow-hidden p-0 sm:max-w-md">
          <DialogHeader className="border-b border-border px-5 py-4">
            <DialogTitle className="flex items-center gap-2 text-destructive">
              <AlertTriangle className="size-4" aria-hidden="true" />
              Delete Your Account
            </DialogTitle>
            <DialogDescription>
              This action is immediate and permanent. Type{" "}
              <span className="font-mono font-semibold text-foreground">DELETE</span> below to
              confirm.
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-3 px-5 py-4">
            <div className="space-y-1.5">
              <Label htmlFor="delete-account-confirm" className="text-xs font-medium">
                Type DELETE to confirm
              </Label>
              <Input
                id="delete-account-confirm"
                value={deleteConfirmText}
                onChange={(e) => setDeleteConfirmText(e.target.value)}
                placeholder="DELETE"
                spellCheck={false}
                className="font-mono text-xs"
              />
            </div>
            {deleteError && <StatusBanner variant="error">{deleteError}</StatusBanner>}
          </DialogBody>
          <DialogFooter className="mx-0 mb-0 px-5 py-3.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setIsDeleteModalOpen(false)}
              disabled={isDeletingAccount}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={deleteConfirmText !== "DELETE" || isDeletingAccount}
              onClick={handleDeleteAccount}
            >
              {isDeletingAccount ? (
                <>
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                  Deleting…
                </>
              ) : (
                <>
                  <Trash2 className="size-3.5" aria-hidden="true" />
                  Delete Forever
                </>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </SectionRow>
  );
}
