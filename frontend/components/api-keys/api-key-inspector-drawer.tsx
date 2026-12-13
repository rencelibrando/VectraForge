"use client";

import { useEffect, useState } from "react";
import { Check, Copy, Database, Pencil, RotateCw, Ban } from "lucide-react";
import {
  InspectorDrawer,
  MetricStrip,
  MetricStripItem,
  PropertyList,
  PropertyRow,
  StatusBanner,
} from "@/components/layout/page-shell";
import { apiFetch } from "@/lib/api-client";
import {
  formatApiKeyDate,
  formatApiKeyRelativeTime,
  formatApiKeySnippetPlaceholder,
  getApiKeyStatus,
} from "@/lib/api-key-scopes";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type {
  ApiKeyDetailResponse,
  ApiKeyRecord,
} from "@/types/rag-contracts";

interface ApiKeyInspectorDrawerProps {
  apiKey: ApiKeyRecord | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string;
  externalApiBase: string;
  kbNameMap: Map<string, string>;
  canAdmin: boolean;
  onEdit: (key: ApiKeyRecord) => void;
  onRotate: (key: ApiKeyRecord) => void;
  onRevoke: (key: ApiKeyRecord) => void;
}

export function ApiKeyInspectorDrawer({
  apiKey,
  open,
  onOpenChange,
  workspaceId,
  externalApiBase,
  kbNameMap,
  canAdmin,
  onEdit,
  onRotate,
  onRevoke,
}: ApiKeyInspectorDrawerProps) {
  const [detail, setDetail] = useState<ApiKeyDetailResponse | null>(null);
  const [loadedKeyId, setLoadedKeyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copiedTestCmd, setCopiedTestCmd] = useState(false);

  const loading = Boolean(open && apiKey && loadedKeyId !== apiKey.id);

  useEffect(() => {
    if (!open || !apiKey || !workspaceId) return;
    let cancelled = false;
    const targetId = apiKey.id;

    apiFetch<ApiKeyDetailResponse>(`/api/api-keys/${targetId}`, { workspaceId })
      .then((res) => {
        if (cancelled) return;
        setDetail(res);
        setError(null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Failed to load API key telemetry.");
      })
      .finally(() => {
        if (!cancelled) setLoadedKeyId(targetId);
      });

    return () => {
      cancelled = true;
    };
  }, [open, apiKey, workspaceId]);

  const effectiveKey =
    detail && apiKey && detail.api_key.id === apiKey.id ? detail.api_key : apiKey;
  const status = effectiveKey ? getApiKeyStatus(effectiveKey) : "active";
  const usage = effectiveKey?.usage_30d;
  const testCommand = `curl -sS '${externalApiBase}/v1/usage' \\\n  -H 'Authorization: Bearer ${formatApiKeySnippetPlaceholder(effectiveKey?.key_prefix)}'`;

  const handleCopyTest = async () => {
    try {
      await navigator.clipboard.writeText(testCommand);
      setCopiedTestCmd(true);
      setTimeout(() => setCopiedTestCmd(false), 2000);
    } catch {
      // Ignore clipboard write errors
    }
  };

  return (
    <InspectorDrawer
      open={open}
      onOpenChange={onOpenChange}
      title={effectiveKey ? effectiveKey.name : "API Key Details"}
      description={
        effectiveKey ? `Prefix ${effectiveKey.key_prefix}… · ID ${effectiveKey.id}` : undefined
      }
      headerBadge={
        effectiveKey ? (
          status === "active" ? (
            <Badge variant="success">Active</Badge>
          ) : status === "revoked" ? (
            <Badge variant="destructive">Revoked</Badge>
          ) : (
            <Badge variant="warning">Expired</Badge>
          )
        ) : null
      }
      footer={
        effectiveKey && canAdmin && status !== "revoked" ? (
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  onOpenChange(false);
                  onEdit(effectiveKey);
                }}
              >
                <Pencil aria-hidden="true" />
                Edit Scopes &amp; Limits
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  onOpenChange(false);
                  onRotate(effectiveKey);
                }}
              >
                <RotateCw aria-hidden="true" />
                Rotate Secret
              </Button>
            </div>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={() => {
                onOpenChange(false);
                onRevoke(effectiveKey);
              }}
            >
              <Ban aria-hidden="true" />
              Revoke
            </Button>
          </div>
        ) : null
      }
    >
      {!effectiveKey ? null : (
        <div className="space-y-5">
          {error && <StatusBanner variant="error">{error}</StatusBanner>}

          <MetricStrip columns={2}>
            <MetricStripItem
              label="30d Requests"
              value={(usage?.requests ?? 0).toLocaleString()}
              subtext={`${usage?.errors ?? 0} failed`}
            />
            <MetricStripItem
              label="30d Tokens"
              value={(usage?.total_tokens ?? 0).toLocaleString()}
              subtext={
                usage?.avg_latency_ms !== null && usage?.avg_latency_ms !== undefined
                  ? `Avg latency ${usage.avg_latency_ms} ms`
                  : "No latency samples yet"
              }
            />
          </MetricStrip>

          <div className="space-y-2">
            <h3 className="text-xs font-semibold text-foreground">Key Configuration</h3>
            <PropertyList>
              <PropertyRow
                label="Token Prefix"
                control={
                  <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">
                    {effectiveKey.key_prefix}…
                  </code>
                }
              />
              <PropertyRow
                label="Rate Limit"
                control={
                  <span className="font-mono text-xs tabular-nums">
                    {effectiveKey.rate_limit_rpm} req/min
                  </span>
                }
              />
              <PropertyRow
                label="Last Used"
                control={
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {formatApiKeyRelativeTime(effectiveKey.last_used_at)}
                  </span>
                }
              />
              <PropertyRow
                label="Created"
                control={
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {formatApiKeyDate(effectiveKey.created_at)}
                  </span>
                }
              />
              <PropertyRow
                label="Expires"
                control={
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {formatApiKeyDate(effectiveKey.expires_at)}
                  </span>
                }
              />
            </PropertyList>
          </div>

          <div className="space-y-2">
            <h3 className="text-xs font-semibold text-foreground">Allowed Knowledge Bases</h3>
            {effectiveKey.allowed_kb_ids === null ? (
              <p className="rounded-lg border border-border bg-card px-3 py-2 text-xs text-muted-foreground">
                All workspace Knowledge Bases (current and future).
              </p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {effectiveKey.allowed_kb_ids.map((kbId) => (
                  <Badge key={kbId} variant="secondary" className="gap-1">
                    <Database aria-hidden="true" />
                    <span>{kbNameMap.get(kbId) || kbId}</span>
                  </Badge>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-2">
            <h3 className="text-xs font-semibold text-foreground">
              Granted Scopes ({effectiveKey.scopes.length})
            </h3>
            <div className="flex flex-wrap gap-1.5">
              {effectiveKey.scopes.map((scope) => (
                <Badge key={scope} variant="outline" className="font-mono text-[11px]">
                  {scope}
                </Badge>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <h3 className="text-xs font-semibold text-foreground">30d Usage by Event Type</h3>
            {loading ? (
              <div className="space-y-2">
                <Skeleton className="h-8 w-full" />
                <Skeleton className="h-8 w-full" />
              </div>
            ) : !detail?.breakdown_by_event?.length ? (
              <p className="rounded-lg border border-border bg-card px-3 py-3 text-xs text-muted-foreground">
                No /v1 usage events recorded for this key in the last 30 days.
              </p>
            ) : (
              <div className="overflow-hidden rounded-lg border border-border bg-card">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-border bg-muted/30 text-[11px] text-muted-foreground">
                      <th className="px-3 py-2 font-medium">Event</th>
                      <th className="px-3 py-2 text-right font-medium">Requests</th>
                      <th className="px-3 py-2 text-right font-medium">Errors</th>
                      <th className="px-3 py-2 text-right font-medium">Tokens</th>
                      <th className="px-3 py-2 text-right font-medium">Avg Latency</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {detail.breakdown_by_event.map((row) => (
                      <tr key={row.event_type}>
                        <td className="px-3 py-2 font-mono text-[11px]">{row.event_type}</td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {row.requests.toLocaleString()}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {row.errors.toLocaleString()}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {row.tokens.toLocaleString()}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {row.avg_latency_ms !== null ? `${row.avg_latency_ms} ms` : "--"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-foreground">Quick Introspection Check</h3>
              <Button type="button" variant="ghost" size="xs" onClick={() => void handleCopyTest()}>
                {copiedTestCmd ? (
                  <>
                    <Check className="text-green" aria-hidden="true" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy aria-hidden="true" />
                    Copy cURL
                  </>
                )}
              </Button>
            </div>
            <pre className="overflow-x-auto rounded-lg border border-border bg-muted/35 p-3 font-mono text-[11px] leading-relaxed text-foreground">
              <code>{testCommand}</code>
            </pre>
          </div>
        </div>
      )}
    </InspectorDrawer>
  );
}
