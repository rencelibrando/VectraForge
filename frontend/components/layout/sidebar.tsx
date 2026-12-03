"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  LayoutDashboard,
  Database,
  MessageSquare,
  Cpu,
  KeyRound,
  History,
  Settings,
  LogOut,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useChat } from "@/context/chat-context";
import { useAuth } from "@/context/auth-context";
import { useWorkspace } from "@/context/workspace-context";

const sidebarNavItems = [
  {
    title: "Dashboard",
    href: "/dashboard",
    icon: LayoutDashboard,
  },
  {
    title: "Knowledge Bases",
    href: "/knowledge-bases",
    icon: Database,
  },
  {
    title: "RAG Playground",
    href: "/playground",
    icon: MessageSquare,
  },
  {
    title: "Models & APIs",
    href: "/models",
    icon: Cpu,
  },
  {
    title: "API Keys",
    href: "/api-keys",
    icon: KeyRound,
  },
  {
    title: "Query History",
    href: "/history",
    icon: History,
  },
];

export function SidebarNav({ className }: { className?: string }) {
  const pathname = usePathname();
  const router = useRouter();
  const { signOut } = useAuth();
  let isTyping = false;
  try {
    const chat = useChat();
    isTyping = chat.isTyping;
  } catch {
    // Gracefully fallback when rendered outside ChatProvider
  }

  let activeWorkspaceName: string | null = null;
  let activeRole: string | null = null;
  try {
    const ws = useWorkspace();
    activeWorkspaceName = ws.activeWorkspace?.name ?? null;
    activeRole = ws.activeRole ?? null;
  } catch {
    // Gracefully fallback when rendered outside WorkspaceProvider
  }

  const handleLogout = async () => {
    try {
      await signOut();
    } finally {
      router.replace("/login");
    }
  };

  return (
    <div className={cn("flex flex-col h-full", className)}>
      <div className="py-3 px-2 sm:px-2.5 xl:py-4 xl:px-3 flex flex-col flex-grow overflow-y-auto custom-scrollbar">
        <nav className="flex flex-col gap-1">
          {sidebarNavItems.map((item) => {
            const isActive =
              pathname === item.href ||
              pathname.startsWith(item.href + "/") ||
              (item.href === "/playground" && pathname === "/chat");
            const isChatRunning = item.href === "/playground" && isTyping;

            return (
              <Link
                key={item.href}
                href={item.href}
                className={cn(
                  "flex items-center gap-2.5 xl:gap-3 px-3 py-2 xl:px-3.5 xl:py-2.5 2xl:py-2.5 rounded-xl transition-all duration-200 group focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:outline-none text-[13px] sm:text-[13.5px] xl:text-sm 2xl:text-[15px] leading-snug",
                  isActive
                    ? "bg-accent/80 text-primary font-semibold shadow-2xs"
                    : "text-muted-foreground hover:bg-accent/40 hover:text-foreground font-medium"
                )}
              >
                <item.icon
                  strokeWidth={1.75}
                  aria-hidden="true"
                  className={cn(
                    "w-4 h-4 xl:w-4.5 xl:h-4.5 2xl:w-5 2xl:h-5 shrink-0 transition-colors",
                    isActive ? "text-primary" : "text-muted-foreground group-hover:text-foreground"
                  )}
                />
                <span className="flex-1 truncate">{item.title}</span>
                {isChatRunning && (
                  <span className="flex items-center gap-1 text-[10px] font-medium text-primary bg-primary/10 px-2 py-0.5 rounded-full border border-primary/20 shrink-0">
                    <span className="relative flex h-1.5 w-1.5">
                      <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-primary"></span>
                    </span>
                    Active
                  </span>
                )}
                {isActive && !isChatRunning && (
                  <div className="ml-auto w-1 h-3.5 xl:h-4 2xl:h-4.5 bg-primary rounded-full shrink-0" />
                )}
              </Link>
            );
          })}
        </nav>
      </div>

      <div className="p-2 sm:p-2.5 xl:p-3 border-t border-border flex flex-col gap-0.5">
        {activeWorkspaceName && (
          <div className="px-3 py-2 mb-1 rounded-xl bg-muted/40 border border-border/60">
            <p className="text-[11px] font-semibold text-foreground truncate">
              {activeWorkspaceName}
            </p>
            {activeRole && (
              <p className="text-[10px] text-muted-foreground capitalize mt-0.5">
                Role: {activeRole}
              </p>
            )}
          </div>
        )}
        <Link
          href="/settings"
          className={cn(
            "flex items-center gap-2.5 xl:gap-3 px-3 py-2 xl:px-3.5 xl:py-2.5 rounded-xl transition-all duration-200 group focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:outline-none text-[13px] sm:text-[13.5px] xl:text-sm 2xl:text-[15px] leading-snug",
            pathname === "/settings"
              ? "bg-accent/80 text-primary font-semibold shadow-2xs"
              : "text-muted-foreground hover:bg-accent/40 hover:text-foreground font-medium"
          )}
        >
          <Settings strokeWidth={1.75} className={cn("w-4 h-4 xl:w-4.5 xl:h-4.5 2xl:w-5 2xl:h-5 shrink-0 transition-colors", pathname === "/settings" ? "text-primary" : "text-muted-foreground group-hover:text-foreground")} aria-hidden="true" />
          <span className="truncate">Settings</span>
        </Link>
        <button
          type="button"
          onClick={handleLogout}
          className="w-full flex items-center gap-2.5 xl:gap-3 px-3 py-2 xl:px-3.5 xl:py-2.5 rounded-xl text-muted-foreground hover:bg-destructive/10 hover:text-destructive transition-all duration-200 focus-visible:ring-2 focus-visible:ring-destructive focus-visible:ring-offset-2 focus-visible:outline-none cursor-pointer text-left text-[13px] sm:text-[13.5px] xl:text-sm 2xl:text-[15px] font-medium leading-snug group"
        >
          <LogOut strokeWidth={1.75} className="w-4 h-4 xl:w-4.5 xl:h-4.5 2xl:w-5 2xl:h-5 text-muted-foreground group-hover:text-destructive shrink-0 transition-colors" aria-hidden="true" />
          <span className="truncate">Sign Out</span>
        </button>
      </div>
    </div>
  );
}

export function Sidebar() {
  return (
    <aside className="w-56 xl:w-60 2xl:w-64 flex-shrink-0 border-r border-border bg-sidebar h-[calc(100dvh-3.5rem)] 2xl:h-[calc(100dvh-4rem)] flex flex-col justify-between hidden lg:flex transition-[width] duration-200 overscroll-contain">
      <SidebarNav />
    </aside>
  );
}
