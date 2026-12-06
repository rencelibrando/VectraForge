"use client";

import React, { useState } from "react";
import { BellRing, Loader2, Plus, Send, Trash2 } from "lucide-react";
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
      <Card className="border-border bg-card">
        <CardHeader className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3">
          <div>
            <CardTitle className="text-base">Team Alert Rules ({rules.length})</CardTitle>
            <CardDescription>
              Route operational alerts to Slack, Microsoft Teams, Discord, email, or signed
              workspace webhooks.
            </CardDescription>
          </div>
          {canAdmin && (
            <Button
              size="sm"
              onClick={() => {
                setWebhookId(webhooks[0]?.id || "");
                setCreateOpen(true);
              }}
              className="rounded-xl shrink-0 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
              New Alert Rule
            </Button>
          )}
        </CardHeader>
        <CardContent className="space-y-3">
          {loading && rules.length === 0 ? (
            <div className="py-10 flex items-center justify-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="w-4 h-4 animate-spin text-primary" aria-hidden="true" />
              Loading alert rules...
            </div>
          ) : rules.length === 0 ? (
            <div className="py-10 text-center">
              <BellRing className="w-7 h-7 text-muted-foreground mx-auto mb-2" aria-hidden="true" />
              <p className="text-sm font-medium text-foreground">No alert rules configured</p>
              <p className="text-xs text-muted-foreground mt-1">
                Create a rule to notify your team when ingestion fails or evaluation scores drop.
              </p>
            </div>
          ) : (
            rules.map((rule) => (
              <div
                key={rule.id}
                className="rounded-xl border border-border/80 p-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-semibold text-foreground">{rule.name}</span>
                    <Badge
                      variant="outline"
                      className="text-[10px] bg-gold-soft text-primary border-primary/25"
                    >
                      {ALERT_CHANNEL_LABELS[rule.channel_type] || rule.channel_type}
                    </Badge>
                    <Badge variant="outline" className="text-[10px]">
                      {ALERT_RULE_TYPE_LABELS[rule.rule_type] || rule.rule_type}
                    </Badge>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {formatAlertRuleSummary(rule.rule_type, rule.threshold_config)}
                    {rule.channel_target_hint ? ` · Target: ${rule.channel_target_hint}` : ""}
                    {` · Triggered ${rule.trigger_count} time${rule.trigger_count === 1 ? "" : "s"}`}
                  </p>
                </div>

                {canAdmin && (
                  <div className="flex items-center gap-2 shrink-0">
                    <Switch
                      checked={rule.is_enabled}
                      disabled={busy}
                      onCheckedChange={(checked) => void onToggleRule(rule, checked)}
                      aria-label={`Enable alert rule ${rule.name}`}
                    />
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => void onTestRule(rule)}
                      className="h-7 px-2.5 text-xs rounded-lg cursor-pointer"
                    >
                      <Send className="w-3 h-3 mr-1" aria-hidden="true" />
                      Test
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => setDeleteTarget(rule)}
                      aria-label={`Delete alert rule ${rule.name}`}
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

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Create Alert Rule</DialogTitle>
            <DialogDescription>
              Channel URLs and email recipients are encrypted at rest with workspace-bound AES-256
              GCM.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSubmit}>
            <DialogBody className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="ar-name" className="text-xs font-medium">
                  Rule Name
                </Label>
                <Input
                  id="ar-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Notify Slack on Eval Regression"
                  className="rounded-xl"
                  required
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="ar-type" className="text-xs font-medium">
                    Trigger Condition
                  </Label>
                  <SelectField
                    id="ar-type"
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
                        : "https://hooks.slack.com/services/..."
                    }
                    className="rounded-xl"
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
                    className="rounded-xl"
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
                    className="rounded-xl"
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
                    className="rounded-xl"
                  />
                </div>
              )}
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="outline" size="sm" onClick={() => setCreateOpen(false)}>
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
              >
                {busy && <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" aria-hidden="true" />}
                Save Rule
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={deleteTarget !== null} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Delete Alert Rule &ldquo;{deleteTarget?.name}&rdquo;?</DialogTitle>
            <DialogDescription>
              This permanently removes the alert rule from this workspace.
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
                await onDeleteRule(deleteTarget);
                setDeleteTarget(null);
              }}
            >
              Delete Rule
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
