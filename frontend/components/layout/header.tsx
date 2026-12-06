"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Menu, Settings, LogOut } from "lucide-react";
import { VectraForgeLogo } from "@/components/icons";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTrigger } from "@/components/ui/sheet";
import { SidebarNav } from "@/components/layout/sidebar";
import { WorkspaceSwitcher } from "@/components/layout/workspace-switcher";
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

      // Instant hydration from client device cache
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

      // Background SWR revalidation with fast direct route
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
          console.warn("[Header] Cross-user profile response rejected:", data.id, "expected:", userId);
          return;
        }

        if (data.full_name) setUserName(data.full_name);
        const resolvedAvatar = data.avatar_url || metaAvatar;
        setAvatarUrl(resolvedAvatar);

        saveCachedProfile(userId, {
          id: userId,
          full_name: data.full_name || session.user.user_metadata?.full_name || "User",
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
    <header className="h-14 2xl:h-16 border-b border-border bg-background text-foreground flex items-center justify-between px-3.5 sm:px-4 2xl:px-6 z-10 sticky top-0 backdrop-blur-md shrink-0">
      <div className="flex items-center gap-2.5 sm:gap-3">
        <Sheet open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
          <SheetTrigger render={
            <Button variant="ghost" size="icon" className="lg:hidden h-9 w-9 text-muted-foreground hover:text-foreground" />
          }>
            <Menu className="h-5 w-5" />
            <span className="sr-only">Toggle navigation menu</span>
          </SheetTrigger>
          <SheetContent side="left" className="w-[85vw] sm:w-72 max-w-xs p-0 flex flex-col gap-0 overflow-hidden">
            <div className="flex items-center gap-2.5 p-5 border-b border-border shrink-0">
              <VectraForgeLogo size={22} className="text-primary shrink-0" />
              <span className="font-bold text-lg tracking-wide">VectraForge</span>
            </div>
            <div className="px-3 pt-3 pb-2 border-b border-border/60 shrink-0">
              <WorkspaceSwitcher compact onNavigate={() => setMobileNavOpen(false)} />
            </div>
            <SidebarNav className="flex-1 min-h-0" onNavigate={() => setMobileNavOpen(false)} />
          </SheetContent>
        </Sheet>
        <Link href="/dashboard" className="font-bold text-base sm:text-lg tracking-wide flex items-center gap-2 focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:outline-none rounded-md shrink-0">
          <VectraForgeLogo size={22} className="text-primary shrink-0" />
          <span>VectraForge</span>
        </Link>
        <div className="hidden sm:block w-px h-5 bg-border mx-0.5" />
        <div className="hidden sm:block">
          <WorkspaceSwitcher />
        </div>
      </div>

      <div className="flex items-center gap-2 sm:gap-3">
        <ThemeToggle />
        
        <div className="w-px h-6 bg-border mx-1"></div>

        <DropdownMenu>
          <DropdownMenuTrigger className="relative h-9 w-9 rounded-full ml-1 outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 transition-transform active:scale-95 cursor-pointer">
            <Avatar className="h-9 w-9 border border-border shadow-xs">
              <AvatarImage src={avatarUrl || undefined} alt={userName} className="object-cover" />
              <AvatarFallback className="bg-primary/10 text-primary font-semibold text-xs">
                {initials}
              </AvatarFallback>
            </Avatar>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-60 sm:w-64 max-w-[90vw] p-2" align="end">
            <div className="px-2 py-2">
              <p className="text-sm font-semibold leading-none text-foreground truncate">{userName}</p>
              {userEmail && (
                <p className="text-xs text-muted-foreground truncate mt-1">{userEmail}</p>
              )}
            </div>
            <DropdownMenuSeparator className="my-1" />
            <DropdownMenuItem
              onClick={() => router.push("/settings")}
              className="cursor-pointer"
            >
              <Settings className="w-4 h-4 mr-2" />
              Profile &amp; Settings
            </DropdownMenuItem>
            <DropdownMenuItem onClick={handleLogout} className="text-destructive focus:text-destructive focus:bg-destructive/10 cursor-pointer">
              <LogOut className="w-4 h-4 mr-2" />
              Log out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}
