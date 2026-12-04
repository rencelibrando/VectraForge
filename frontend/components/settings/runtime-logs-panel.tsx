"use client";

import React, { useState } from "react";
import { ChevronDown, ChevronRight, FileText } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { PlatformAuditLogRecord } from "@/types/rag-contracts";

interface RuntimeLogsPanelProps {
  liveTelemetry: Record<string, unknown> | null;
  auditLogs: PlatformAuditLogRecord[];
}

/**
 * Collapsible disclosure panel displaying live runtime telemetry JSON and
 * recent audit log entries without crowding primary configuration controls.
 */
export function RuntimeLogsPanel({ liveTelemetry, auditLogs }: RuntimeLogsPanelProps) {
  const [showTelemetry, setShowTelemetry] = useState(false);
  const [showAuditLogs, setShowAuditLogs] = useState(auditLogs.length > 0 && auditLogs.length <= 3);

  return (
    <div className="space-y-4">
      {liveTelemetry && Object.keys(liveTelemetry).length > 0 && (
        <Card className="bg-card border border-border rounded-2xl shadow-sm">
          <CardHeader className="py-3.5 px-5 flex flex-row items-center justify-between gap-2">
            <div>
              <CardTitle className="text-sm font-semibold">Live Engine Telemetry Snapshot</CardTitle>
              <p className="text-xs text-muted-foreground mt-0.5">
                Inspect live device, cache, and queue metrics returned by the Python RAG engine.
              </p>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-expanded={showTelemetry}
              onClick={() => setShowTelemetry((prev) => !prev)}
              className="rounded-xl text-xs h-8 cursor-pointer shrink-0"
            >
              {showTelemetry ? (
                <>
                  <ChevronDown className="w-3.5 h-3.5 mr-1" aria-hidden="true" />
                  Hide Telemetry
                </>
              ) : (
                <>
                  <ChevronRight className="w-3.5 h-3.5 mr-1" aria-hidden="true" />
                  Inspect Telemetry
                </>
              )}
            </Button>
          </CardHeader>
          {showTelemetry && (
            <CardContent className="pt-0 pb-4 px-5 border-t border-border/60">
              <pre className="mt-3 max-h-64 overflow-auto rounded-xl border border-border bg-muted/40 p-3 text-[11px] font-mono text-foreground leading-relaxed">
                {JSON.stringify(liveTelemetry, null, 2)}
              </pre>
            </CardContent>
          )}
        </Card>
      )}

      <Card className="bg-card border border-border rounded-2xl shadow-sm">
        <CardHeader className="py-3.5 px-5 flex flex-row items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FileText className="w-4 h-4 text-primary" aria-hidden="true" />
            <CardTitle className="text-sm font-semibold">
              Runtime Change Audit Log ({auditLogs.length})
            </CardTitle>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-expanded={showAuditLogs}
            onClick={() => setShowAuditLogs((prev) => !prev)}
            className="rounded-xl text-xs h-8 cursor-pointer shrink-0"
          >
            {showAuditLogs ? (
              <>
                <ChevronDown className="w-3.5 h-3.5 mr-1" aria-hidden="true" />
                Hide History
              </>
            ) : (
              <>
                <ChevronRight className="w-3.5 h-3.5 mr-1" aria-hidden="true" />
                View History
              </>
            )}
          </Button>
        </CardHeader>
        {showAuditLogs && (
          <CardContent className="pt-0 pb-4 px-5 border-t border-border/60">
            {auditLogs.length === 0 ? (
              <p className="pt-3 text-xs text-muted-foreground">
                No runtime setting changes have been recorded yet.
              </p>
            ) : (
              <div className="pt-3 space-y-2">
                {auditLogs.slice(0, 8).map((entry) => (
                  <div
                    key={entry.id}
                    className="flex flex-wrap items-center justify-between gap-2 text-xs border-b border-border/40 last:border-0 pb-2 last:pb-0"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <Badge variant="outline" className="text-[10px] font-mono shrink-0">
                        {entry.action}
                      </Badge>
                      <span className="text-muted-foreground truncate">
                        {entry.actor_email || "Platform Owner"}
                      </span>
                    </div>
                    <span className="text-[11px] text-muted-foreground font-mono shrink-0">
                      {new Date(entry.created_at).toLocaleString()}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        )}
      </Card>
    </div>
  );
}
