"use client";

import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Clock, Info, ShieldAlert } from "lucide-react";
import { useWorkspace } from "@/context/workspace-context";
import { apiFetch } from "@/lib/api-client";

interface PlatformAnnouncement {
  id: string;
  title: string;
  message: string;
  severity: "info" | "warning" | "critical";
}

interface ActiveRestriction {
  id: string;
  target_type: "workspace" | "user" | "api_key";
  custom_message: string;
  restricted_until: string;
}

function formatRemaining(targetIso: string, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((new Date(targetIso).getTime() - nowMs) / 1000));
  const hours = Math.floor(diffSec / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  const secs = diffSec % 60;
  if (hours > 0) return `${hours}h ${mins}m ${secs}s`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

export function PlatformBanners() {
  const { activeWorkspaceId } = useWorkspace();
  const [announcements, setAnnouncements] = useState<PlatformAnnouncement[]>([]);
  const [restrictions, setRestrictions] = useState<ActiveRestriction[]>([]);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    let cancelled = false;

    async function load() {
      try {
        const [annRes, restRes] = await Promise.all([
          apiFetch<{ announcements: PlatformAnnouncement[] }>("/api/system/announcements").catch(
            () => ({ announcements: [] })
          ),
          apiFetch<{ restrictions: ActiveRestriction[] }>("/api/system/my-restrictions", {
            workspaceId: activeWorkspaceId,
          }).catch(() => ({ restrictions: [] })),
        ]);
        if (!cancelled) {
          setAnnouncements(annRes.announcements || []);
          setRestrictions(restRes.restrictions || []);
        }
      } catch {
        // Non-fatal UI banner fetch
      }
    }

    void load();
    const poll = setInterval(() => void load(), 30_000);
    return () => {
      cancelled = true;
      clearInterval(poll);
    };
  }, [activeWorkspaceId]);

  useEffect(() => {
    if (restrictions.length === 0) return;
    const ticker = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(ticker);
  }, [restrictions.length]);

  const activeRestrictions = useMemo(
    () => restrictions.filter((r) => new Date(r.restricted_until).getTime() > nowMs),
    [restrictions, nowMs]
  );

  if (announcements.length === 0 && activeRestrictions.length === 0) {
    return null;
  }

  return (
    <div className="flex flex-col gap-1.5 border-b border-border/60 bg-muted/30 px-4 py-2">
      {activeRestrictions.map((r) => (
        <div
          key={r.id}
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          <div className="flex items-center gap-2">
            <ShieldAlert className="size-4 shrink-0" aria-hidden="true" />
            <div>
              <span className="font-semibold">Temporary Usage Restriction: </span>
              <span>{r.custom_message}</span>
            </div>
          </div>
          <div className="flex items-center gap-1.5 font-mono text-[11px]">
            <Clock className="size-3.5" aria-hidden="true" />
            <span>
              Lifts in {formatRemaining(r.restricted_until, nowMs)} (
              {new Date(r.restricted_until).toLocaleString()})
            </span>
          </div>
        </div>
      ))}

      {announcements.map((a) => {
        const isCrit = a.severity === "critical";
        const isWarn = a.severity === "warning";
        const tone = isCrit
          ? "border-destructive/40 bg-destructive/10 text-destructive"
          : isWarn
            ? "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
            : "border-primary/30 bg-primary/5 text-foreground";
        const Icon = isCrit ? ShieldAlert : isWarn ? AlertTriangle : Info;
        return (
          <div
            key={a.id}
            className={`flex items-center gap-2 rounded-md border px-3 py-1.5 text-xs ${tone}`}
          >
            <Icon className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="font-semibold">{a.title}:</span>
            <span>{a.message}</span>
          </div>
        );
      })}
    </div>
  );
}
