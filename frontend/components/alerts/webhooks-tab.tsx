"use client";

import React, { useState } from "react";
import {
  Check,
  Copy,
  KeyRound,
  Loader2,
  Plus,
  RotateCcw,
  Send,
  Trash2,
  Webhook,
} from "lucide-react";
import { DataTableShell } from "@/components/layout/page-shell";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  formatWebhookEventLabel,
  SUBSCRIBABLE_WEBHOOK_EVENTS,
} from "@/lib/phase14-ops";
import { formatDurationMs } from "@/lib/team-ops";
import type { WebhookDelivery, WorkspaceWebhook } from "@/types/rag-contracts";

interface WebhooksTabProps {
  webhooks: WorkspaceWebhook[];
  deliveries: WebhookDelivery[];
  loading: boolean;
  canAdmin: boolean;
  busy: boolean;
  deliveryStatusFilter: string;
  onDeliveryStatusFilterChange: (value: string) => void;
  onCreateWebhook: (payload: {
    name: string;
    target_url: string;
    subscribed_events: string[];
  }) => Promise<string | null>;
  onToggleWebhook: (hook: WorkspaceWebhook, enabled: boolean) => Promise<void>;
  onRotateSecret: (hook: WorkspaceWebhook) => Promise<string | null>;
  onTestWebhook: (hook: WorkspaceWebhook) => Promise<void>;
  onDeleteWebhook: (hook: WorkspaceWebhook) => Promise<void>;
  onRetryDelivery: (delivery: WebhookDelivery) => Promise<void>;
}

function deliveryStatusVariant(
  status: WebhookDelivery["status"]
): "success" | "destructive" | "warning" {
  switch (status) {
    case "delivered":
      return "success";
    case "failed":
      return "destructive";
    default:
      return "warning";
  }
}

export function WebhooksTab({
  webhooks,
  deliveries,
  loading,
  canAdmin,
  busy,
  deliveryStatusFilter,
  onDeliveryStatusFilterChange,
  onCreateWebhook,
  onToggleWebhook,
  onRotateSecret,
  onTestWebhook,
  onDeleteWebhook,
  onRetryDelivery,
}: WebhooksTabProps) {
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [targetUrl, setTargetUrl] = useState("");
  const [selectedEvents, setSelectedEvents] = useState<Set<string>>(
    new Set(["document.failed", "eval.regressed"])
  );

  const [revealedSecret, setRevealedSecret] = useState<string | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<WorkspaceWebhook | null>(null);

  const toggleEvent = (ev: string) => {
    setSelectedEvents((prev) => {
      const next = new Set(prev);
      if (next.has(ev)) next.delete(ev);
      else next.add(ev);
      return next;
    });
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !targetUrl.trim() || selectedEvents.size === 0) return;
    const secret = await onCreateWebhook({
      name: name.trim(),
      target_url: targetUrl.trim(),
      subscribed_events: Array.from(selectedEvents),
    });
    if (secret) {
      setRevealedSecret(secret);
      setCopiedSecret(false);
      setName("");
      setTargetUrl("");
      setCreateOpen(false);
    }
  };

  const handleCopySecret = async () => {
    if (!revealedSecret) return;
    try {
      await navigator.clipboard.writeText(revealedSecret);
      setCopiedSecret(true);
    } catch {
      setCopiedSecret(false);
    }
  };

  return (
    <div className="space-y-4">
      <DataTableShell
        header={
          <>
            <div>
              <h2 className="text-xs font-semibold text-foreground tabular-nums">
                Outbound Webhooks ({webhooks.length})
              </h2>
              <p className="text-[11px] text-muted-foreground">
                HMAC-SHA256 signed JSON webhooks for document ingestion, KB re-indexing, and
                evaluation regressions.
              </p>
            </div>
            {canAdmin && (
              <Button
                size="xs"
                onClick={() => setCreateOpen(true)}
                className="shrink-0 cursor-pointer"
              >
                <Plus aria-hidden="true" />
                Add Webhook
              </Button>
            )}
          </>
        }
        loading={loading && webhooks.length === 0}
        loadingState={
          <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
            <Loader2 className="size-4 animate-spin text-primary" aria-hidden="true" />
            Loading outbound webhooks…
          </div>
        }
        empty={!loading && webhooks.length === 0}
        emptyState={
          <div className="mx-auto flex max-w-md flex-col items-center gap-1.5">
            <Webhook className="size-6 text-muted-foreground" aria-hidden="true" />
            <p className="text-sm font-medium text-foreground">No outbound webhooks configured</p>
            <p className="text-xs text-muted-foreground">
              Register an HTTPS endpoint to receive real-time signed lifecycle notifications.
            </p>
          </div>
        }
      >
        <div className="divide-y divide-border">
          {webhooks.map((hook) => (
            <div
              key={hook.id}
              className="flex flex-col justify-between gap-3 px-4 py-3.5 transition-colors hover:bg-muted/30 lg:flex-row lg:items-center"
            >
              <div className="min-w-0 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[13px] font-semibold text-foreground">{hook.name}</span>
                  <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                    {hook.secret_hint}
                  </code>
                  {hook.last_status_code !== null && (
                    <Badge
                      variant={
                        hook.last_status_code >= 200 && hook.last_status_code < 300
                          ? "success"
                          : "destructive"
                      }
                      className="font-mono text-[10px] tabular-nums"
                    >
                      HTTP {hook.last_status_code}
                    </Badge>
                  )}
                </div>
                <p className="truncate font-mono text-xs text-muted-foreground">
                  {hook.target_url}
                </p>
                <div className="flex flex-wrap gap-1">
                  {hook.subscribed_events.map((ev) => (
                    <Badge key={ev} variant="outline" className="text-[10px]">
                      {formatWebhookEventLabel(ev)}
                    </Badge>
                  ))}
                </div>
              </div>

              {canAdmin && (
                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  <Switch
                    size="sm"
                    checked={hook.is_enabled}
                    disabled={busy}
                    onCheckedChange={(checked) => void onToggleWebhook(hook, checked)}
                    aria-label={`Enable webhook ${hook.name}`}
                  />
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void onTestWebhook(hook)}
                    className="cursor-pointer"
                  >
                    <Send aria-hidden="true" />
                    Test
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={async () => {
                      const secret = await onRotateSecret(hook);
                      if (secret) {
                        setRevealedSecret(secret);
                        setCopiedSecret(false);
                      }
                    }}
                    className="cursor-pointer"
                  >
                    <KeyRound aria-hidden="true" />
                    Rotate
                  </Button>
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => setDeleteTarget(hook)}
                    aria-label={`Delete webhook ${hook.name}`}
                    className="cursor-pointer text-muted-foreground hover:text-destructive"
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                </div>
              )}
            </div>
          ))}
        </div>
      </DataTableShell>

      <DataTableShell
        header={
          <>
            <div>
              <h2 className="text-xs font-semibold text-foreground tabular-nums">
                Recent Delivery Logs ({deliveries.length})
              </h2>
              <p className="text-[11px] text-muted-foreground">
                Inspect outbound delivery attempts, latency, HTTP status codes, and retry failures.
              </p>
            </div>
            <div className="w-40">
              <SelectField
                ariaLabel="Filter deliveries by status"
                size="sm"
                value={deliveryStatusFilter}
                onValueChange={onDeliveryStatusFilterChange}
                options={[
                  { value: "all", label: "All Statuses" },
                  { value: "delivered", label: "Delivered" },
                  { value: "failed", label: "Failed" },
                  { value: "pending", label: "Pending" },
                ]}
              />
            </div>
          </>
        }
        empty={deliveries.length === 0}
        emptyState={
          <p className="text-xs text-muted-foreground">No webhook deliveries recorded yet.</p>
        }
      >
        <table className="w-full min-w-[700px] border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-border bg-muted/30 text-[11px] font-medium text-muted-foreground">
              <th scope="col" className="px-4 py-2.5 font-medium">
                Event
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                Webhook
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                Status
              </th>
              <th scope="col" className="px-4 py-2.5 text-right font-medium">
                HTTP
              </th>
              <th scope="col" className="px-4 py-2.5 text-right font-medium">
                Latency
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                Response / Error
              </th>
              {canAdmin && (
                <th scope="col" className="px-4 py-2.5 text-right font-medium">
                  Action
                </th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {deliveries.map((del) => (
              <tr key={del.id} className="transition-colors hover:bg-muted/40">
                <td className="px-4 py-2.5 whitespace-nowrap font-medium text-foreground">
                  {formatWebhookEventLabel(del.event_type)}
                </td>
                <td className="px-4 py-2.5 whitespace-nowrap text-muted-foreground">
                  {del.webhook_name || del.webhook_id.slice(0, 8)}
                </td>
                <td className="px-4 py-2.5 whitespace-nowrap">
                  <Badge variant={deliveryStatusVariant(del.status)} className="capitalize">
                    {del.status} ({del.attempt_count})
                  </Badge>
                </td>
                <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                  {del.http_status ?? "--"}
                </td>
                <td className="px-4 py-2.5 text-right font-mono text-muted-foreground tabular-nums">
                  {formatDurationMs(del.latency_ms)}
                </td>
                <td className="max-w-[240px] truncate px-4 py-2.5 text-muted-foreground">
                  {del.error_message || del.response_preview || "--"}
                </td>
                {canAdmin && (
                  <td className="px-4 py-2.5 text-right whitespace-nowrap">
                    {del.status === "failed" && (
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={busy}
                        onClick={() => void onRetryDelivery(del)}
                        className="cursor-pointer"
                      >
                        <RotateCcw aria-hidden="true" />
                        Retry
                      </Button>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </DataTableShell>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="flex flex-col gap-0 overflow-hidden p-0 sm:max-w-lg">
          <DialogHeader className="border-b border-border px-5 py-4">
            <DialogTitle>Add Outbound Webhook</DialogTitle>
            <DialogDescription>
              VectraForge signs every POST body with HMAC-SHA256 in the X-VectraForge-Signature
              header and enforces SSRF checks against private/metadata networks.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreate} className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <DialogBody className="space-y-3.5 px-5 py-4">
              <div className="space-y-1.5">
                <Label htmlFor="wh-name" className="text-xs font-medium">
                  Name
                </Label>
                <Input
                  id="wh-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Ops PagerDuty Bridge"
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="wh-url" className="text-xs font-medium">
                  Endpoint URL
                </Label>
                <Input
                  id="wh-url"
                  type="url"
                  value={targetUrl}
                  onChange={(e) => setTargetUrl(e.target.value)}
                  placeholder="https://hooks.example.com/vectraforge"
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs font-medium">Subscribed Events</Label>
                <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
                  {SUBSCRIBABLE_WEBHOOK_EVENTS.map((ev) => (
                    <label
                      key={ev.value}
                      className="flex cursor-pointer items-center gap-2.5 px-3 py-2 text-xs hover:bg-muted/40"
                    >
                      <Checkbox
                        checked={selectedEvents.has(ev.value)}
                        onCheckedChange={() => toggleEvent(ev.value)}
                      />
                      <span>{ev.label}</span>
                    </label>
                  ))}
                </div>
              </div>
            </DialogBody>
            <DialogFooter className="mx-0 mb-0 px-5 py-3.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setCreateOpen(false)}
                className="cursor-pointer"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={busy || !name.trim() || !targetUrl.trim() || selectedEvents.size === 0}
                className="cursor-pointer"
              >
                {busy && <Loader2 className="animate-spin" aria-hidden="true" />}
                Create Webhook
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={revealedSecret !== null}
        onOpenChange={(open) => !open && setRevealedSecret(null)}
      >
        <DialogContent className="flex flex-col gap-0 overflow-hidden p-0 sm:max-w-lg">
          <DialogHeader className="border-b border-border px-5 py-4">
            <DialogTitle>Copy Signing Secret Now</DialogTitle>
            <DialogDescription>
              This HMAC-SHA256 signing secret is shown only once. Store it securely in your receiver
              to verify X-VectraForge-Signature headers.
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="px-5 py-4">
            <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/35 p-3">
              <code className="flex-1 font-mono text-xs break-all text-foreground">
                {revealedSecret}
              </code>
              <Button
                size="xs"
                variant="outline"
                onClick={() => void handleCopySecret()}
                className="shrink-0 cursor-pointer"
              >
                {copiedSecret ? (
                  <>
                    <Check className="text-green" aria-hidden="true" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy aria-hidden="true" />
                    Copy
                  </>
                )}
              </Button>
            </div>
          </DialogBody>
          <DialogFooter className="mx-0 mb-0 px-5 py-3.5">
            <Button size="sm" onClick={() => setRevealedSecret(null)} className="cursor-pointer">
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Webhook &ldquo;{deleteTarget?.name}&rdquo;?</AlertDialogTitle>
            <AlertDialogDescription>
              This permanently deletes the webhook and its delivery log history. Any alert rules
              linked to it will be unlinked until reassigned.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <Button
              variant="destructive"
              size="sm"
              disabled={busy || !deleteTarget}
              onClick={async () => {
                if (!deleteTarget) return;
                await onDeleteWebhook(deleteTarget);
                setDeleteTarget(null);
              }}
              className="cursor-pointer"
            >
              Delete Webhook
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
