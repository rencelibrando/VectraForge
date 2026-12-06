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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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

function deliveryStatusClass(status: WebhookDelivery["status"]): string {
  switch (status) {
    case "delivered":
      return "bg-green-soft text-green border-green/30";
    case "failed":
      return "bg-destructive/10 text-destructive border-destructive/30";
    default:
      return "bg-gold-soft text-primary border-primary/30";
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
      <Card className="border-border bg-card">
        <CardHeader className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3">
          <div>
            <CardTitle className="text-base">Outbound Webhooks ({webhooks.length})</CardTitle>
            <CardDescription>
              HMAC-SHA256 signed JSON webhooks for document ingestion, KB re-indexing, and
              evaluation regressions.
            </CardDescription>
          </div>
          {canAdmin && (
            <Button
              size="sm"
              onClick={() => setCreateOpen(true)}
              className="rounded-xl shrink-0 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
              Add Webhook
            </Button>
          )}
        </CardHeader>
        <CardContent className="space-y-3">
          {loading && webhooks.length === 0 ? (
            <div className="py-10 flex items-center justify-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="w-4 h-4 animate-spin text-primary" aria-hidden="true" />
              Loading outbound webhooks...
            </div>
          ) : webhooks.length === 0 ? (
            <div className="py-10 text-center">
              <Webhook className="w-7 h-7 text-muted-foreground mx-auto mb-2" aria-hidden="true" />
              <p className="text-sm font-medium text-foreground">No outbound webhooks configured</p>
              <p className="text-xs text-muted-foreground mt-1">
                Register an HTTPS endpoint to receive real-time signed lifecycle notifications.
              </p>
            </div>
          ) : (
            webhooks.map((hook) => (
              <div
                key={hook.id}
                className="rounded-xl border border-border/80 p-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
              >
                <div className="min-w-0 space-y-1.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-semibold text-foreground">{hook.name}</span>
                    <code className="text-[11px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground">
                      {hook.secret_hint}
                    </code>
                    {hook.last_status_code !== null && (
                      <Badge
                        variant="outline"
                        className={`text-[10px] font-mono ${
                          hook.last_status_code >= 200 && hook.last_status_code < 300
                            ? "bg-green-soft text-green border-green/30"
                            : "bg-destructive/10 text-destructive border-destructive/30"
                        }`}
                      >
                        HTTP {hook.last_status_code}
                      </Badge>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground font-mono truncate">
                    {hook.target_url}
                  </p>
                  <div className="flex flex-wrap gap-1">
                    {hook.subscribed_events.map((ev) => (
                      <Badge key={ev} variant="outline" className="text-[10px] py-0 px-1.5">
                        {formatWebhookEventLabel(ev)}
                      </Badge>
                    ))}
                  </div>
                </div>

                {canAdmin && (
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <Switch
                      checked={hook.is_enabled}
                      disabled={busy}
                      onCheckedChange={(checked) => void onToggleWebhook(hook, checked)}
                      aria-label={`Enable webhook ${hook.name}`}
                    />
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => void onTestWebhook(hook)}
                      className="h-7 px-2.5 text-xs rounded-lg cursor-pointer"
                    >
                      <Send className="w-3 h-3 mr-1" aria-hidden="true" />
                      Test
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={async () => {
                        const secret = await onRotateSecret(hook);
                        if (secret) {
                          setRevealedSecret(secret);
                          setCopiedSecret(false);
                        }
                      }}
                      className="h-7 px-2.5 text-xs rounded-lg cursor-pointer"
                    >
                      <KeyRound className="w-3 h-3 mr-1" aria-hidden="true" />
                      Rotate
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => setDeleteTarget(hook)}
                      aria-label={`Delete webhook ${hook.name}`}
                      className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    </Button>
                  </div>
                )}
              </div>
            ))
          )}
        </CardContent>
      </Card>

      <Card className="border-border bg-card overflow-hidden">
        <CardHeader className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3">
          <div>
            <CardTitle className="text-base">Recent Delivery Logs ({deliveries.length})</CardTitle>
            <CardDescription>
              Inspect outbound delivery attempts, latency, HTTP status codes, and retry failures.
            </CardDescription>
          </div>
          <div className="w-full sm:w-44">
            <SelectField
              ariaLabel="Filter deliveries by status"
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
        </CardHeader>
        <CardContent className="p-0">
          {deliveries.length === 0 ? (
            <p className="py-10 text-center text-xs text-muted-foreground">
              No webhook deliveries recorded yet.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-y border-border bg-muted/40 text-left font-medium text-muted-foreground">
                    <th className="py-2.5 px-4">Event</th>
                    <th className="py-2.5 px-4">Webhook</th>
                    <th className="py-2.5 px-4">Status</th>
                    <th className="py-2.5 px-4 text-right">HTTP</th>
                    <th className="py-2.5 px-4 text-right">Latency</th>
                    <th className="py-2.5 px-4">Response / Error</th>
                    {canAdmin && <th className="py-2.5 px-4 text-right">Action</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {deliveries.map((del) => (
                    <tr key={del.id} className="hover:bg-accent/20">
                      <td className="py-2.5 px-4 whitespace-nowrap font-medium text-foreground">
                        {formatWebhookEventLabel(del.event_type)}
                      </td>
                      <td className="py-2.5 px-4 whitespace-nowrap text-muted-foreground">
                        {del.webhook_name || del.webhook_id.slice(0, 8)}
                      </td>
                      <td className="py-2.5 px-4 whitespace-nowrap">
                        <Badge
                          variant="outline"
                          className={`text-[10px] capitalize ${deliveryStatusClass(del.status)}`}
                        >
                          {del.status} ({del.attempt_count})
                        </Badge>
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                        {del.http_status ?? "--"}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-muted-foreground">
                        {formatDurationMs(del.latency_ms)}
                      </td>
                      <td className="py-2.5 px-4 max-w-[240px] truncate text-muted-foreground">
                        {del.error_message || del.response_preview || "--"}
                      </td>
                      {canAdmin && (
                        <td className="py-2.5 px-4 text-right whitespace-nowrap">
                          {del.status === "failed" && (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              onClick={() => void onRetryDelivery(del)}
                              className="h-6 px-2 text-[11px] rounded-md cursor-pointer"
                            >
                              <RotateCcw className="w-3 h-3 mr-1" aria-hidden="true" />
                              Retry
                            </Button>
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Add Outbound Webhook</DialogTitle>
            <DialogDescription>
              VectraForge signs every POST body with HMAC-SHA256 in the X-VectraForge-Signature
              header and enforces SSRF checks against private/metadata networks.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreate}>
            <DialogBody className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="wh-name" className="text-xs font-medium">
                  Name
                </Label>
                <Input
                  id="wh-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Ops PagerDuty Bridge"
                  className="rounded-xl"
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
                  className="rounded-xl"
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs font-medium">Subscribed Events</Label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                  {SUBSCRIBABLE_WEBHOOK_EVENTS.map((ev) => (
                    <label
                      key={ev.value}
                      className="flex items-center gap-2 rounded-lg border border-border px-2.5 py-2 text-xs cursor-pointer hover:bg-accent/30"
                    >
                      <input
                        type="checkbox"
                        checked={selectedEvents.has(ev.value)}
                        onChange={() => toggleEvent(ev.value)}
                        className="rounded border-border"
                      />
                      <span>{ev.label}</span>
                    </label>
                  ))}
                </div>
              </div>
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="outline" size="sm" onClick={() => setCreateOpen(false)}>
                Cancel
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={busy || !name.trim() || !targetUrl.trim() || selectedEvents.size === 0}
              >
                {busy && <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" aria-hidden="true" />}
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
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Copy Signing Secret Now</DialogTitle>
            <DialogDescription>
              This HMAC-SHA256 signing secret is shown only once. Store it securely in your
              receiver to verify X-VectraForge-Signature headers.
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <div className="flex items-center gap-2 rounded-xl border border-primary/30 bg-gold-soft/40 p-3">
              <code className="text-xs font-mono break-all flex-1 text-foreground">
                {revealedSecret}
              </code>
              <Button
                size="sm"
                variant="outline"
                onClick={() => void handleCopySecret()}
                className="shrink-0 rounded-lg cursor-pointer"
              >
                {copiedSecret ? (
                  <>
                    <Check className="w-3.5 h-3.5 mr-1 text-green" aria-hidden="true" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5 mr-1" aria-hidden="true" />
                    Copy
                  </>
                )}
              </Button>
            </div>
          </DialogBody>
          <DialogFooter>
            <Button size="sm" onClick={() => setRevealedSecret(null)}>
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={deleteTarget !== null} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Delete Webhook &ldquo;{deleteTarget?.name}&rdquo;?</DialogTitle>
            <DialogDescription>
              This permanently deletes the webhook and its delivery log history. Any alert rules
              linked to it will be unlinked until reassigned.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setDeleteTarget(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              size="sm"
              disabled={busy || !deleteTarget}
              onClick={async () => {
                if (!deleteTarget) return;
                await onDeleteWebhook(deleteTarget);
                setDeleteTarget(null);
              }}
            >
              Delete Webhook
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
