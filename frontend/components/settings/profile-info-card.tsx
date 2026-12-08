"use client";

import React, { useEffect, useRef, useState } from "react";
import { Camera, Check, Loader2, Trash2 } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { apiUrl } from "@/lib/config";
import { getCachedProfile, saveCachedProfile } from "@/lib/auth-storage";
import { SectionRow, StatusBanner } from "@/components/layout/page-shell";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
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
    <SectionRow
      title="Profile Information"
      description="Update your display photo, account name, and workspace identity details."
    >
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
        <div className="relative shrink-0 self-start">
          <button
            type="button"
            onClick={() => avatarUrl && setIsPhotoModalOpen(true)}
            aria-label={avatarUrl ? "Preview profile photo" : "User avatar"}
            className="rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default"
            disabled={!avatarUrl}
          >
            <Avatar className="size-16 border border-border">
              <AvatarImage src={avatarUrl || undefined} alt={name || "User"} />
              <AvatarFallback className="bg-muted text-base font-semibold text-foreground">
                {initials}
              </AvatarFallback>
            </Avatar>
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={isUploadingAvatar}
            aria-label="Upload new profile photo"
            className="absolute -bottom-0.5 -right-0.5 flex size-6 cursor-pointer items-center justify-center rounded-full border-2 border-background bg-primary text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
          >
            {isUploadingAvatar ? (
              <Loader2 className="size-3 animate-spin" aria-hidden="true" />
            ) : (
              <Camera className="size-3" aria-hidden="true" />
            )}
          </button>
        </div>

        <div className="min-w-0 flex-1 space-y-2">
          <div>
            <p className="text-[13px] font-medium text-foreground">Profile Photo</p>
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
                className="text-destructive hover:bg-destructive/10 hover:text-destructive"
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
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
        <DialogContent className="flex flex-col gap-0 overflow-hidden p-0 sm:max-w-sm">
          <DialogHeader className="border-b border-border px-5 py-4">
            <DialogTitle>Profile Photo</DialogTitle>
            <DialogDescription>
              Full-resolution preview of your current avatar.
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="flex items-center justify-center p-6">
            <Avatar className="size-56 border border-border">
              <AvatarImage src={avatarUrl || undefined} alt={name || "Profile Photo"} />
              <AvatarFallback className="bg-muted text-4xl font-semibold text-foreground">
                {initials}
              </AvatarFallback>
            </Avatar>
          </DialogBody>
        </DialogContent>
      </Dialog>

      <form onSubmit={handleSaveProfile} className="space-y-4 pt-1">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="settings-full-name">Full Name</Label>
            <Input
              id="settings-full-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoComplete="name"
              placeholder="Enter your name"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="settings-email">Account Email</Label>
            <Input
              id="settings-email"
              type="email"
              value={email}
              disabled
              spellCheck={false}
              placeholder="email@example.com"
            />
            <p className="text-[11px] text-muted-foreground">
              Managed through authentication credentials.
            </p>
          </div>
        </div>

        {saveError && <StatusBanner variant="error">{saveError}</StatusBanner>}

        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" size="sm" disabled={saveStatus === "saving"}>
            {saveStatus === "saving" ? (
              <>
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                Saving…
              </>
            ) : (
              "Save Profile"
            )}
          </Button>

          {saveStatus === "saved" && (
            <span
              role="status"
              className="inline-flex items-center gap-1 text-xs font-medium text-green"
            >
              <Check className="size-3.5" aria-hidden="true" />
              Profile updated successfully.
            </span>
          )}
        </div>
      </form>
    </SectionRow>
  );
}
