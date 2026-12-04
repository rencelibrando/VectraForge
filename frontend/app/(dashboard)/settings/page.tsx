"use client";

import { Suspense, useState, useEffect, useRef } from "react";
import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import { User, Shield, Save, Loader2, Camera, Trash2, KeyRound, Eye, EyeOff, AlertTriangle, CheckCircle2, AlertCircle, Building2, Cpu, Cloud } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Avatar, AvatarFallback, AvatarImage, normalizeAvatarSrc } from "@/components/ui/avatar";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { supabase, signOutUser } from "@/lib/supabase";
import { apiUrl } from "@/lib/config";
import { getCachedProfile, saveCachedProfile } from "@/lib/auth-storage";
import { validatePassword } from "@/lib/password-policy";
import { PasswordChecklist } from "@/components/auth/password-checklist";
import { WorkspaceSettingsTab } from "@/components/settings/workspace-settings-tab";
import { apiFetch } from "@/lib/api-client";

const RuntimeQueueSettingsTab = dynamic(
  () =>
    import("@/components/settings/runtime-queue-settings-tab").then(
      (mod) => mod.RuntimeQueueSettingsTab
    ),
  {
    ssr: false,
    loading: () => (
      <div className="py-10 flex items-center justify-center text-xs text-muted-foreground gap-2">
        <Loader2 className="w-4 h-4 animate-spin text-primary" />
        Loading runtime controls...
      </div>
    ),
  }
);

const CloudBackupsTab = dynamic(
  () =>
    import("@/components/settings/cloud-backups-tab").then((mod) => mod.CloudBackupsTab),
  {
    ssr: false,
    loading: () => (
      <div className="py-10 flex items-center justify-center text-xs text-muted-foreground gap-2">
        <Loader2 className="w-4 h-4 animate-spin text-primary" />
        Loading cloud backup manager...
      </div>
    ),
  }
);

type SettingsTabKey = "profile" | "workspace" | "runtime" | "backups";
type SaveStatus = "idle" | "saving" | "saved" | "error";

function SettingsTabQuerySync({
  isPlatformOwner,
  onSelectTab,
}: {
  isPlatformOwner: boolean;
  onSelectTab: (tab: SettingsTabKey) => void;
}) {
  const searchParams = useSearchParams();
  useEffect(() => {
    const tabParam = searchParams.get("tab");
    if (tabParam === "workspace") {
      onSelectTab("workspace");
    } else if (tabParam === "profile") {
      onSelectTab("profile");
    } else if (tabParam === "runtime" && isPlatformOwner) {
      onSelectTab("runtime");
    } else if (tabParam === "backups" && isPlatformOwner) {
      onSelectTab("backups");
    }
  }, [searchParams, isPlatformOwner, onSelectTab]);
  return null;
}

export default function SettingsPage() {
  const [activeTab, setActiveTab] = useState<SettingsTabKey>("profile");
  const [isPlatformOwner, setIsPlatformOwner] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [userId, setUserId] = useState<string | null>(null);
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);
  const [, setIsLoading] = useState(true);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");
  const [isUploadingAvatar, setIsUploadingAvatar] = useState(false);
  const [avatarFeedback, setAvatarFeedback] = useState<{ type: "success" | "error"; message: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Password change state (requires current password verification)
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [passwordStatus, setPasswordStatus] = useState<"idle" | "updating" | "saved" | "error">("idle");
  const [passwordMessage, setPasswordMessage] = useState("");
  const [isNewPasswordFocused, setIsNewPasswordFocused] = useState(false);
  const [isPasswordAutofillLocked, setIsPasswordAutofillLocked] = useState(true);

  const unlockPasswordAutofill = (
    e: React.FocusEvent<HTMLInputElement> | React.MouseEvent<HTMLInputElement> | React.TouchEvent<HTMLInputElement>
  ) => {
    e.currentTarget.removeAttribute("readonly");
    if (isPasswordAutofillLocked) {
      setIsPasswordAutofillLocked(false);
    }
  };

  // Delete account state
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState("");
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  useEffect(() => {
    async function loadProfile() {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (!session) return;

        setUserId(session.user.id);
        setEmail(session.user.email || "");

        apiFetch<{ is_platform_owner: boolean }>("/api/admin/me", {
          token: session.access_token,
          skipWorkspace: true,
        })
          .then((adminInfo) => setIsPlatformOwner(Boolean(adminInfo?.is_platform_owner)))
          .catch(() => setIsPlatformOwner(false));

        const metaAvatar =
          session.user.user_metadata?.avatar_url ||
          session.user.user_metadata?.picture ||
          null;

        // Step 1: 0ms instant hydration from device cache or session metadata
        const cached = getCachedProfile(session.user.id);
        if (cached && cached.id === session.user.id) {
          setName(cached.full_name || session.user.user_metadata?.full_name || "");
          setAvatarUrl(cached.avatar_url || metaAvatar);
          setIsLoading(false);
        } else {
          setName(session.user.user_metadata?.full_name || "");
          setAvatarUrl(metaAvatar);
          setIsLoading(false);
        }

        // Step 2: Background revalidation
        const primaryUrl = apiUrl("/api/profiles/me");
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 3500);

        let res = await fetch(primaryUrl, {
          headers: {
            Authorization: `Bearer ${session.access_token}`,
          },
          cache: "no-store",
          signal: controller.signal,
        }).catch(() => null);
        clearTimeout(timeoutId);

        if (!res?.ok && primaryUrl !== "/api/profiles/me") {
          res = await fetch("/api/profiles/me", {
            headers: {
              Authorization: `Bearer ${session.access_token}`,
            },
            cache: "no-store",
          }).catch(() => null);
        }

        if (res && res.ok) {
          const data = await res.json();
          // Strictly reject cross-user responses
          if (data && data.id && data.id !== session.user.id) {
            console.warn("[Settings] Cross-user profile response rejected:", data.id, "expected:", session.user.id);
            return;
          }

          setName(data.full_name || session.user.user_metadata?.full_name || "");
          const resolvedAvatar = data.avatar_url || metaAvatar;
          setAvatarUrl(resolvedAvatar);

          saveCachedProfile(session.user.id, {
            id: session.user.id,
            full_name: data.full_name,
            avatar_url: resolvedAvatar,
            email: session.user.email,
          });
        } else if (!cached || cached.id !== session.user.id) {
          setName(session.user.user_metadata?.full_name || "");
          setAvatarUrl(metaAvatar);
        }
      } catch (err) {
        console.error("Failed to load profile", err);
      } finally {
        setIsLoading(false);
      }
    }
    loadProfile();
  }, []);

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith("image/")) {
      setAvatarFeedback({ type: "error", message: "Please select an image file (JPEG, PNG, WEBP, GIF)." });
      return;
    }

    if (file.size > 5 * 1024 * 1024) {
      setAvatarFeedback({ type: "error", message: "Image size must be less than 5MB." });
      return;
    }

    setIsUploadingAvatar(true);
    setAvatarFeedback(null);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        setAvatarFeedback({ type: "error", message: "Please sign in to update your profile photo." });
        return;
      }

      let newAvatarUrl: string | null = null;

      // Strategy 1: Upload via backend endpoint (bypasses browser client RLS issues)
      try {
        const formData = new FormData();
        formData.append("avatar", file);

        const uploadUrl = apiUrl("/api/profiles/me/avatar");
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 6000);

        let res = await fetch(uploadUrl, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${session.access_token}`,
          },
          body: formData,
          signal: controller.signal,
        }).catch(() => null);
        clearTimeout(timeoutId);

        if (!res?.ok && uploadUrl !== "/api/profiles/me/avatar") {
          res = await fetch('/api/profiles/me/avatar', {
            method: "POST",
            headers: {
              Authorization: `Bearer ${session.access_token}`,
            },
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

      // Strategy 2 (Fallback): Direct Supabase storage upload
      if (!newAvatarUrl) {
        const userId = session.user.id;
        const ext = file.name.split(".").pop() || "png";
        const filePath = `${userId}/avatar.${ext}`;

        const { error: uploadError } = await supabase.storage
          .from("avatars")
          .upload(filePath, file, { upsert: true, contentType: file.type });

        if (uploadError) {
          throw new Error(uploadError.message || "Failed to upload image to storage.");
        }

        const { data: urlData } = supabase.storage
          .from("avatars")
          .getPublicUrl(filePath);

        newAvatarUrl = `${urlData.publicUrl}?t=${Date.now()}`;

        // Save to backend profiles
        const patchUrl = apiUrl("/api/profiles/me");
        await fetch(patchUrl, {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${session.access_token}`,
          },
          body: JSON.stringify({ avatar_url: newAvatarUrl }),
        }).catch(() => fetch('/api/profiles/me', {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${session.access_token}`,
          },
          body: JSON.stringify({ avatar_url: newAvatarUrl }),
        }));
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
          await supabase.auth.updateUser({
            data: { avatar_url: newAvatarUrl },
          });
        } catch (metaErr) {
          console.warn("Could not sync user auth metadata:", metaErr);
        }
        window.dispatchEvent(new Event("profile-updated"));
        setAvatarFeedback({ type: "success", message: "Profile photo updated successfully!" });
      } else {
        throw new Error("Unable to save photo. Please try again.");
      }
    } catch (err: unknown) {
      console.error("Failed to upload avatar", err);
      setAvatarFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to upload avatar. Please try again.",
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
      const { data: { session } } = await supabase.auth.getSession();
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
        res = await fetch('/api/profiles/me', {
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
          await supabase.auth.updateUser({
            data: { avatar_url: null },
          });
        } catch (metaErr) {
          console.warn("Could not sync user auth metadata:", metaErr);
        }
        window.dispatchEvent(new Event("profile-updated"));
        setAvatarFeedback({ type: "success", message: "Profile photo removed." });
      }
    } catch (err: unknown) {
      console.error("Failed to remove avatar", err);
      setAvatarFeedback({ type: "error", message: "Failed to remove photo." });
    } finally {
      setIsUploadingAvatar(false);
    }
  };

  const handleSave = async () => {
    setSaveStatus("saving");
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        setSaveStatus("error");
        setTimeout(() => setSaveStatus("idle"), 3000);
        return;
      }

      const saveUrl = apiUrl("/api/profiles/me");
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 10000);

      let res = await fetch(saveUrl, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${session.access_token}`
        },
        body: JSON.stringify({
          full_name: name,
        }),
        signal: controller.signal,
      }).catch(() => null);
      clearTimeout(timeoutId);

      if (!res?.ok && saveUrl !== "/api/profiles/me") {
        res = await fetch('/api/profiles/me', {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${session.access_token}`
          },
          body: JSON.stringify({
            full_name: name,
          })
        }).catch(() => null);
      }

      if (res && res.ok) {
        saveCachedProfile(session.user.id, {
          id: session.user.id,
          full_name: name,
          avatar_url: avatarUrl,
          email: session.user.email,
        });
        try {
          await supabase.auth.updateUser({
            data: {
              full_name: name,
            }
          });
        } catch (metaErr) {
          console.warn("Could not sync user auth metadata:", metaErr);
        }
        window.dispatchEvent(new Event("profile-updated"));
        setSaveStatus("saved");
        setTimeout(() => setSaveStatus("idle"), 2000);
      } else {
        setSaveStatus("error");
        setTimeout(() => setSaveStatus("idle"), 3000);
      }
    } catch (err) {
      console.error("Failed to save profile", err);
      setSaveStatus("error");
      setTimeout(() => setSaveStatus("idle"), 3000);
    }
  };

  const handlePasswordUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentPassword) {
      setPasswordStatus("error");
      setPasswordMessage("Please enter your current password.");
      return;
    }
    const policyError = validatePassword(newPassword);
    if (policyError) {
      setPasswordStatus("error");
      setPasswordMessage(policyError);
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordStatus("error");
      setPasswordMessage("New passwords do not match.");
      return;
    }
    if (currentPassword === newPassword) {
      setPasswordStatus("error");
      setPasswordMessage("New password must be different from your current password.");
      return;
    }

    setPasswordStatus("updating");
    setPasswordMessage("");

    try {
      // 1. Verify current password by signing in with active account email
      const { data: { user } } = await supabase.auth.getUser();
      const userEmail = user?.email || email;
      if (!userEmail) {
        throw new Error("Unable to identify current account email. Please refresh and try again.");
      }

      const { error: verifyError } = await supabase.auth.signInWithPassword({
        email: userEmail,
        password: currentPassword,
      });

      if (verifyError) {
        setPasswordStatus("error");
        setPasswordMessage("Current password is incorrect. Please try again.");
        return;
      }

      // 2. Update password
      const { error: updateError } = await supabase.auth.updateUser({
        password: newPassword,
      });

      if (updateError) {
        setPasswordStatus("error");
        setPasswordMessage(updateError.message || "Failed to update password.");
        return;
      }

      setPasswordStatus("saved");
      setPasswordMessage("Password successfully updated.");
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setIsPasswordAutofillLocked(true);
      setTimeout(() => {
        setPasswordStatus("idle");
        setPasswordMessage("");
      }, 3500);
    } catch (err: unknown) {
      setPasswordStatus("error");
      setPasswordMessage(err instanceof Error ? err.message : "Failed to update password. Please try again.");
    }
  };

  const handleDeleteAccount = async () => {
    if (deleteConfirmText !== "DELETE") return;
    setIsDeletingAccount(true);
    setDeleteError("");
    try {
      const { data: { session } } = await supabase.auth.getSession();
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
      window.location.href = "/login?deleted=true";
    } catch (err: unknown) {
      setDeleteError(err instanceof Error ? err.message : "Failed to delete account. Please try again.");
      setIsDeletingAccount(false);
    }
  };

  return (
    <div className="flex-1 min-h-0 w-full overflow-y-auto overscroll-contain custom-scrollbar">
      <Suspense fallback={null}>
        <SettingsTabQuerySync isPlatformOwner={isPlatformOwner} onSelectTab={setActiveTab} />
      </Suspense>
      <div className="w-full max-w-4xl 2xl:max-w-5xl 3xl:max-w-6xl mx-auto space-y-4 sm:space-y-6 2xl:space-y-8 animate-fade-in pb-16 sm:pb-24 px-1 sm:px-2">
        <div>
          <h1 className="text-xl sm:text-2xl 2xl:text-3xl font-bold text-foreground">Settings</h1>
          <p className="text-muted-foreground text-xs sm:text-sm mt-1">
            Manage your personal profile, security credentials, workspace AI defaults, and team access.
          </p>
        </div>

        <Tabs
          value={activeTab}
          onValueChange={(value) => setActiveTab(value as SettingsTabKey)}
          className="space-y-4 sm:space-y-6"
        >
          <TabsList className="w-full sm:w-fit flex-wrap h-auto">
            <TabsTrigger value="profile" className="flex-1 sm:flex-initial">
              <User className="w-4 h-4" />
              My Profile &amp; Security
            </TabsTrigger>
            <TabsTrigger value="workspace" className="flex-1 sm:flex-initial">
              <Building2 className="w-4 h-4" />
              Workspace, AI Defaults &amp; Team
            </TabsTrigger>
            {isPlatformOwner && (
              <>
                <TabsTrigger value="runtime" className="flex-1 sm:flex-initial">
                  <Cpu className="w-4 h-4" />
                  Runtime &amp; Queue
                </TabsTrigger>
                <TabsTrigger value="backups" className="flex-1 sm:flex-initial">
                  <Cloud className="w-4 h-4" />
                  Cloud Backups
                </TabsTrigger>
              </>
            )}
          </TabsList>

          <TabsContent value="profile" className="space-y-4 sm:space-y-6">
        {/* Section 1: Personal Information */}
        <Card className="bg-card border border-border shadow-sm rounded-2xl overflow-hidden">
          <CardHeader className="border-b border-border px-4 py-3.5 sm:px-6 sm:py-4">
            <CardTitle className="flex items-center gap-2 text-foreground font-semibold text-base sm:text-lg">
              <User className="w-4 h-4 sm:w-5 sm:h-5 text-primary" />
              Personal Information
            </CardTitle>
            <CardDescription className="text-muted-foreground text-xs sm:text-sm">
              Update your photo and display name.
            </CardDescription>
          </CardHeader>
          <CardContent className="p-4 sm:p-6 space-y-5 sm:space-y-6">
            <div className="flex flex-col sm:flex-row items-center gap-6 pb-6 border-b border-border">
              <div className="relative group shrink-0">
                <button
                  type="button"
                  onClick={() => setIsPreviewOpen(true)}
                  className="relative block rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 transition-transform active:scale-95 cursor-pointer group/avatarBtn"
                  title="Click to preview your profile photo"
                  aria-label="Click to preview your profile photo"
                >
                  <Avatar className="size-24 border-2 border-border shadow-sm ring-4 ring-card overflow-hidden group-hover/avatarBtn:ring-primary/40 transition-all duration-300">
                    <AvatarImage src={avatarUrl || undefined} alt={name || "User"} />
                    <AvatarFallback className="text-2xl font-semibold bg-accent text-accent-foreground">
                      {name ? name.charAt(0).toUpperCase() : 'U'}
                    </AvatarFallback>
                  </Avatar>

                  {/* Hover preview overlay */}
                  <div className="absolute inset-0 rounded-full bg-black/45 opacity-0 group-hover/avatarBtn:opacity-100 transition-opacity duration-200 flex flex-col items-center justify-center text-white backdrop-blur-[1.5px]">
                    <Eye className="w-5 h-5 text-white drop-shadow-sm mb-0.5" />
                    <span className="text-[10px] font-semibold tracking-wider uppercase text-white/90 drop-shadow-xs">Preview</span>
                  </div>
                </button>

                {isUploadingAvatar && (
                  <div className="absolute inset-0 flex items-center justify-center bg-background/60 rounded-full backdrop-blur-xs pointer-events-none z-10">
                    <Loader2 className="w-6 h-6 animate-spin text-primary" />
                  </div>
                )}
              </div>
              <div className="flex flex-col items-center sm:items-start gap-2">
                <div className="flex flex-wrap items-center justify-center sm:justify-start gap-3">
                  <input
                    type="file"
                    ref={fileInputRef}
                    onChange={handleAvatarUpload}
                    accept="image/*"
                    className="hidden"
                  />
                  <Button
                    variant="outline"
                    className="border-border text-foreground hover:bg-accent/50 rounded-xl cursor-pointer"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={isUploadingAvatar}
                  >
                    <Camera className="w-4 h-4 mr-2" />
                    {isUploadingAvatar ? "Uploading..." : "Change Photo"}
                  </Button>
                  <Button
                    variant="ghost"
                    className="text-muted-foreground hover:text-destructive hover:bg-destructive/10 rounded-xl cursor-pointer"
                    onClick={handleRemoveAvatar}
                    disabled={!avatarUrl || isUploadingAvatar}
                  >
                    <Trash2 className="w-4 h-4 mr-2" />
                    Remove
                  </Button>
                </div>
                {avatarFeedback && (
                  <p
                    className={`text-xs mt-0.5 font-medium ${avatarFeedback.type === "error"
                        ? "text-destructive"
                        : "text-emerald-600 dark:text-emerald-400"
                      }`}
                  >
                    {avatarFeedback.message}
                  </p>
                )}
                <p className="text-xs text-muted-foreground">
                  Click your photo to preview. Supported formats: JPG, PNG, WEBP, GIF (Max 5MB).
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {/* Username */}
              <div className="space-y-2">
                <label className="text-sm font-medium text-foreground">Username</label>
                <Input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Juan Dela Cruz"
                  className="bg-background/60 dark:bg-background/40 border-border focus-visible:ring-primary/30 focus-visible:border-primary rounded-xl h-10 transition-colors"
                />
              </div>

              {/* Email Address */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label htmlFor="settings-display-email" className="text-sm font-medium text-foreground">Email Address</label>
                  <span className="text-[11px] text-muted-foreground">Managed by auth provider</span>
                </div>
                <Input
                  id="settings-display-email"
                  name="settings_display_email"
                  type="email"
                  autoComplete="off"
                  value={email}
                  readOnly
                  className="bg-background/30 dark:bg-background/20 border-border/50 text-muted-foreground cursor-not-allowed rounded-xl h-10"
                  disabled
                />
              </div>
            </div>
          </CardContent>
          <CardFooter className="border-t border-border px-6 py-4 flex items-center justify-between bg-card/50">
            <div className="text-xs text-muted-foreground flex items-center gap-2">
              {saveStatus === "saved" && <span className="text-emerald-500 font-medium">Personal information saved successfully</span>}
              {saveStatus === "error" && <span className="text-destructive font-medium">Failed to save changes</span>}
              {saveStatus === "idle" && <span>Save updates made to your display name.</span>}
            </div>
            <Button onClick={handleSave} disabled={saveStatus === "saving"} className="bg-primary hover:bg-primary/90 text-primary-foreground h-10 px-5 rounded-xl shadow-xs hover:shadow-sm transition-all active:scale-95 cursor-pointer">
              {saveStatus === "saving" ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Save className="w-4 h-4 mr-2" />}
              Save Changes
            </Button>
          </CardFooter>
        </Card>

        {/* Section 2: Change Password */}
        <Card className="bg-card border border-border shadow-sm rounded-2xl overflow-hidden">
          <CardHeader className="border-b border-border px-6 py-5">
            <CardTitle className="flex items-center gap-2 text-foreground font-semibold">
              <Shield className="w-5 h-5 text-primary" />
              Change Password
            </CardTitle>
            <CardDescription className="text-muted-foreground">
              Update your account password. For security, please enter your current password to authorize changes.
            </CardDescription>
          </CardHeader>
          <CardContent className="p-6">
            <form onSubmit={handlePasswordUpdate} autoComplete="off" className="space-y-4 max-w-xl">
              {/* Offscreen decoy inputs to trap browser password managers from auto-populating */}
              <div
                className="sr-only opacity-0 absolute -top-[9999px] -left-[9999px] h-0 w-0 pointer-events-none"
                aria-hidden="true"
                tabIndex={-1}
              >
                <input
                  type="text"
                  name="prevent_autofill_username"
                  tabIndex={-1}
                  autoComplete="username"
                  defaultValue=""
                />
                <input
                  type="password"
                  name="prevent_autofill_password"
                  tabIndex={-1}
                  autoComplete="current-password"
                  defaultValue=""
                />
              </div>

              {/* Current Password */}
              <div className="space-y-1.5">
                <label htmlFor="settings-current-password" className="text-xs font-medium text-foreground">Current Password</label>
                <div className="relative">
                  <Input
                    id="settings-current-password"
                    name="current_password_secure"
                    type={showCurrentPassword ? "text" : "password"}
                    value={currentPassword}
                    readOnly={isPasswordAutofillLocked}
                    autoComplete="one-time-code"
                    onFocus={unlockPasswordAutofill}
                    onMouseDown={unlockPasswordAutofill}
                    onTouchStart={unlockPasswordAutofill}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    placeholder="Enter your current password"
                    required
                    disabled={passwordStatus === "updating"}
                    className="pr-10 bg-background/60 dark:bg-background/40 border-border focus-visible:ring-primary/30 focus-visible:border-primary rounded-xl h-10 transition-colors"
                  />
                  <button
                    type="button"
                    onClick={() => setShowCurrentPassword(!showCurrentPassword)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground p-1 transition-colors"
                    tabIndex={-1}
                    aria-label={showCurrentPassword ? "Hide current password" : "Show current password"}
                  >
                    {showCurrentPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {/* New Password & Confirm */}
              {(() => {
                const isConfirmTyped = confirmPassword.length > 0;
                const isPasswordMatch = isConfirmTyped && newPassword.length > 0 && newPassword === confirmPassword;
                const isPasswordMismatch = isConfirmTyped && newPassword !== confirmPassword;

                return (
                  <>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="space-y-1.5">
                        <label htmlFor="settings-new-password" className="text-xs font-medium text-foreground">New Password</label>
                        <div className="relative">
                          <Input
                            id="settings-new-password"
                            name="new_password_secure"
                            type={showNewPassword ? "text" : "password"}
                            value={newPassword}
                            readOnly={isPasswordAutofillLocked}
                            autoComplete="new-password"
                            onChange={(e) => {
                              setNewPassword(e.target.value);
                              if (passwordStatus === "error") {
                                setPasswordStatus("idle");
                                setPasswordMessage("");
                              }
                            }}
                            onFocus={(e) => {
                              unlockPasswordAutofill(e);
                              setIsNewPasswordFocused(true);
                            }}
                            onMouseDown={unlockPasswordAutofill}
                            onTouchStart={unlockPasswordAutofill}
                            onBlur={(e) => {
                              if (!e.currentTarget.parentElement?.contains(e.relatedTarget as Node)) {
                                setIsNewPasswordFocused(false);
                              }
                            }}
                            placeholder="Create a strong password"
                            required
                            disabled={passwordStatus === "updating"}
                            aria-describedby={isNewPasswordFocused || newPassword.length > 0 ? "settings-password-requirements" : undefined}
                            className="pr-10 bg-background/60 dark:bg-background/40 border-border focus-visible:ring-primary/30 focus-visible:border-primary rounded-xl h-10 transition-colors"
                          />
                          <button
                            type="button"
                            onClick={() => setShowNewPassword(!showNewPassword)}
                            className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground p-1 transition-colors"
                            tabIndex={-1}
                            aria-label={showNewPassword ? "Hide new password" : "Show new password"}
                          >
                            {showNewPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                          </button>
                        </div>
                      </div>
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between">
                          <label htmlFor="settings-confirm-password" className="text-xs font-medium text-foreground">Confirm New Password</label>
                          {isPasswordMatch && (
                            <span className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium flex items-center gap-1 animate-fade-in">
                              <CheckCircle2 className="w-3 h-3" />
                              Passwords match
                            </span>
                          )}
                          {isPasswordMismatch && (
                            <span className="text-[11px] text-destructive font-medium flex items-center gap-1 animate-fade-in">
                              <AlertCircle className="w-3 h-3" />
                              Passwords do not match
                            </span>
                          )}
                        </div>
                        <div className="relative">
                          <Input
                            id="settings-confirm-password"
                            name="confirm_password_secure"
                            type={showConfirmPassword ? "text" : "password"}
                            value={confirmPassword}
                            readOnly={isPasswordAutofillLocked}
                            autoComplete="new-password"
                            onFocus={unlockPasswordAutofill}
                            onMouseDown={unlockPasswordAutofill}
                            onTouchStart={unlockPasswordAutofill}
                            onChange={(e) => {
                              setConfirmPassword(e.target.value);
                              if (passwordStatus === "error") {
                                setPasswordStatus("idle");
                                setPasswordMessage("");
                              }
                            }}
                            placeholder="Confirm new password"
                            required
                            disabled={passwordStatus === "updating"}
                            className={`pr-10 bg-background/60 dark:bg-background/40 transition-colors rounded-xl h-10 ${
                              isPasswordMatch
                                ? "border-emerald-500/60 focus-visible:ring-emerald-500/30 focus-visible:border-emerald-500"
                                : isPasswordMismatch
                                  ? "border-destructive/60 focus-visible:ring-destructive/30 focus-visible:border-destructive"
                                  : "border-border focus-visible:ring-primary/30 focus-visible:border-primary"
                            }`}
                          />
                          <button
                            type="button"
                            onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                            className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground p-1 transition-colors"
                            tabIndex={-1}
                            aria-label={showConfirmPassword ? "Hide confirm password" : "Show confirm password"}
                          >
                            {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                          </button>
                        </div>
                      </div>
                    </div>

                    <PasswordChecklist
                      id="settings-password-requirements"
                      password={newPassword}
                      visible={isNewPasswordFocused || newPassword.length > 0}
                    />

                    {passwordMessage && (
                      <div className={`text-xs font-medium ${passwordStatus === "saved" ? "text-emerald-500" : "text-destructive"}`}>
                        {passwordMessage}
                      </div>
                    )}

                    <Button
                      type="submit"
                      disabled={passwordStatus === "updating" || !currentPassword || !newPassword || !confirmPassword || isPasswordMismatch}
                      variant="outline"
                      className="text-primary border-primary/30 hover:bg-primary/10 rounded-xl cursor-pointer"
                    >
                      {passwordStatus === "updating" ? (
                        <>
                          <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                          Verifying &amp; Updating...
                        </>
                      ) : (
                        <>
                          <KeyRound className="w-4 h-4 mr-2" />
                          Update Password
                        </>
                      )}
                    </Button>
                  </>
                );
              })()}
            </form>
          </CardContent>
        </Card>

        {/* Section 3: Danger Zone / Delete Account */}
        <div className="bg-destructive/[0.04] border border-destructive/25 shadow-xs rounded-2xl p-6 sm:p-7 mb-10 sm:mb-14">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-5">
            <div className="flex items-start sm:items-center gap-3.5 min-w-0">
              <AlertTriangle className="w-5 h-5 text-destructive shrink-0 mt-0.5 sm:mt-0" aria-hidden="true" />
              <div className="min-w-0 space-y-0.5">
                <div className="flex items-center gap-2">
                  <span className="text-xs sm:text-sm font-semibold text-destructive">Danger Zone</span>
                  <span className="text-[11px] text-muted-foreground">•</span>
                  <span className="text-xs sm:text-sm font-medium text-foreground">Delete Account</span>
                </div>
                <p className="text-xs text-muted-foreground leading-relaxed">
                  Permanently delete your account, solo workspaces, and profile credentials. Sole owners of shared workspaces must transfer ownership first.
                </p>
              </div>
            </div>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => {
                setDeleteConfirmText("");
                setDeleteError("");
                setIsDeleteDialogOpen(true);
              }}
              className="rounded-xl h-10 px-5 text-xs font-semibold shrink-0 cursor-pointer shadow-xs active:scale-95 transition-all self-start sm:self-center"
            >
              <Trash2 className="w-3.5 h-3.5 mr-1.5" />
              Delete Account
            </Button>
          </div>
        </div>

        {/* Delete Account Confirmation Modal */}
        <Dialog open={isDeleteDialogOpen} onOpenChange={setIsDeleteDialogOpen}>
          <DialogContent className="sm:max-w-md p-0 overflow-hidden bg-card border-border shadow-2xl rounded-2xl">
            <DialogHeader className="p-5 pb-4 border-b border-border/60">
              <div className="flex items-center gap-3">
                <AlertTriangle className="w-5 h-5 text-destructive shrink-0" />
                <div>
                  <DialogTitle className="text-base font-semibold text-destructive">Delete Account Confirmation</DialogTitle>
                  <DialogDescription className="text-xs text-muted-foreground mt-0.5">
                    This action is permanent and cannot be undone
                  </DialogDescription>
                </div>
              </div>
            </DialogHeader>

            <div className="p-5 sm:p-6 space-y-4">
              <p className="text-xs sm:text-sm text-muted-foreground leading-relaxed">
                You are about to permanently delete the account registered to <strong className="text-foreground">{email}</strong>. All solo workspaces, knowledge bases, uploaded documents, and profile credentials will be permanently purged. If you are the sole owner of a shared workspace, transfer ownership in the <strong>Workspace, AI Defaults &amp; Team</strong> tab first.
              </p>

              <div className="space-y-2 bg-destructive/10 p-4 rounded-xl text-destructive text-xs">
                <p className="font-semibold">To confirm, please type <span className="underline font-mono">DELETE</span> below:</p>
                <Input
                  type="text"
                  value={deleteConfirmText}
                  onChange={(e) => setDeleteConfirmText(e.target.value)}
                  placeholder="Type DELETE to confirm"
                  className="h-10 text-xs sm:text-sm bg-background border-destructive/30 focus-visible:ring-destructive/30 rounded-xl text-foreground mt-2 font-mono"
                />
              </div>

              {deleteError && (
                <div className="text-xs text-destructive font-medium">
                  {deleteError}
                </div>
              )}
            </div>

            <div className="m-0 p-4 sm:p-5 bg-muted/30 border-t border-border flex items-center justify-end gap-3 rounded-b-2xl">
              <Button
                variant="ghost"
                size="sm"
                className="rounded-xl text-xs h-9 cursor-pointer"
                onClick={() => setIsDeleteDialogOpen(false)}
                disabled={isDeletingAccount}
              >
                Cancel
              </Button>
              <Button
                variant="destructive"
                size="sm"
                className="rounded-xl text-xs h-9 px-4 font-semibold cursor-pointer"
                disabled={deleteConfirmText !== "DELETE" || isDeletingAccount}
                onClick={handleDeleteAccount}
              >
                {isDeletingAccount ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                    Deleting Account...
                  </>
                ) : (
                  <>
                    <Trash2 className="w-3.5 h-3.5 mr-1.5" />
                    Permanently Delete
                  </>
                )}
              </Button>
            </div>
          </DialogContent>
        </Dialog>

        {/* Profile Picture Pop-Up Preview Modal */}
        <Dialog open={isPreviewOpen} onOpenChange={setIsPreviewOpen}>
          <DialogContent className="sm:max-w-md p-0 gap-0 overflow-hidden bg-card/95 backdrop-blur-xl border-border shadow-2xl rounded-2xl">
            <DialogHeader className="p-5 pb-4 border-b border-border/60">
              <div className="flex items-center gap-3">
                <User className="w-5 h-5 text-primary shrink-0" />
                <div>
                  <DialogTitle className="text-base font-semibold text-foreground">Profile Picture Preview</DialogTitle>
                  <DialogDescription className="text-xs text-muted-foreground mt-0.5">
                    Preview how your avatar appears across VectraForge
                  </DialogDescription>
                </div>
              </div>
            </DialogHeader>

            <div className="p-6 sm:p-8 flex flex-col items-center justify-center bg-muted/20 relative">
              {/* Ambient backdrop glow */}
              <div className="absolute w-48 h-48 rounded-full bg-primary/15 blur-3xl pointer-events-none" />

              {/* Elevated circular avatar preview matching application-wide geometry */}
              <div className="relative group/modalAvatar w-52 h-52 sm:w-60 sm:h-60 rounded-full overflow-hidden ring-4 ring-primary/20 shadow-2xl bg-background flex items-center justify-center transition-all duration-300 group-hover/modalAvatar:ring-primary/40">
                {avatarUrl ? (
                  <img
                    src={normalizeAvatarSrc(avatarUrl) || (userId ? `/api/profiles/avatar/${userId}` : undefined)}
                    alt={name || "Profile Picture"}
                    className="w-full h-full object-cover transition-transform duration-500 group-hover/modalAvatar:scale-105"
                    onError={(e) => {
                      if (userId && !e.currentTarget.src.includes('/api/profiles/avatar')) {
                        e.currentTarget.src = `/api/profiles/avatar/${userId}`;
                      }
                    }}
                  />
                ) : (
                  <div className="flex flex-col items-center justify-center text-center p-6 space-y-2">
                    <div className="w-20 h-20 rounded-full bg-primary/10 text-primary flex items-center justify-center text-3xl font-bold shadow-sm">
                      {name ? name.charAt(0).toUpperCase() : 'U'}
                    </div>
                    <p className="text-xs text-muted-foreground">No custom photo</p>
                  </div>
                )}
              </div>

              <div className="mt-5 text-center space-y-1">
                <h3 className="text-base font-bold text-foreground">{name || "VectraForge User"}</h3>
                {email && (
                  <div className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs text-muted-foreground bg-muted/60">
                    {email}
                  </div>
                )}
              </div>
            </div>

            {/* Action bar without redundant close button */}
            <div className="p-4 sm:p-5 bg-muted/30 border-t border-border flex items-center justify-center gap-3 w-full">
              {avatarUrl ? (
                <>
                  <Button
                    variant="ghost"
                    className="h-10 sm:h-11 px-4 rounded-xl text-xs sm:text-sm font-medium text-destructive hover:text-destructive hover:bg-destructive/10 cursor-pointer flex-1"
                    onClick={async () => {
                      await handleRemoveAvatar();
                      setIsPreviewOpen(false);
                    }}
                    disabled={isUploadingAvatar}
                  >
                    <Trash2 className="w-4 h-4 mr-1.5" />
                    Remove Photo
                  </Button>
                  <Button
                    variant="default"
                    className="h-10 sm:h-11 px-4 rounded-xl text-xs sm:text-sm font-semibold cursor-pointer shadow-sm bg-primary text-primary-foreground hover:bg-primary/90 flex-1"
                    onClick={() => {
                      fileInputRef.current?.click();
                      setIsPreviewOpen(false);
                    }}
                    disabled={isUploadingAvatar}
                  >
                    <Camera className="w-4 h-4 mr-1.5" />
                    Change Photo
                  </Button>
                </>
              ) : (
                <Button
                  variant="default"
                  className="h-10 sm:h-11 px-6 rounded-xl text-xs sm:text-sm font-semibold cursor-pointer shadow-sm bg-primary text-primary-foreground hover:bg-primary/90 w-full max-w-xs"
                  onClick={() => {
                    fileInputRef.current?.click();
                    setIsPreviewOpen(false);
                  }}
                  disabled={isUploadingAvatar}
                >
                  <Camera className="w-4 h-4 mr-2" />
                  Change Photo
                </Button>
              )}
            </div>
          </DialogContent>
        </Dialog>
          </TabsContent>

          <TabsContent value="workspace">
            <WorkspaceSettingsTab />
          </TabsContent>

          {isPlatformOwner && (
            <>
              <TabsContent value="runtime">
                <RuntimeQueueSettingsTab />
              </TabsContent>
              <TabsContent value="backups">
                <CloudBackupsTab />
              </TabsContent>
            </>
          )}
        </Tabs>
      </div>
    </div>
  );
}
