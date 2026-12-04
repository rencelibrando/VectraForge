"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Loader2, ShieldAlert, Trash2 } from "lucide-react";
import { supabase, signOutUser } from "@/lib/supabase";
import { apiUrl } from "@/lib/config";
import { StatusBanner } from "@/components/layout/page-shell";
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

/**
 * Danger Zone card for irreversible personal account deletion.
 */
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
    <Card className="bg-card border border-destructive/30 rounded-2xl shadow-sm">
      <CardHeader className="pb-4 border-b border-destructive/20">
        <div className="flex items-center gap-2.5">
          <ShieldAlert className="w-5 h-5 text-destructive" aria-hidden="true" />
          <CardTitle className="text-base font-semibold text-destructive">Danger Zone</CardTitle>
        </div>
        <CardDescription className="text-xs">
          Irreversible operations that permanently terminate your account and profile records.
        </CardDescription>
      </CardHeader>
      <CardContent className="pt-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-foreground">Delete Account</h3>
            <p className="text-xs text-muted-foreground max-w-md leading-relaxed">
              Permanently delete your account, profile settings, and uploaded avatar. Workspaces
              solely owned by you should be transferred or deleted first.
            </p>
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
            <DialogTrigger
              render={
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  className="rounded-xl px-4 shrink-0 cursor-pointer"
                />
              }
            >
              <Trash2 className="h-4 w-4 mr-1.5" aria-hidden="true" />
              Delete Account
            </DialogTrigger>
            <DialogContent className="sm:max-w-md p-0 flex flex-col overflow-hidden bg-card border-border rounded-2xl">
              <DialogHeader className="p-5 pb-4 border-b border-border/60">
                <DialogTitle className="text-base font-semibold text-destructive flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                  Delete Your Account
                </DialogTitle>
                <DialogDescription className="text-xs text-muted-foreground mt-1">
                  This action is immediate and permanent. Type{" "}
                  <span className="font-mono font-semibold text-foreground">DELETE</span> below to
                  confirm.
                </DialogDescription>
              </DialogHeader>
              <DialogBody className="p-5 space-y-3">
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
                    className="rounded-xl h-10 font-mono text-xs"
                  />
                </div>
                {deleteError && <StatusBanner variant="error">{deleteError}</StatusBanner>}
              </DialogBody>
              <DialogFooter className="mx-0 mb-0 p-4 bg-muted/30 border-t border-border">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setIsDeleteModalOpen(false)}
                  disabled={isDeletingAccount}
                  className="rounded-xl cursor-pointer"
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  disabled={deleteConfirmText !== "DELETE" || isDeletingAccount}
                  onClick={handleDeleteAccount}
                  className="rounded-xl cursor-pointer"
                >
                  {isDeletingAccount ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" aria-hidden="true" />
                      Deleting…
                    </>
                  ) : (
                    <>
                      <Trash2 className="h-3.5 w-3.5 mr-1.5" aria-hidden="true" />
                      Delete Forever
                    </>
                  )}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      </CardContent>
    </Card>
  );
}
