"use client";

import React, { useEffect, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Loader2,
  RefreshCw,
  ScrollText,
  Search,
} from "lucide-react";
import { StatusBanner } from "@/components/layout/page-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select";
import { useAuth } from "@/context/auth-context";
import { useWorkspace } from "@/context/workspace-context";
import { apiFetch, getActiveAccessToken } from "@/lib/api-client";
import { apiUrl } from "@/lib/config";
import type { WorkspaceAuditLogEntry, WorkspaceAuditLogPage } from "@/types/rag-contracts";

const PAGE_SIZE = 25;

const RESOURCE_TYPE_OPTIONS = [
  { value: "", label: "All Resources" },
  { value: "document", label: "Document" },
  { value: "chunk", label: "Chunk" },
  { value: "knowledge_base", label: "Knowledge Base" },
  { value: "ingestion_job", label: "Pipeline Job" },
  { value: "semantic_cache", label: "Semantic Cache" },
  { value: "metadata_taxonomy", label: "Metadata Taxonomy" },
  { value: "pipeline_blueprint", label: "Pipeline Blueprint" },
  { value: "webhook", label: "Outbound Webhook" },
  { value: "alert_rule", label: "Alert Rule" },
  { value: "api_key", label: "API Key" },
  { value: "llm_connection", label: "LLM Connection" },
  { value: "workspace", label: "Workspace" },
  { value: "workspace_member", label: "Workspace Member" },
];

const ACTION_OPTIONS = [
  { value: "", label: "All Actions" },
  { value: "document.uploaded", label: "document.uploaded" },
  { value: "document.metadata_updated", label: "document.metadata_updated" },
  { value: "document.bulk_action", label: "document.bulk_action" },
  { value: "document.deleted", label: "document.deleted" },
  { value: "chunk.updated", label: "chunk.updated" },
  { value: "kb.created", label: "kb.created" },
  { value: "kb.updated", label: "kb.updated" },
  { value: "kb.reindexed", label: "kb.reindexed" },
  { value: "kb.deleted", label: "kb.deleted" },
  { value: "job.cancelled", label: "job.cancelled" },
  { value: "job.retried", label: "job.retried" },
  { value: "semantic_cache.flushed", label: "semantic_cache.flushed" },
  { value: "taxonomy.upserted", label: "taxonomy.upserted" },
  { value: "taxonomy.deleted", label: "taxonomy.deleted" },
  { value: "blueprint.created", label: "blueprint.created" },
  { value: "blueprint.updated", label: "blueprint.updated" },
  { value: "blueprint.deleted", label: "blueprint.deleted" },
  { value: "blueprint.applied", label: "blueprint.applied" },
  { value: "kb.config_rolled_back", label: "kb.config_rolled_back" },
  { value: "webhook.created", label: "webhook.created" },
  { value: "webhook.updated", label: "webhook.updated" },
  { value: "webhook.deleted", label: "webhook.deleted" },
  { value: "webhook.tested", label: "webhook.tested" },
  { value: "alert_rule.created", label: "alert_rule.created" },
  { value: "alert_rule.updated", label: "alert_rule.updated" },
  { value: "alert_rule.deleted", label: "alert_rule.deleted" },
  { value: "api_key.created", label: "api_key.created" },
  { value: "api_key.revoked", label: "api_key.revoked" },
  { value: "llm_connection.created", label: "llm_connection.created" },
  { value: "llm_connection.deleted", label: "llm_connection.deleted" },
  { value: "workspace.updated", label: "workspace.updated" },
  { value: "workspace.member_added", label: "workspace.member_added" },
  { value: "workspace.member_role_updated", label: "workspace.member_role_updated" },
  { value: "workspace.member_removed", label: "workspace.member_removed" },
];

function buildFilterParams({
  action,
  resourceType,
  actor,
  fromDate,
  toDate,
}: {
  action: string;
  resourceType: string;
  actor: string;
  fromDate: string;
  toDate: string;
}): URLSearchParams {
  const qs = new URLSearchParams();
  if (action.trim()) qs.set("action", action.trim());
  if (resourceType.trim()) qs.set("resource_type", resourceType.trim());
  if (actor.trim()) qs.set("actor", actor.trim());
  if (fromDate.trim()) qs.set("from", `${fromDate.trim()}T00:00:00.000Z`);
  if (toDate.trim()) qs.set("to", `${toDate.trim()}T23:59:59.999Z`);
  return qs;
}

/**
 * Append-only Workspace Audit Logs viewer with filtering, diff inspection, and CSV/JSON export.
 */
export function WorkspaceAuditLogsTab() {
  const { token, session } = useAuth();
  const authToken = token || session?.access_token || getActiveAccessToken();
  const { activeWorkspace, canAdmin } = useWorkspace();
  const workspaceId = activeWorkspace?.id ?? null;

  const [entries, setEntries] = useState<WorkspaceAuditLogEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [refreshTick, setRefreshTick] = useState(0);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [exporting, setExporting] = useState<"csv" | "json" | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [actionFilter, setActionFilter] = useState("");
  const [resourceFilter, setResourceFilter] = useState("");
  const [actorFilter, setActorFilter] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");

  const queryKey = JSON.stringify([
    workspaceId,
    offset,
    refreshTick,
    actionFilter,
    resourceFilter,
    actorFilter,
    fromDate,
    toDate,
  ]);
  const loading = Boolean(workspaceId && canAdmin && loadedKey !== queryKey);

  useEffect(() => {
    if (!workspaceId || !canAdmin) return;
    let cancelled = false;
    const run = async () => {
      try {
        const qs = buildFilterParams({
          action: actionFilter,
          resourceType: resourceFilter,
          actor: actorFilter,
          fromDate,
          toDate,
        });
        qs.set("limit", String(PAGE_SIZE));
        qs.set("offset", String(offset));

        const res = await apiFetch<WorkspaceAuditLogPage>(
          `/api/workspaces/${encodeURIComponent(workspaceId)}/audit-logs?${qs.toString()}`,
          { workspaceId }
        );
        if (cancelled) return;
        setEntries(Array.isArray(res?.entries) ? res.entries : []);
        setTotal(Number(res?.total || 0));
        setErrorMsg(null);
      } catch (err) {
        if (cancelled) return;
        setErrorMsg(err instanceof Error ? err.message : "Failed to load audit logs.");
        setEntries([]);
        setTotal(0);
      } finally {
        if (!cancelled) {
          setLoadedKey(queryKey);
        }
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [workspaceId, canAdmin, offset, queryKey, actionFilter, resourceFilter, actorFilter, fromDate, toDate]);

  const handleResetFilters = () => {
    setActionFilter("");
    setResourceFilter("");
    setActorFilter("");
    setFromDate("");
    setToDate("");
    setOffset(0);
  };

  const handleExport = async (format: "csv" | "json") => {
    if (!workspaceId || !canAdmin) return;
    setExporting(format);
    setErrorMsg(null);
    try {
      const qs = buildFilterParams({
        action: actionFilter,
        resourceType: resourceFilter,
        actor: actorFilter,
        fromDate,
        toDate,
      });
      qs.set("format", format);

      const url = apiUrl(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/audit-logs/export?${qs.toString()}`
      );
      const res = await fetch(url, {
        headers: authToken ? { Authorization: `Bearer ${authToken}` } : {},
      });
      if (!res.ok) {
        throw new Error(`Export failed (${res.status}).`);
      }
      const blob = await res.blob();
      const dlUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = dlUrl;
      link.download = `audit-logs-${workspaceId.slice(0, 8)}.${format}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(dlUrl);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to export audit logs.");
    } finally {
      setExporting(null);
    }
  };

  if (!canAdmin) {
    return (
      <StatusBanner variant="warning" title="Owner / Admin Only">
        Workspace audit logs contain security-sensitive governance events and are restricted to Owners
        and Administrators.
      </StatusBanner>
    );
  }

  const currentPage = Math.floor(offset / PAGE_SIZE) + 1;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="space-y-4">
      <Card className="rounded-2xl border-border/80 bg-card shadow-xs">
        <CardHeader className="pb-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <CardTitle className="text-sm font-semibold flex items-center gap-2">
              <ScrollText className="w-4 h-4 text-primary" aria-hidden="true" />
              Workspace Audit Trail
            </CardTitle>
            <CardDescription className="text-xs">
              Immutable, secret-redacted governance events for documents, chunks, KBs, keys, and team
              roles.
            </CardDescription>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={exporting !== null}
              onClick={() => void handleExport("csv")}
              className="h-8 px-2.5 text-xs rounded-lg cursor-pointer"
            >
              {exporting === "csv" ? (
                <Loader2 className="w-3.5 h-3.5 mr-1 animate-spin" aria-hidden="true" />
              ) : (
                <Download className="w-3.5 h-3.5 mr-1" aria-hidden="true" />
              )}
              Export CSV
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={exporting !== null}
              onClick={() => void handleExport("json")}
              className="h-8 px-2.5 text-xs rounded-lg cursor-pointer"
            >
              {exporting === "json" ? (
                <Loader2 className="w-3.5 h-3.5 mr-1 animate-spin" aria-hidden="true" />
              ) : (
                <Download className="w-3.5 h-3.5 mr-1" aria-hidden="true" />
              )}
              Export JSON
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={loading}
              onClick={() => setRefreshTick((n) => n + 1)}
              aria-label="Refresh audit logs"
              className="h-8 px-2.5 text-xs rounded-lg cursor-pointer"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
            </Button>
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          {errorMsg && <StatusBanner variant="error">{errorMsg}</StatusBanner>}

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 rounded-xl border border-border/70 bg-muted/20 p-3">
            <div className="space-y-1">
              <Label className="text-[11px] text-muted-foreground">Action</Label>
              <SelectField
                ariaLabel="Filter by audit action"
                size="sm"
                value={actionFilter}
                onValueChange={(v) => {
                  setActionFilter(v);
                  setOffset(0);
                }}
                options={ACTION_OPTIONS}
              />
            </div>

            <div className="space-y-1">
              <Label className="text-[11px] text-muted-foreground">Resource Type</Label>
              <SelectField
                ariaLabel="Filter by resource type"
                size="sm"
                value={resourceFilter}
                onValueChange={(v) => {
                  setResourceFilter(v);
                  setOffset(0);
                }}
                options={RESOURCE_TYPE_OPTIONS}
              />
            </div>

            <div className="space-y-1">
              <Label htmlFor="audit-actor-filter" className="text-[11px] text-muted-foreground">
                Actor Email / UUID
              </Label>
              <div className="relative">
                <Search
                  className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2"
                  aria-hidden="true"
                />
                <Input
                  id="audit-actor-filter"
                  value={actorFilter}
                  onChange={(e) => {
                    setActorFilter(e.target.value);
                    setOffset(0);
                  }}
                  placeholder="user@domain.com…"
                  className="pl-8 h-9 rounded-xl text-xs"
                />
              </div>
            </div>

            <div className="space-y-1">
              <Label htmlFor="audit-from-date" className="text-[11px] text-muted-foreground">
                From Date
              </Label>
              <Input
                id="audit-from-date"
                type="date"
                value={fromDate}
                onChange={(e) => {
                  setFromDate(e.target.value);
                  setOffset(0);
                }}
                className="h-9 rounded-xl text-xs"
              />
            </div>

            <div className="space-y-1">
              <Label htmlFor="audit-to-date" className="text-[11px] text-muted-foreground">
                To Date
              </Label>
              <div className="flex items-center gap-1.5">
                <Input
                  id="audit-to-date"
                  type="date"
                  value={toDate}
                  onChange={(e) => {
                    setToDate(e.target.value);
                    setOffset(0);
                  }}
                  className="h-9 rounded-xl text-xs"
                />
                {(actionFilter || resourceFilter || actorFilter || fromDate || toDate) && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={handleResetFilters}
                    className="h-9 px-2 text-xs shrink-0 cursor-pointer"
                  >
                    Reset
                  </Button>
                )}
              </div>
            </div>
          </div>

          {loading ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="w-4 h-4 animate-spin text-primary" aria-hidden="true" />
              Loading workspace audit trail…
            </div>
          ) : entries.length === 0 ? (
            <div className="py-10 text-center text-xs text-muted-foreground border border-dashed border-border rounded-xl">
              No audit log entries match the active filters.
            </div>
          ) : (
            <div className="divide-y divide-border/70 border border-border/70 rounded-xl overflow-hidden">
              {entries.map((entry) => (
                <div key={entry.id} className="p-3.5 bg-card space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge
                        variant="outline"
                        className="font-mono text-[10px] bg-blue-soft text-blue-text border-blue-text/30"
                      >
                        {entry.action}
                      </Badge>
                      <Badge variant="secondary" className="text-[10px]">
                        {entry.resource_type}
                      </Badge>
                      {entry.resource_id && (
                        <span className="font-mono text-[10px] text-muted-foreground">
                          #{entry.resource_id.slice(0, 8)}
                        </span>
                      )}
                    </div>
                    <span className="text-[11px] text-muted-foreground">
                      {new Date(entry.created_at).toLocaleString()}
                    </span>
                  </div>

                  <p className="text-xs font-medium text-foreground">{entry.summary}</p>

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
                    <span>
                      Actor:{" "}
                      <span className="text-foreground">
                        {entry.actor_email ||
                          (entry.api_key_id
                            ? `API Key ${entry.api_key_id.slice(0, 8)}`
                            : entry.actor_type)}
                      </span>
                    </span>
                    {entry.ip_address && <span>IP: {entry.ip_address}</span>}
                    {entry.request_id && (
                      <span className="font-mono">req:{entry.request_id.slice(0, 8)}</span>
                    )}
                  </div>

                  {entry.diff_metadata && Object.keys(entry.diff_metadata).length > 0 && (
                    <details className="text-[11px] text-muted-foreground pt-0.5">
                      <summary className="cursor-pointer hover:text-foreground select-none">
                        Event Details JSON
                      </summary>
                      <pre className="mt-1.5 rounded-lg bg-muted/40 border border-border/70 p-2.5 overflow-x-auto text-[11px] font-mono text-foreground">
                        {JSON.stringify(entry.diff_metadata, null, 2)}
                      </pre>
                    </details>
                  )}
                </div>
              ))}
            </div>
          )}

          <div className="flex items-center justify-between pt-1">
            <p className="text-xs text-muted-foreground">
              Page {currentPage} of {totalPages} ({total.toLocaleString()} total events)
            </p>
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={offset <= 0 || loading}
                onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                className="h-8 px-2.5 text-xs rounded-lg cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
                Prev
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={offset + PAGE_SIZE >= total || loading}
                onClick={() => setOffset(offset + PAGE_SIZE)}
                className="h-8 px-2.5 text-xs rounded-lg cursor-pointer"
              >
                Next
                <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
