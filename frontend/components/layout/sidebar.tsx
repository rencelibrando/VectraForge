"use client";

import { useEffect, useState } from "react";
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
  Server,
  Settings,
  Users,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useAuth } from "@/context/auth-context";
import { useChatStatus } from "@/context/chat-context";
import { useWorkspace } from "@/context/workspace-context";
import { useWorkspacePresence } from "@/hooks/use-workspace-presence";
import { apiFetch } from "@/lib/api-client";
import { formatJobSidebarBadge, getMemberInitials } from "@/lib/team-ops";
import { cn } from "@/lib/utils";

interface SidebarNavItem {
  title: string;
  href: string;
  icon: LucideIcon;
  ownerOnly?: boolean;
}

interface SidebarNavGroup {
  label: string;
  items: SidebarNavItem[];
}

const NAV_GROUPS: SidebarNavGroup[] = [
  {
    label: "Workspace",
    items: [
      { title: "Dashboard", href: "/dashboard", icon: LayoutDashboard },
      { title: "RAG Playground", href: "/playground", icon: MessageSquare },
    ],
  },
  {
    label: "Knowledge",
    items: [
      { title: "Knowledge Bases", href: "/knowledge-bases", icon: Database },
      { title: "Content & Freshness", href: "/documents", icon: FileClock },
      { title: "Pipelines & Jobs", href: "/jobs", icon: Workflow },
      { title: "Blueprints", href: "/templates", icon: Layers },
    ],
  },
  {
    label: "Observability",
    items: [
      { title: "Query Traces", href: "/traces", icon: ListTree },
      { title: "Evaluations", href: "/evaluations", icon: FlaskConical },
      { title: "Alerts & Webhooks", href: "/alerts", icon: BellRing },
    ],
  },
  {
    label: "Platform",
    items: [
      { title: "Models & APIs", href: "/models", icon: Cpu },
      { title: "API Keys", href: "/api-keys", icon: KeyRound },
      { title: "Workspace", href: "/workspace", icon: Building2 },
      {
        title: "Runtime & Backups",
        href: "/runtime",
        icon: Server,
        ownerOnly: true,
      },
    ],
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
  const { activeWorkspaceId, isOwner } = useWorkspace();
  const { onlineCount, onlineMembers, jobsSummary } = useWorkspacePresence();
  const [isPlatformOwner, setIsPlatformOwner] = useState(false);

  useEffect(() => {
    if (isOwner || !activeWorkspaceId) {
      return;
    }
    let cancelled = false;

    async function checkPlatformOwner() {
      try {
        const res = await apiFetch<{ is_platform_owner: boolean }>("/api/admin/me", {
          workspaceId: activeWorkspaceId,
        });
        if (!cancelled) {
          setIsPlatformOwner(Boolean(res?.is_platform_owner));
        }
      } catch {
        if (!cancelled) {
          setIsPlatformOwner(false);
        }
      }
    }

    void checkPlatformOwner();
    return () => {
      cancelled = true;
    };
  }, [activeWorkspaceId, isOwner]);

  const canManageRuntime = isOwner || isPlatformOwner;
  const jobBadge = formatJobSidebarBadge(jobsSummary);

  const handleLogout = async () => {
    try {
      await signOut();
    } finally {
      router.replace("/login");
    }
  };

  return (
    <div className={cn("flex h-full min-h-0 flex-col", className)}>
      <div className="custom-scrollbar flex grow flex-col overflow-y-auto px-2.5 py-3">
        <nav aria-label="Primary navigation" className="flex flex-col gap-4">
          {NAV_GROUPS.map((group) => (
            <div key={group.label} className="space-y-0.5">
              <div className="px-2 pb-1 text-[11px] font-medium tracking-wide text-muted-foreground/80">
                {group.label}
              </div>
              {group.items
                .filter((item) => !item.ownerOnly || canManageRuntime)
                .map((item) => {
                const isActive =
                  pathname === item.href ||
                  pathname.startsWith(item.href + "/") ||
                  (item.href === "/playground" && pathname === "/chat");
                const isChatRunning = item.href === "/playground" && isTyping;
                const showJobBadge =
                  item.href === "/jobs" && jobBadge !== null;

                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={onNavigate}
                    aria-current={isActive ? "page" : undefined}
                    className={cn(
                      "group flex h-8 items-center gap-2 rounded-md px-2 text-[13px] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                      isActive
                        ? "bg-muted font-medium text-foreground"
                        : "font-normal text-muted-foreground hover:bg-muted/50 hover:text-foreground"
                    )}
                  >
                    <item.icon
                      strokeWidth={1.75}
                      aria-hidden="true"
                      className={cn(
                        "size-4 shrink-0 transition-colors",
                        isActive
                          ? "text-foreground"
                          : "text-muted-foreground group-hover:text-foreground"
                      )}
                    />
                    <span className="min-w-0 flex-1 truncate">
                      {item.title}
                    </span>
                    {isChatRunning ? (
                      <span className="flex shrink-0 items-center gap-1 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                        <span className="inline-flex size-1.5 rounded-full bg-primary" />
                        Live
                      </span>
                    ) : null}
                    {showJobBadge && jobBadge ? (
                      <span
                        className={cn(
                          "shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium tabular-nums",
                          jobBadge.tone === "active"
                            ? "bg-gold-soft text-gold"
                            : "bg-destructive-soft text-destructive"
                        )}
                      >
                        {jobBadge.label}
                      </span>
                    ) : null}
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>
      </div>

      <div className="flex flex-col gap-0.5 border-t border-border p-2.5">
        <Popover>
          <PopoverTrigger
            className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-[13px] font-normal text-muted-foreground transition-colors outline-none hover:bg-muted/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
            aria-label="Online Team members"
          >
            <span className="relative flex size-2 shrink-0 items-center justify-center">
              <span
                className={cn(
                  "size-2 rounded-full",
                  onlineCount > 0 ? "bg-green" : "bg-muted-foreground/40"
                )}
              />
            </span>
            <span className="flex-1 truncate">Online Team</span>
            <span className="shrink-0 rounded border border-border bg-muted/60 px-1.5 py-0.5 text-[10px] font-medium text-foreground tabular-nums">
              {onlineCount}
            </span>
          </PopoverTrigger>
          <PopoverContent side="top" align="start" sideOffset={8} className="w-64 p-3">
            <div className="flex items-center justify-between gap-2 border-b border-border pb-2">
              <PopoverTitle className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                <Users className="size-3.5 text-primary" aria-hidden="true" />
                Online in Workspace
              </PopoverTitle>
              <Badge variant="outline" className="text-[10px] tabular-nums">
                {onlineCount} online
              </Badge>
            </div>
            {onlineMembers.length === 0 ? (
              <p className="py-2 text-center text-xs text-muted-foreground">
                No active teammates detected yet.
              </p>
            ) : (
              <div className="max-h-56 divide-y divide-border overflow-y-auto">
                {onlineMembers.map((member) => (
                  <div
                    key={member.user_id}
                    className="flex items-center gap-2.5 py-2 first:pt-0.5 last:pb-0.5"
                  >
                    <div className="flex size-6.5 shrink-0 items-center justify-center rounded-full border border-border bg-muted text-[10px] font-semibold text-foreground">
                      {getMemberInitials(member.full_name)}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-medium text-foreground">
                          {member.full_name}
                        </span>
                        {member.is_current_user ? (
                          <span className="text-[10px] font-medium text-primary">
                            (You)
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-0.5 flex items-center gap-1 text-[10px] text-muted-foreground">
                        <span className="truncate">{member.current_view}</span>
                        <span>·</span>
                        <span className="font-medium uppercase">
                          {member.role}
                        </span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </PopoverContent>
        </Popover>

        <Link
          href="/settings"
          onClick={onNavigate}
          aria-current={pathname === "/settings" ? "page" : undefined}
          className={cn(
            "group flex h-8 items-center gap-2 rounded-md px-2 text-[13px] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
            pathname === "/settings"
              ? "bg-muted font-medium text-foreground"
              : "font-normal text-muted-foreground hover:bg-muted/50 hover:text-foreground"
          )}
        >
          <Settings
            strokeWidth={1.75}
            className={cn(
              "size-4 shrink-0 transition-colors",
              pathname === "/settings"
                ? "text-foreground"
                : "text-muted-foreground group-hover:text-foreground"
            )}
            aria-hidden="true"
          />
          <span className="truncate">Settings</span>
        </Link>

        <button
          type="button"
          onClick={handleLogout}
          className="group flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-[13px] font-normal text-muted-foreground transition-colors outline-none hover:bg-destructive-soft hover:text-destructive focus-visible:ring-2 focus-visible:ring-destructive/40"
        >
          <LogOut
            strokeWidth={1.75}
            className="size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-destructive"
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
    <aside className="hidden h-[calc(100dvh-3rem)] w-64 shrink-0 flex-col justify-between overscroll-contain border-r border-border bg-sidebar lg:flex">
      <SidebarNav />
    </aside>
  );
}
