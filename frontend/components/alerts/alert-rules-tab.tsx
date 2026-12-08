"use client";

import React, { useState } from "react";
import { BellRing, Loader2, Plus, Send, Trash2 } from "lucide-react";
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
  ALERT_CHANNEL_LABELS,
  ALERT_RULE_TYPE_LABELS,
  formatAlertRuleSummary,
} from "@/lib/phase14-ops";
import type {
  AlertChannelType,
  AlertRuleType,
  WorkspaceAlertRule,
  WorkspaceWebhook,
} from "@/types/rag-contracts";

interface AlertRulesTabProps {
  rules: WorkspaceAlertRule[];
  webhooks: WorkspaceWebhook[];
  loading: boolean;
  canAdmin: boolean;
  busy: boolean;
  onCreateRule: (payload: {
    name: string;
    rule_type: AlertRuleType;
    channel_type: AlertChannelType;
    webhook_id?: string | null;
    channel_target?: string;
    threshold_config: Record<string, unknown>;
  }) => Promise<boolean>;
  onToggleRule: (rule: WorkspaceAlertRule, enabled: boolean) => Promise<void>;
  onTestRule: (rule: WorkspaceAlertRule) => Promise<void>;
  onDeleteRule: (rule: WorkspaceAlertRule) => Promise<void>;
}

const RULE_TYPE_OPTIONS: Array<{ value: AlertRuleType; label: string }> = [
  { value: "document_failed", label: "Document Ingestion Failure" },
  { value: "document_expiring", label: "Document Expiring Soon" },
  { value: "eval_regressed", label: "Evaluation Regression" },
  { value: "kb_reindexed", label: "KB Re-Index Completed" },
  { value: "rate_limit_spike", label: "API Rate Limit Spike" },
];

const CHANNEL_TYPE_OPTIONS: Array<{ value: AlertChannelType; label: string }> = [
  { value: "slack", label: "Slack Incoming Webhook" },
  { value: "teams", label: "Microsoft Teams Webhook" },
  { value: "discord", label: "Discord Webhook" },
  { value: "webhook", label: "Existing Outbound Webhook" },
  { value: "email", label: "Email Recipient" },
];

export function AlertRulesTab({
  rules,
  webhooks,
  loading,
  canAdmin,
  busy,
  onCreateRule,
  onToggleRule,
  onTestRule,
  onDeleteRule,
}: AlertRulesTabProps) {
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [ruleType, setRuleType] = useState<AlertRuleType>("eval_regressed");
  const [channelType, setChannelType] = useState<AlertChannelType>("slack");
  const [webhookId, setWebhookId] = useState("");
  const [channelTarget, setChannelTarget] = useState("");
  const [minDropPct, setMinDropPct] = useState("5");
  const [daysBefore, setDaysBefore] = useState("14");
  const [min429, setMin429] = useState("10");
  const [deleteTarget, setDeleteTarget] = useState<WorkspaceAlertRule | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    const thresholdConfig: Record<string, unknown> = {};
    if (ruleType === "eval_regressed") {
      thresholdConfig.min_drop_pct = Math.max(1, Number(minDropPct) || 5);
      thresholdConfig.metric = "faithfulness";
    } else if (ruleType === "document_expiring") {
      thresholdConfig.days_before = Math.max(1, Number(daysBefore) || 14);
    } else if (ruleType === "rate_limit_spike") {
      thresholdConfig.min_429_per_min = Math.max(1, Number(min429) || 10);
    }

    const ok = await onCreateRule({
      name: name.trim(),
      rule_type: ruleType,
      channel_type: channelType,
      ...(channelType === "webhook"
        ? { webhook_id: webhookId || webhooks[0]?.id || null }
        : { channel_target: channelTarget.trim() }),
      threshold_config: thresholdConfig,
    });
    if (ok) {
      setName("");
      setChannelTarget("");
      setCreateOpen(false);
    }
  };

  return (
    <div className="space-y-4">
      <DataTableShell
        header={
          <>
            <div>
              <h2 className="text-xs font-semibold text-foreground tabular-nums">
                Team Alert Rules ({rules.length})
              </h2>
              <p className="text-[11px] text-muted-foreground">
                Route operational alerts to Slack, Microsoft Teams, Discord, email, or signed
                workspace webhooks.
              </p>
            </div>
            {canAdmin && (
              <Button
                size="xs"
                onClick={() => {
                  setWebhookId(webhooks[0]?.id || "");
                  setCreateOpen(true);
                }}
                className="shrink-0 cursor-pointer"
              >
                <Plus aria-hidden="true" />
                New Alert Rule
              </Button>
            )}
          </>
        }
        loading={loading && rules.length === 0}
        loadingState={
          <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
            <Loader2 className="size-4 animate-spin text-primary" aria-hidden="true" />
            Loading alert rules…
          </div>
        }
        empty={!loading && rules.length === 0}
        emptyState={
          <div className="mx-auto flex max-w-md flex-col items-center gap-1.5">
            <BellRing className="size-6 text-muted-foreground" aria-hidden="true" />
            <p className="text-sm font-medium text-foreground">No alert rules configured</p>
            <p className="text-xs text-muted-foreground">
              Create a rule to notify your team when ingestion fails or evaluation scores drop.
            </p>
          </div>
        }
      >
        <div className="divide-y divide-border">
          {rules.map((rule) => (
            <div
              key={rule.id}
              className="flex flex-col justify-between gap-3 px-4 py-3.5 transition-colors hover:bg-muted/30 lg:flex-row lg:items-center"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[13px] font-semibold text-foreground">{rule.name}</span>
                  <Badge variant="secondary">
                    {ALERT_CHANNEL_LABELS[rule.channel_type] || rule.channel_type}
                  </Badge>
                  <Badge variant="outline">
                    {ALERT_RULE_TYPE_LABELS[rule.rule_type] || rule.rule_type}
                  </Badge>
                </div>
                <p className="text-xs text-muted-foreground tabular-nums">
                  {formatAlertRuleSummary(rule.rule_type, rule.threshold_config)}
                  {rule.channel_target_hint ? ` · Target: ${rule.channel_target_hint}` : ""}
                  {` · Triggered ${rule.trigger_count} time${rule.trigger_count === 1 ? "" : "s"}`}
                </p>
              </div>

              {canAdmin && (
                <div className="flex shrink-0 items-center gap-1.5">
                  <Switch
                    size="sm"
                    checked={rule.is_enabled}
                    disabled={busy}
                    onCheckedChange={(checked) => void onToggleRule(rule, checked)}
                    aria-label={`Enable alert rule ${rule.name}`}
                  />
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void onTestRule(rule)}
                    className="cursor-pointer"
                  >
                    <Send aria-hidden="true" />
                    Test
                  </Button>
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => setDeleteTarget(rule)}
                    aria-label={`Delete alert rule ${rule.name}`}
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

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="flex flex-col gap-0 overflow-hidden p-0 sm:max-w-lg">
          <DialogHeader className="border-b border-border px-5 py-4">
            <DialogTitle>Create Alert Rule</DialogTitle>
            <DialogDescription>
              Channel URLs and email recipients are encrypted at rest with workspace-bound AES-256
              GCM.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <DialogBody className="space-y-3.5 px-5 py-4">
              <div className="space-y-1.5">
                <Label htmlFor="ar-name" className="text-xs font-medium">
                  Rule Name
                </Label>
                <Input
                  id="ar-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Notify Slack on Eval Regression"
                  required
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="ar-type" className="text-xs font-medium">
                    Trigger Condition
                  </Label>
                  <SelectField
                    id="ar-type"
                    size="sm"
                    value={ruleType}
                    onValueChange={(v) => setRuleType(v as AlertRuleType)}
                    options={RULE_TYPE_OPTIONS}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ar-channel" className="text-xs font-medium">
                    Channel
                  </Label>
                  <SelectField
                    id="ar-channel"
                    size="sm"
                    value={channelType}
                    onValueChange={(v) => setChannelType(v as AlertChannelType)}
                    options={CHANNEL_TYPE_OPTIONS}
                  />
                </div>
              </div>

              {channelType === "webhook" ? (
                <div className="space-y-1.5">
                  <Label htmlFor="ar-webhook" className="text-xs font-medium">
                    Linked Outbound Webhook
                  </Label>
                  {webhooks.length === 0 ? (
                    <p className="text-xs text-destructive">
                      Create an outbound webhook first to link it to an alert rule.
                    </p>
                  ) : (
                    <SelectField
                      id="ar-webhook"
                      size="sm"
                      value={webhookId || webhooks[0]?.id || ""}
                      onValueChange={setWebhookId}
                      options={webhooks.map((w) => ({ value: w.id, label: w.name }))}
                    />
                  )}
                </div>
              ) : (
                <div className="space-y-1.5">
                  <Label htmlFor="ar-target" className="text-xs font-medium">
                    {channelType === "email" ? "Recipient Email" : "Channel Webhook URL"}
                  </Label>
                  <Input
                    id="ar-target"
                    type={channelType === "email" ? "email" : "url"}
                    value={channelTarget}
                    onChange={(e) => setChannelTarget(e.target.value)}
                    placeholder={
                      channelType === "email"
                        ? "ops-alerts@company.com"
                        : "https://hooks.slack.com/services/…"
                    }
                    required
                  />
                </div>
              )}

              {ruleType === "eval_regressed" && (
                <div className="space-y-1.5">
                  <Label htmlFor="ar-drop" className="text-xs font-medium">
                    Minimum Faithfulness Drop (%)
                  </Label>
                  <Input
                    id="ar-drop"
                    type="number"
                    min={1}
                    max={100}
                    value={minDropPct}
                    onChange={(e) => setMinDropPct(e.target.value)}
                    className="tabular-nums"
                  />
                </div>
              )}

              {ruleType === "document_expiring" && (
                <div className="space-y-1.5">
                  <Label htmlFor="ar-days" className="text-xs font-medium">
                    Warning Lead Time (Days)
                  </Label>
                  <Input
                    id="ar-days"
                    type="number"
                    min={1}
                    max={365}
                    value={daysBefore}
                    onChange={(e) => setDaysBefore(e.target.value)}
                    className="tabular-nums"
                  />
                </div>
              )}

              {ruleType === "rate_limit_spike" && (
                <div className="space-y-1.5">
                  <Label htmlFor="ar-429" className="text-xs font-medium">
                    429 Requests / Minute Threshold
                  </Label>
                  <Input
                    id="ar-429"
                    type="number"
                    min={1}
                    max={10000}
                    value={min429}
                    onChange={(e) => setMin429(e.target.value)}
                    className="tabular-nums"
                  />
                </div>
              )}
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
                disabled={
                  busy ||
                  !name.trim() ||
                  (channelType === "webhook" ? webhooks.length === 0 : !channelTarget.trim())
                }
                className="cursor-pointer"
              >
                {busy && <Loader2 className="animate-spin" aria-hidden="true" />}
                Save Rule
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Alert Rule &ldquo;{deleteTarget?.name}&rdquo;?</AlertDialogTitle>
            <AlertDialogDescription>
              This permanently removes the alert rule from this workspace.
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
                await onDeleteRule(deleteTarget);
                setDeleteTarget(null);
              }}
              className="cursor-pointer"
            >
              Delete Rule
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
