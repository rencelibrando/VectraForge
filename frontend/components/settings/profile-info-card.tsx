"use client";

import React, { useEffect, useRef, useState } from "react";
import { Camera, Check, Loader2, Trash2, User } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { apiUrl } from "@/lib/config";
import { getCachedProfile, saveCachedProfile } from "@/lib/auth-storage";
import { StatusBanner } from "@/components/layout/page-shell";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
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
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

interface ProfileInfoCardProps {
  onEmailResolved?: (email: string) => void;
}

/**
 * Profile Information card with avatar upload/removal, zoom preview, and
 * full name management.
 */
export function ProfileInfoCard({ onEmailResolved }: ProfileInfoCardProps) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isUploadingAvatar, setIsUploadingAvatar] = useState(false);
  const [avatarFeedback, setAvatarFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);
  const [isPhotoModalOpen, setIsPhotoModalOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let cancelled = false;

    async function loadProfile() {
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (!session || cancelled) return;

        const userId = session.user.id;
        const userEmail = session.user.email || "";
        setEmail(userEmail);
        onEmailResolved?.(userEmail);

        const cached = getCachedProfile(userId);
        const metaAvatar =
          session.user.user_metadata?.avatar_url ||
          session.user.user_metadata?.picture ||
          null;

        if (cached && cached.id === userId) {
          if (cached.full_name) setName(cached.full_name);
          if (cached.avatar_url !== undefined) {
            setAvatarUrl(cached.avatar_url || metaAvatar);
          }
        } else {
          if (session.user.user_metadata?.full_name) {
            setName(session.user.user_metadata.full_name);
          }
          if (metaAvatar) setAvatarUrl(metaAvatar);
        }

        const primaryUrl = apiUrl("/api/profiles/me");
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 3500);

        let res = await fetch(primaryUrl, {
          headers: { Authorization: `Bearer ${session.access_token}` },
          cache: "no-store",
          signal: controller.signal,
        }).catch(() => null);
        clearTimeout(timeoutId);

        if (!res?.ok && primaryUrl !== "/api/profiles/me") {
          res = await fetch("/api/profiles/me", {
            headers: { Authorization: `Bearer ${session.access_token}` },
            cache: "no-store",
          }).catch(() => null);
        }

        if (res && res.ok && !cancelled) {
          const data = await res.json();
          if (data?.id && data.id !== userId) return;

          if (data.full_name) setName(data.full_name);
          const resolvedAvatar = data.avatar_url || metaAvatar;
          setAvatarUrl(resolvedAvatar);

          saveCachedProfile(userId, {
            id: userId,
            full_name: data.full_name || session.user.user_metadata?.full_name || "User",
            avatar_url: resolvedAvatar,
            email: userEmail,
          });
        }
      } catch (err) {
        console.error("Failed to fetch settings profile:", err);
      }
    }

    void loadProfile();
    return () => {
      cancelled = true;
    };
  }, [onEmailResolved]);

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith("image/")) {
      setAvatarFeedback({
        type: "error",
        message: "Please select an image file (JPG, PNG, WebP, or GIF).",
      });
      return;
    }

    if (file.size > 5 * 1024 * 1024) {
      setAvatarFeedback({ type: "error", message: "Image size must be less than 5MB." });
      return;
    }

    setIsUploadingAvatar(true);
    setAvatarFeedback(null);
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session) {
        setAvatarFeedback({
          type: "error",
          message: "Please sign in to update your profile photo.",
        });
        return;
      }

      let newAvatarUrl: string | null = null;

      try {
        const formData = new FormData();
        formData.append("avatar", file);

        const uploadUrl = apiUrl("/api/profiles/me/avatar");
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 6000);

        let res = await fetch(uploadUrl, {
          method: "POST",
          headers: { Authorization: `Bearer ${session.access_token}` },
          body: formData,
          signal: controller.signal,
        }).catch(() => null);
        clearTimeout(timeoutId);

        if (!res?.ok && uploadUrl !== "/api/profiles/me/avatar") {
          res = await fetch("/api/profiles/me/avatar", {
            method: "POST",
            headers: { Authorization: `Bearer ${session.access_token}` },
            body: formData,
          }).catch(() => null);
        }

        if (res && res.ok) {
          const data = await res.json();
          if (data.avatar_url) {
            newAvatarUrl = data.avatar_url;
          }
        }
      } catch (backendErr) {
        console.warn("Backend avatar upload failed, falling back to direct storage:", backendErr);
      }

      if (!newAvatarUrl) {
        const userId = session.user.id;
        const ext = file.name.split(".").pop() || "png";
        const filePath = `${userId}/avatar.${ext}`;

        const { error: uploadError } = await supabase.storage
          .from("avatars")
          .upload(filePath, file, { upsert: true, contentType: file.type });

        if (uploadError) {
          throw new Error(uploadError.message);
        }

        const { data: urlData } = supabase.storage.from("avatars").getPublicUrl(filePath);
        newAvatarUrl = `${urlData.publicUrl}?t=${Date.now()}`;

        const patchUrl = apiUrl("/api/profiles/me");
        await fetch(patchUrl, {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${session.access_token}`,
          },
          body: JSON.stringify({ avatar_url: newAvatarUrl }),
        }).catch(() =>
          fetch("/api/profiles/me", {
            method: "PATCH",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${session.access_token}`,
            },
            body: JSON.stringify({ avatar_url: newAvatarUrl }),
          })
        );
      }

      if (newAvatarUrl) {
        setAvatarUrl(newAvatarUrl);
        saveCachedProfile(session.user.id, {
          id: session.user.id,
          avatar_url: newAvatarUrl,
          full_name: name,
          email: session.user.email,
        });
        try {
          await supabase.auth.updateUser({ data: { avatar_url: newAvatarUrl } });
        } catch (metaErr) {
          console.warn("Could not sync user auth metadata:", metaErr);
        }

        setAvatarFeedback({ type: "success", message: "Profile photo updated." });
        window.dispatchEvent(new Event("profile-updated"));
        setTimeout(() => setAvatarFeedback(null), 3500);
      } else {
        throw new Error("Could not resolve profile photo URL after upload.");
      }
    } catch (err: unknown) {
      setAvatarFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to upload photo.",
      });
    } finally {
      setIsUploadingAvatar(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleRemoveAvatar = async () => {
    try {
      setIsUploadingAvatar(true);
      setAvatarFeedback(null);
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session) return;

      const removeUrl = apiUrl("/api/profiles/me");
      let res = await fetch(removeUrl, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ avatar_url: null }),
      }).catch(() => null);

      if (!res?.ok && removeUrl !== "/api/profiles/me") {
        res = await fetch("/api/profiles/me", {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${session.access_token}`,
          },
          body: JSON.stringify({ avatar_url: null }),
        }).catch(() => null);
      }

      if (res && res.ok) {
        setAvatarUrl(null);
        saveCachedProfile(session.user.id, {
          id: session.user.id,
          avatar_url: null,
          full_name: name,
          email: session.user.email,
        });
        try {
          await supabase.auth.updateUser({ data: { avatar_url: null } });
        } catch (metaErr) {
          console.warn("Could not clear user auth metadata avatar:", metaErr);
        }

        setAvatarFeedback({ type: "success", message: "Profile photo removed." });
        window.dispatchEvent(new Event("profile-updated"));
        setTimeout(() => setAvatarFeedback(null), 3500);
      }
    } catch {
      setAvatarFeedback({ type: "error", message: "Failed to remove photo." });
    } finally {
      setIsUploadingAvatar(false);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaveStatus("saving");
    setSaveError(null);
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session) {
        setSaveStatus("error");
        setSaveError("Your session expired. Sign in again to save.");
        return;
      }

      const saveUrl = apiUrl("/api/profiles/me");
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 10000);

      let res = await fetch(saveUrl, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ full_name: name }),
        signal: controller.signal,
      }).catch(() => null);
      clearTimeout(timeoutId);

      if (!res?.ok && saveUrl !== "/api/profiles/me") {
        res = await fetch("/api/profiles/me", {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${session.access_token}`,
          },
          body: JSON.stringify({ full_name: name }),
        }).catch(() => null);
      }

      if (res && res.ok) {
        setSaveStatus("saved");
        saveCachedProfile(session.user.id, {
          id: session.user.id,
          full_name: name,
          avatar_url: avatarUrl,
          email: session.user.email,
        });
        try {
          await supabase.auth.updateUser({
            data: { full_name: name, avatar_url: avatarUrl },
          });
        } catch (metaErr) {
          console.warn("Could not sync user auth metadata full_name:", metaErr);
        }

        window.dispatchEvent(new Event("profile-updated"));
        setTimeout(() => setSaveStatus("idle"), 3000);
      } else {
        setSaveStatus("error");
        setSaveError("Failed to save profile updates.");
      }
    } catch {
      setSaveStatus("error");
      setSaveError("Failed to save profile updates.");
    }
  };

  const initials = name
    ? name
        .split(" ")
        .filter(Boolean)
        .map((n) => n[0])
        .slice(0, 2)
        .join("")
        .toUpperCase()
    : email
      ? email.charAt(0).toUpperCase()
      : "U";

  return (
    <Card className="bg-card border border-border rounded-2xl shadow-sm">
      <CardHeader className="pb-4 border-b border-border/60">
        <div className="flex items-center gap-2.5">
          <User className="w-5 h-5 text-primary" aria-hidden="true" />
          <CardTitle className="text-base font-semibold">Profile Information</CardTitle>
        </div>
        <CardDescription className="text-xs">
          Update your display photo, account name, and workspace identity details.
        </CardDescription>
      </CardHeader>
      <CardContent className="pt-6 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center gap-5">
          <div className="relative group shrink-0">
            <button
              type="button"
              onClick={() => avatarUrl && setIsPhotoModalOpen(true)}
              aria-label={avatarUrl ? "Preview profile photo" : "User avatar"}
              className="rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default"
              disabled={!avatarUrl}
            >
              <Avatar className="h-20 w-20 border-2 border-border shadow-xs">
                <AvatarImage src={avatarUrl || undefined} alt={name || "User"} />
                <AvatarFallback className="text-xl font-bold bg-primary/10 text-primary">
                  {initials}
                </AvatarFallback>
              </Avatar>
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={isUploadingAvatar}
              aria-label="Upload new profile photo"
              className="absolute bottom-0 right-0 h-7 w-7 rounded-full bg-primary text-primary-foreground shadow-sm flex items-center justify-center hover:bg-primary/90 transition-colors border-2 border-background cursor-pointer disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {isUploadingAvatar ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Camera className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
          </div>

          <div className="space-y-2 flex-1 min-w-0">
            <div>
              <h3 className="text-sm font-medium text-foreground">Profile Photo</h3>
              <p className="text-xs text-muted-foreground">
                JPG, PNG, WebP, or GIF up to 5MB. Shown across workspace member lists.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => fileInputRef.current?.click()}
                disabled={isUploadingAvatar}
                className="rounded-xl text-xs h-8 cursor-pointer"
              >
                {isUploadingAvatar ? "Uploading…" : avatarUrl ? "Change Photo" : "Upload Photo"}
              </Button>
              {avatarUrl && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={handleRemoveAvatar}
                  disabled={isUploadingAvatar}
                  className="rounded-xl text-xs h-8 text-destructive hover:text-destructive hover:bg-destructive/10 cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5 mr-1" aria-hidden="true" />
                  Remove
                </Button>
              )}
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              onChange={handleAvatarUpload}
              className="hidden"
              aria-label="Select profile image file"
            />
            {avatarFeedback && (
              <StatusBanner variant={avatarFeedback.type === "success" ? "success" : "error"}>
                {avatarFeedback.message}
              </StatusBanner>
            )}
          </div>
        </div>

        <Dialog open={isPhotoModalOpen} onOpenChange={setIsPhotoModalOpen}>
          <DialogContent className="sm:max-w-sm p-0 flex flex-col overflow-hidden bg-card border-border rounded-2xl">
            <DialogHeader className="p-5 pb-3 border-b border-border/60">
              <DialogTitle className="text-base font-semibold">Profile Photo</DialogTitle>
              <DialogDescription className="text-xs">
                Full-resolution preview of your current avatar.
              </DialogDescription>
            </DialogHeader>
            <DialogBody className="p-6 flex items-center justify-center">
              <Avatar className="h-56 w-56 border border-border shadow-md">
                <AvatarImage src={avatarUrl || undefined} alt={name || "Profile Photo"} />
                <AvatarFallback className="text-4xl font-bold bg-primary/10 text-primary">
                  {initials}
                </AvatarFallback>
              </Avatar>
            </DialogBody>
          </DialogContent>
        </Dialog>

        <form onSubmit={handleSaveProfile} className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label htmlFor="settings-full-name" className="text-sm font-medium">
                Full Name
              </Label>
              <Input
                id="settings-full-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoComplete="name"
                placeholder="Enter your name"
                className="rounded-xl h-10"
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="settings-email" className="text-sm font-medium">
                Account Email
              </Label>
              <Input
                id="settings-email"
                type="email"
                value={email}
                disabled
                spellCheck={false}
                placeholder="email@example.com"
                className="rounded-xl h-10"
              />
              <p className="text-[11px] text-muted-foreground">
                Managed through authentication credentials.
              </p>
            </div>
          </div>

          {saveError && <StatusBanner variant="error">{saveError}</StatusBanner>}

          <div className="pt-1 flex flex-wrap items-center gap-3">
            <Button
              type="submit"
              disabled={saveStatus === "saving"}
              className="rounded-xl px-5 cursor-pointer"
            >
              {saveStatus === "saving" ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
                  Saving…
                </>
              ) : (
                "Save Profile"
              )}
            </Button>

            {saveStatus === "saved" && (
              <span
                role="status"
                className="text-xs font-medium text-green flex items-center gap-1"
              >
                <Check className="w-4 h-4" aria-hidden="true" />
                Profile updated successfully.
              </span>
            )}
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
