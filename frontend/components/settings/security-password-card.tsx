"use client";

import React, { useState } from "react";
import { Check, Eye, EyeOff, KeyRound, Loader2 } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { validatePassword } from "@/lib/password-policy";
import { PasswordChecklist } from "@/components/auth/password-checklist";
import { StatusBanner } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

interface SecurityPasswordCardProps {
  email: string;
}

/**
 * Security card for updating the authenticated user's password after
 * verifying the current credential.
 */
export function SecurityPasswordCard({ email }: SecurityPasswordCardProps) {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [isNewPasswordFocused, setIsNewPasswordFocused] = useState(false);
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [passwordStatus, setPasswordStatus] = useState<"idle" | "saving" | "saved" | "error">(
    "idle"
  );
  const [passwordError, setPasswordError] = useState("");

  const handleUpdatePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordError("");

    if (!currentPassword) {
      setPasswordStatus("error");
      setPasswordError("Please enter your current password to authorize this change.");
      return;
    }

    const policyError = validatePassword(newPassword);
    if (policyError) {
      setPasswordStatus("error");
      setPasswordError(policyError);
      return;
    }

    if (newPassword !== confirmPassword) {
      setPasswordStatus("error");
      setPasswordError("New passwords do not match.");
      return;
    }

    setPasswordStatus("saving");
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      const userEmail = user?.email || email;
      if (!userEmail) {
        throw new Error("Could not resolve account email for verification.");
      }

      const { error: verifyError } = await supabase.auth.signInWithPassword({
        email: userEmail,
        password: currentPassword,
      });

      if (verifyError) {
        throw new Error("Incorrect current password. Please verify and try again.");
      }

      const { error: updateError } = await supabase.auth.updateUser({
        password: newPassword,
      });

      if (updateError) {
        throw new Error(updateError.message);
      }

      setPasswordStatus("saved");
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setTimeout(() => setPasswordStatus("idle"), 3500);
    } catch (err: unknown) {
      setPasswordError(
        err instanceof Error ? err.message : "Failed to update password. Please try again."
      );
      setPasswordStatus("error");
    }
  };

  return (
    <Card className="bg-card border border-border rounded-2xl shadow-sm">
      <CardHeader className="pb-4 border-b border-border/60">
        <div className="flex items-center gap-2.5">
          <KeyRound className="w-5 h-5 text-primary" aria-hidden="true" />
          <CardTitle className="text-base font-semibold">Security &amp; Password</CardTitle>
        </div>
        <CardDescription className="text-xs">
          Confirm your current password before setting a stronger credential.
        </CardDescription>
      </CardHeader>
      <CardContent className="pt-5">
        <form onSubmit={handleUpdatePassword} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="settings-current-password" className="text-sm font-medium">
              Current Password
            </Label>
            <div className="relative">
              <Input
                id="settings-current-password"
                type={showCurrentPassword ? "text" : "password"}
                value={currentPassword}
                onChange={(e) => {
                  setCurrentPassword(e.target.value);
                  if (passwordError) setPasswordError("");
                }}
                autoComplete="current-password"
                placeholder="Enter current password"
                className="rounded-xl h-10 pr-10"
              />
              <button
                type="button"
                onClick={() => setShowCurrentPassword((prev) => !prev)}
                aria-label={showCurrentPassword ? "Hide current password" : "Show current password"}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded cursor-pointer"
              >
                {showCurrentPassword ? (
                  <EyeOff className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Eye className="h-4 w-4" aria-hidden="true" />
                )}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label htmlFor="settings-new-password" className="text-sm font-medium">
                New Password
              </Label>
              <div className="relative">
                <Input
                  id="settings-new-password"
                  type={showNewPassword ? "text" : "password"}
                  value={newPassword}
                  onFocus={() => setIsNewPasswordFocused(true)}
                  onBlur={() => setIsNewPasswordFocused(false)}
                  onChange={(e) => {
                    setNewPassword(e.target.value);
                    if (passwordError) setPasswordError("");
                  }}
                  aria-describedby="settings-password-requirements"
                  autoComplete="new-password"
                  placeholder="Enter new password"
                  className="rounded-xl h-10 pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowNewPassword((prev) => !prev)}
                  aria-label={showNewPassword ? "Hide new password" : "Show new password"}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded cursor-pointer"
                >
                  {showNewPassword ? (
                    <EyeOff className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Eye className="h-4 w-4" aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="settings-confirm-password" className="text-sm font-medium">
                Confirm New Password
              </Label>
              <div className="relative">
                <Input
                  id="settings-confirm-password"
                  type={showConfirmPassword ? "text" : "password"}
                  value={confirmPassword}
                  onChange={(e) => {
                    setConfirmPassword(e.target.value);
                    if (passwordError) setPasswordError("");
                  }}
                  autoComplete="new-password"
                  placeholder="Confirm new password"
                  className="rounded-xl h-10 pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowConfirmPassword((prev) => !prev)}
                  aria-label={
                    showConfirmPassword ? "Hide confirm password" : "Show confirm password"
                  }
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded cursor-pointer"
                >
                  {showConfirmPassword ? (
                    <EyeOff className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Eye className="h-4 w-4" aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>
          </div>

          <PasswordChecklist
            id="settings-password-requirements"
            password={newPassword}
            visible={isNewPasswordFocused || newPassword.length > 0}
          />

          {passwordError && (
            <StatusBanner variant="error">{passwordError}</StatusBanner>
          )}

          <div className="pt-1 flex flex-wrap items-center gap-3">
            <Button
              type="submit"
              disabled={
                passwordStatus === "saving" ||
                !currentPassword ||
                !newPassword ||
                !confirmPassword
              }
              variant="outline"
              className="rounded-xl px-5 cursor-pointer"
            >
              {passwordStatus === "saving" ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
                  Updating…
                </>
              ) : (
                "Update Password"
              )}
            </Button>

            {passwordStatus === "saved" && (
              <span
                role="status"
                className="text-xs font-medium text-green flex items-center gap-1"
              >
                <Check className="w-4 h-4" aria-hidden="true" />
                Password updated successfully.
              </span>
            )}
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
