"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  BellRing,
  Building2,
  Cpu,
  Database,
  FileClock,
  FlaskConical,
  KeyRound,
  Layers,
  LayoutDashboard,
  ListTree,
  LogOut,
  MessageSquare,
  Settings,
  Users,
  Workflow,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useAuth } from "@/context/auth-context";
import { useChatStatus } from "@/context/chat-context";
import { useWorkspacePresence } from "@/hooks/use-workspace-presence";
import { formatJobSidebarBadge, getMemberInitials } from "@/lib/team-ops";
import { cn } from "@/lib/utils";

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
    title: "Content & Freshness",
    href: "/documents",
    icon: FileClock,
  },
  {
    title: "RAG Playground",
    href: "/playground",
    icon: MessageSquare,
  },
  {
    title: "Pipelines & Jobs",
    href: "/jobs",
    icon: Workflow,
  },
  {
    title: "Query Traces",
    href: "/traces",
    icon: ListTree,
  },
  {
    title: "Evaluations",
    href: "/evaluations",
    icon: FlaskConical,
  },
  {
    title: "Blueprints",
    href: "/templates",
    icon: Layers,
  },
  {
    title: "Alerts & Webhooks",
    href: "/alerts",
    icon: BellRing,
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
    title: "Workspace",
    href: "/workspace",
    icon: Building2,
  },
];

export function SidebarNav({
  className,
  onNavigate,
}: {
  className?: string;
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const { signOut } = useAuth();
  const { isTyping } = useChatStatus();
  const { onlineCount, onlineMembers, jobsSummary } = useWorkspacePresence();
  const jobBadge = formatJobSidebarBadge(jobsSummary);

  const handleLogout = async () => {
    try {
      await signOut();
    } finally {
      router.replace("/login");
    }
  };

  return (
    <div className={cn("flex flex-col h-full min-h-0", className)}>
      <div className="py-3 px-2 sm:px-2.5 xl:py-4 xl:px-3 flex flex-col grow overflow-y-auto custom-scrollbar">
        <nav aria-label="Primary navigation" className="flex flex-col gap-1">
          {sidebarNavItems.map((item) => {
            const isActive =
              pathname === item.href ||
              pathname.startsWith(item.href + "/") ||
              (item.href === "/playground" && pathname === "/chat");
            const isChatRunning = item.href === "/playground" && isTyping;
            const showJobBadge = item.href === "/jobs" && jobBadge !== null;

            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={onNavigate}
                aria-current={isActive ? "page" : undefined}
                className={cn(
                  "flex items-center gap-2.5 xl:gap-3 px-3 py-2 xl:px-3.5 xl:py-2.5 rounded-xl transition-colors duration-200 group focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:outline-none text-[13px] sm:text-[13.5px] xl:text-sm 2xl:text-[15px] leading-snug",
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
                      <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-primary" />
                    </span>
                    Active
                  </span>
                )}
                {showJobBadge && jobBadge && (
                  <span
                    className={cn(
                      "text-[10px] font-semibold px-2 py-0.5 rounded-full border shrink-0 tabular-nums",
                      jobBadge.tone === "active"
                        ? "bg-gold-soft text-primary border-primary/25"
                        : "bg-destructive/10 text-destructive border-destructive/30"
                    )}
                  >
                    {jobBadge.label}
                  </span>
                )}
                {isActive && !isChatRunning && !showJobBadge && (
                  <div className="ml-auto w-1 h-3.5 xl:h-4 2xl:h-4.5 bg-primary rounded-full shrink-0" />
                )}
              </Link>
            );
          })}
        </nav>
      </div>

      <div className="p-2 sm:p-2.5 xl:p-3 border-t border-border flex flex-col gap-0.5">
        <DropdownMenu>
          <DropdownMenuTrigger
            className="w-full flex items-center gap-2.5 xl:gap-3 px-3 py-2 xl:px-3.5 xl:py-2 rounded-xl text-muted-foreground hover:bg-accent/40 hover:text-foreground transition-colors duration-200 focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:outline-none cursor-pointer text-left text-[13px] sm:text-[13.5px] xl:text-sm font-medium leading-snug"
            aria-label="Online Team members"
          >
            <span className="relative flex h-2.5 w-2.5 shrink-0 items-center justify-center">
              <span
                className={cn(
                  "h-2 w-2 rounded-full",
                  onlineCount > 0 ? "bg-green" : "bg-muted-foreground/40"
                )}
              />
            </span>
            <span className="flex-1 truncate">Online Team</span>
            <span className="text-[11px] font-semibold tabular-nums px-1.5 py-0.5 rounded-md bg-muted text-foreground border border-border/60 shrink-0">
              {onlineCount}
            </span>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            side="top"
            align="start"
            sideOffset={8}
            className="w-64 p-2 rounded-xl border border-border bg-popover text-popover-foreground shadow-lg"
          >
            <div className="flex items-center justify-between px-2 py-1 text-xs font-semibold text-foreground">
              <span className="flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
                Online in Workspace
              </span>
              <Badge variant="outline" className="text-[10px] tabular-nums">
                {onlineCount} online
              </Badge>
            </div>
            <DropdownMenuSeparator className="my-1.5" />
            {onlineMembers.length === 0 ? (
              <p className="px-2 py-3 text-xs text-muted-foreground text-center">
                No active teammates detected yet.
              </p>
            ) : (
              <div className="max-h-56 overflow-y-auto space-y-1">
                {onlineMembers.map((member) => (
                  <div
                    key={member.user_id}
                    className="flex items-center gap-2.5 px-2 py-1.5 rounded-lg hover:bg-accent/40"
                  >
                    <div className="w-7 h-7 rounded-full bg-gold-soft border border-primary/20 text-primary text-[11px] font-semibold flex items-center justify-center shrink-0">
                      {getMemberInitials(member.full_name)}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-medium text-foreground truncate">
                          {member.full_name}
                        </span>
                        {member.is_current_user && (
                          <span className="text-[10px] text-primary font-medium">(You)</span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 mt-0.5">
                        <span className="text-[10px] text-muted-foreground truncate">
                          {member.current_view}
                        </span>
                        <span className="text-[10px] text-muted-foreground/50">·</span>
                        <span className="text-[10px] uppercase tracking-wide text-muted-foreground font-medium">
                          {member.role}
                        </span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </DropdownMenuContent>
        </DropdownMenu>

        <Link
          href="/settings"
          onClick={onNavigate}
          aria-current={pathname === "/settings" ? "page" : undefined}
          className={cn(
            "flex items-center gap-2.5 xl:gap-3 px-3 py-2 xl:px-3.5 xl:py-2.5 rounded-xl transition-colors duration-200 group focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:outline-none text-[13px] sm:text-[13.5px] xl:text-sm 2xl:text-[15px] leading-snug",
            pathname === "/settings"
              ? "bg-accent/80 text-primary font-semibold shadow-2xs"
              : "text-muted-foreground hover:bg-accent/40 hover:text-foreground font-medium"
          )}
        >
          <Settings
            strokeWidth={1.75}
            className={cn(
              "w-4 h-4 xl:w-4.5 xl:h-4.5 2xl:w-5 2xl:h-5 shrink-0 transition-colors",
              pathname === "/settings"
                ? "text-primary"
                : "text-muted-foreground group-hover:text-foreground"
            )}
            aria-hidden="true"
          />
          <span className="truncate">Settings</span>
        </Link>
        <button
          type="button"
          onClick={handleLogout}
          className="w-full flex items-center gap-2.5 xl:gap-3 px-3 py-2 xl:px-3.5 xl:py-2.5 rounded-xl text-muted-foreground hover:bg-destructive/10 hover:text-destructive transition-colors duration-200 focus-visible:ring-2 focus-visible:ring-destructive focus-visible:ring-offset-2 focus-visible:outline-none cursor-pointer text-left text-[13px] sm:text-[13.5px] xl:text-sm 2xl:text-[15px] font-medium leading-snug group"
        >
          <LogOut
            strokeWidth={1.75}
            className="w-4 h-4 xl:w-4.5 xl:h-4.5 2xl:w-5 2xl:h-5 text-muted-foreground group-hover:text-destructive shrink-0 transition-colors"
            aria-hidden="true"
          />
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
