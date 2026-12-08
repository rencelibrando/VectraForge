"use client";

import React, { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { DataTableShell } from "@/components/layout/page-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { PlatformAuditLogRecord } from "@/types/rag-contracts";

interface RuntimeLogsPanelProps {
  liveTelemetry: Record<string, unknown> | null;
  auditLogs: PlatformAuditLogRecord[];
}

export function RuntimeLogsPanel({ liveTelemetry, auditLogs }: RuntimeLogsPanelProps) {
  const [showTelemetry, setShowTelemetry] = useState(false);
  const [showAuditLogs, setShowAuditLogs] = useState(auditLogs.length > 0 && auditLogs.length <= 3);

  return (
    <div className="space-y-4 border-t border-border pt-6">
      {liveTelemetry && Object.keys(liveTelemetry).length > 0 && (
        <DataTableShell
          header={
            <>
              <div>
                <span className="text-xs font-medium text-foreground">
                  Live Engine Telemetry Snapshot
                </span>
                <p className="text-[11px] text-muted-foreground">
                  Device, cache, and queue metrics returned by the Python RAG engine.
                </p>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                aria-expanded={showTelemetry}
                onClick={() => setShowTelemetry((prev) => !prev)}
                className="shrink-0"
              >
                {showTelemetry ? (
                  <>
                    <ChevronDown className="size-3.5" aria-hidden="true" />
                    Hide Telemetry
                  </>
                ) : (
                  <>
                    <ChevronRight className="size-3.5" aria-hidden="true" />
                    Inspect Telemetry
                  </>
                )}
              </Button>
            </>
          }
        >
          {showTelemetry ? (
            <pre className="max-h-64 overflow-auto bg-muted/20 p-4 font-mono text-[11px] leading-relaxed text-foreground">
              {JSON.stringify(liveTelemetry, null, 2)}
            </pre>
          ) : null}
        </DataTableShell>
      )}

      <DataTableShell
        header={
          <>
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-foreground">
                Runtime Change Audit Log
              </span>
              <Badge variant="secondary" className="text-[10px] tabular-nums">
                {auditLogs.length}
              </Badge>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              aria-expanded={showAuditLogs}
              onClick={() => setShowAuditLogs((prev) => !prev)}
              className="shrink-0"
            >
              {showAuditLogs ? (
                <>
                  <ChevronDown className="size-3.5" aria-hidden="true" />
                  Hide History
                </>
              ) : (
                <>
                  <ChevronRight className="size-3.5" aria-hidden="true" />
                  View History
                </>
              )}
            </Button>
          </>
        }
      >
        {showAuditLogs ? (
          auditLogs.length === 0 ? (
            <p className="px-4 py-4 text-xs text-muted-foreground">
              No runtime setting changes have been recorded yet.
            </p>
          ) : (
            <div className="divide-y divide-border">
              {auditLogs.slice(0, 8).map((entry) => (
                <div
                  key={entry.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <Badge variant="outline" className="shrink-0 font-mono text-[10px]">
                      {entry.action}
                    </Badge>
                    <span className="truncate text-muted-foreground">
                      {entry.actor_email || "Platform Owner"}
                    </span>
                  </div>
                  <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
                    {new Date(entry.created_at).toLocaleString()}
                  </span>
                </div>
              ))}
            </div>
          )
        ) : null}
      </DataTableShell>
    </div>
  );
}
