"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { LogOut, Menu, Settings } from "lucide-react";
import { VectraForgeLogo } from "@/components/icons";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { SidebarNav } from "@/components/layout/sidebar";
import {
  HeaderWorkspaceSwitcher,
  MobileWorkspaceSwitcher,
} from "@/components/layout/workspace-switcher";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ThemeToggle } from "@/components/theme-toggle";
import { useAuth } from "@/context/auth-context";
import { apiUrl } from "@/lib/config";
import { getCachedProfile, saveCachedProfile } from "@/lib/auth-storage";

export function Header() {
  const router = useRouter();
  const { session, token, signOut } = useAuth();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [userName, setUserName] = useState<string>("User");
  const [userEmail, setUserEmail] = useState<string>("");
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);

  const fetchProfile = useCallback(async () => {
    try {
      if (!session) return;
      await Promise.resolve();
      const userId = session.user.id;

      setUserEmail(session.user.email || "");

      const cached = getCachedProfile(userId);
      const metaAvatar =
        session.user.user_metadata?.avatar_url ||
        session.user.user_metadata?.picture ||
        null;

      if (cached && cached.id === userId) {
        if (cached.full_name) setUserName(cached.full_name);
        if (cached.avatar_url !== undefined) {
          setAvatarUrl(cached.avatar_url || metaAvatar);
        }
      } else {
        if (session.user.user_metadata?.full_name) {
          setUserName(session.user.user_metadata.full_name);
        }
        if (metaAvatar) {
          setAvatarUrl(metaAvatar);
        }
      }

      const authToken = token || session.access_token;
      if (!authToken) return;

      const primaryUrl = apiUrl("/api/profiles/me");
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 3500);

      let res = await fetch(primaryUrl, {
        headers: {
          Authorization: `Bearer ${authToken}`,
        },
        cache: "no-store",
        signal: controller.signal,
      }).catch(() => null);
      clearTimeout(timeoutId);

      if (!res?.ok && primaryUrl !== "/api/profiles/me") {
        res = await fetch("/api/profiles/me", {
          headers: {
            Authorization: `Bearer ${authToken}`,
          },
          cache: "no-store",
        }).catch(() => null);
      }

      if (res && res.ok) {
        const data = await res.json();
        if (data && data.id && data.id !== userId) {
          console.warn(
            "[Header] Cross-user profile response rejected:",
            data.id,
            "expected:",
            userId
          );
          return;
        }

        if (data.full_name) setUserName(data.full_name);
        const resolvedAvatar = data.avatar_url || metaAvatar;
        setAvatarUrl(resolvedAvatar);

        saveCachedProfile(userId, {
          id: userId,
          full_name:
            data.full_name || session.user.user_metadata?.full_name || "User",
          avatar_url: resolvedAvatar,
          email: session.user.email,
        });
      }
    } catch (err) {
      console.error("Failed to fetch header user profile", err);
    }
  }, [session, token]);

  useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled) {
        void fetchProfile();
      }
    });

    const handleProfileUpdated = () => {
      if (session?.user?.id) {
        const cached = getCachedProfile(session.user.id);
        if (cached && cached.id === session.user.id) {
          if (cached.full_name) setUserName(cached.full_name);
          if (cached.avatar_url !== undefined) setAvatarUrl(cached.avatar_url);
        }
      }
      void fetchProfile();
    };

    window.addEventListener("profile-updated", handleProfileUpdated);

    return () => {
      cancelled = true;
      window.removeEventListener("profile-updated", handleProfileUpdated);
    };
  }, [fetchProfile, session]);

  const handleLogout = async () => {
    try {
      await signOut();
    } finally {
      router.replace("/login");
    }
  };

  const initials = userName
    ? userName
        .split(" ")
        .filter(Boolean)
        .map((n) => n[0])
        .slice(0, 2)
        .join("")
        .toUpperCase()
    : "U";

  return (
    <header className="sticky top-0 z-20 flex h-12 shrink-0 items-center justify-between border-b border-border bg-background px-3 text-foreground sm:px-4">
      <div className="flex min-w-0 items-center gap-2 sm:gap-2.5">
        <Sheet
          open={mobileNavOpen}
          onOpenChange={setMobileNavOpen}
          side="left"
        >
          <SheetTrigger
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                className="text-muted-foreground hover:text-foreground lg:hidden"
              />
            }
          >
            <Menu className="size-4" aria-hidden="true" />
            <span className="sr-only">Toggle navigation menu</span>
          </SheetTrigger>
          <SheetContent
            side="left"
            className="flex w-[85vw] max-w-xs flex-col gap-0 overflow-hidden p-0 sm:w-72"
          >
            <SheetHeader className="sr-only">
              <SheetTitle>Workspace Navigation</SheetTitle>
              <SheetDescription>
                Navigate between workspaces and platform modules.
              </SheetDescription>
            </SheetHeader>
            <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
              <VectraForgeLogo size={20} className="shrink-0 text-primary" />
              <span className="text-sm font-semibold tracking-tight text-foreground">
                VectraForge
              </span>
            </div>
            <div className="shrink-0 border-b border-border px-3 py-2.5">
              <MobileWorkspaceSwitcher
                onNavigate={() => setMobileNavOpen(false)}
              />
            </div>
            <SidebarNav
              className="min-h-0 flex-1"
              onNavigate={() => setMobileNavOpen(false)}
            />
          </SheetContent>
        </Sheet>

        <Link
          href="/dashboard"
          className="flex shrink-0 items-center gap-2 rounded-md text-sm font-semibold tracking-tight text-foreground transition-colors hover:text-foreground/90 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
        >
          <VectraForgeLogo size={20} className="shrink-0 text-primary" />
          <span>VectraForge</span>
        </Link>

        <div
          className="mx-0.5 hidden h-4 w-px bg-border sm:block"
          aria-hidden="true"
        />
        <div className="hidden min-w-0 sm:block">
          <HeaderWorkspaceSwitcher />
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
        <ThemeToggle />

        <div className="mx-0.5 h-4 w-px bg-border" aria-hidden="true" />

        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label="Account menu"
            className="relative flex size-8 cursor-pointer items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            <Avatar className="size-7.5 border border-border">
              <AvatarImage
                src={avatarUrl || undefined}
                alt={userName}
                className="object-cover"
              />
              <AvatarFallback className="bg-muted text-[11px] font-semibold text-foreground">
                {initials}
              </AvatarFallback>
            </Avatar>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-60 max-w-[90vw]" align="end">
            <div className="px-2 py-1.5">
              <p className="truncate text-xs font-semibold text-foreground">
                {userName}
              </p>
              {userEmail ? (
                <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                  {userEmail}
                </p>
              ) : null}
            </div>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => router.push("/settings")}>
              <Settings className="size-3.5" aria-hidden="true" />
              Profile &amp; Settings
            </DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onClick={handleLogout}>
              <LogOut className="size-3.5" aria-hidden="true" />
              Log out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}
