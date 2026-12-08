"use client";

import React, { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Activity, AlertTriangle, BellRing, RefreshCw, Webhook } from "lucide-react";
import { AlertRulesTab } from "@/components/alerts/alert-rules-tab";
import { WebhooksTab } from "@/components/alerts/webhooks-tab";
import {
  MetricStrip,
  MetricStripItem,
  PageHeader,
  PageShell,
  ReadOnlyNotice,
  StatusBanner,
} from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useWorkspace } from "@/context/workspace-context";
import { ApiError, apiFetch } from "@/lib/api-client";
import type {
  AlertChannelType,
  AlertRuleType,
  WebhookDelivery,
  WorkspaceAlertRule,
  WorkspaceWebhook,
} from "@/types/rag-contracts";

export default function AlertsWebhooksPage() {
  const { activeWorkspaceId, activeRole, canAdmin } = useWorkspace();
  return (
    <Suspense fallback={null}>
      <AlertsWebhooksContent
        key={activeWorkspaceId || "none"}
        activeWorkspaceId={activeWorkspaceId}
        activeRole={activeRole}
        canAdmin={canAdmin}
      />
    </Suspense>
  );
}

function AlertsWebhooksContent({
  activeWorkspaceId,
  activeRole,
  canAdmin,
}: Pick<ReturnType<typeof useWorkspace>, "activeWorkspaceId" | "activeRole" | "canAdmin">) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const initialTab = searchParams.get("tab") === "rules" ? "rules" : "webhooks";

  const [activeTab, setActiveTab] = useState(initialTab);
  const [webhooks, setWebhooks] = useState<WorkspaceWebhook[]>([]);
  const [deliveries, setDeliveries] = useState<WebhookDelivery[]>([]);
  const [deliverySummary, setDeliverySummary] = useState<{
    total: number;
    delivered_count: number;
    failed_count: number;
    pending_count: number;
  }>({ total: 0, delivered_count: 0, failed_count: 0, pending_count: 0 });
  const [rules, setRules] = useState<WorkspaceAlertRule[]>([]);
  const [deliveryStatusFilter, setDeliveryStatusFilter] = useState("all");
  const [loading, setLoading] = useState(Boolean(activeWorkspaceId));
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; message: string } | null>(
    null
  );
  const reqSeqRef = useRef(0);

  const handleTabChange = (next: string) => {
    setActiveTab(next);
    const params = new URLSearchParams(searchParams.toString());
    if (next === "webhooks") params.delete("tab");
    else params.set("tab", next);
    const qs = params.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };

  const loadAll = useCallback(async () => {
    if (!activeWorkspaceId) return;
    const reqId = ++reqSeqRef.current;
    setLoading(true);
    try {
      const qs = new URLSearchParams({ limit: "30" });
      if (deliveryStatusFilter !== "all") qs.set("status", deliveryStatusFilter);

      const [whRes, delRes, rulesRes] = await Promise.all([
        apiFetch<{ webhooks: WorkspaceWebhook[] }>("/api/webhooks", {
          workspaceId: activeWorkspaceId,
        }),
        apiFetch<{
          deliveries: WebhookDelivery[];
          summary?: {
            total: number;
            delivered_count: number;
            failed_count: number;
            pending_count: number;
          };
        }>(`/api/webhooks/deliveries?${qs.toString()}`, {
          workspaceId: activeWorkspaceId,
        }),
        apiFetch<{ rules: WorkspaceAlertRule[] }>("/api/alerts", {
          workspaceId: activeWorkspaceId,
        }),
      ]);

      if (reqId !== reqSeqRef.current) return;
      setWebhooks(whRes.webhooks || []);
      setDeliveries(delRes.deliveries || []);
      if (delRes.summary) {
        setDeliverySummary(delRes.summary);
      }
      setRules(rulesRes.rules || []);
    } catch (err) {
      if (reqId !== reqSeqRef.current) return;
      setFeedback({
        type: "error",
        message: err instanceof ApiError ? err.message : "Failed to load alerts and webhooks.",
      });
    } finally {
      if (reqId === reqSeqRef.current) setLoading(false);
    }
  }, [activeWorkspaceId, deliveryStatusFilter]);

  useEffect(() => {
    let active = true;
    const run = async () => {
      if (!active) return;
      await loadAll();
    };
    void run();
    return () => {
      active = false;
    };
  }, [loadAll]);

  const handleCreateWebhook = async (payload: {
    name: string;
    target_url: string;
    subscribed_events: string[];
  }): Promise<string | null> => {
    if (!activeWorkspaceId) return null;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{ webhook: WorkspaceWebhook; signing_secret: string }>(
        "/api/webhooks",
        {
          method: "POST",
          workspaceId: activeWorkspaceId,
          json: payload,
        }
      );
      setFeedback({ type: "success", message: `Created outbound webhook "${res.webhook.name}".` });
      await loadAll();
      return res.signing_secret;
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof ApiError ? err.message : "Failed to create webhook.",
      });
      return null;
    } finally {
      setBusy(false);
    }
  };

  const handleToggleWebhook = async (hook: WorkspaceWebhook, enabled: boolean) => {
    if (!activeWorkspaceId) return;
    setBusy(true);
    setFeedback(null);
    try {
      await apiFetch(`/api/webhooks/${hook.id}`, {
        method: "PATCH",
        workspaceId: activeWorkspaceId,
        json: { is_enabled: enabled },
      });
      await loadAll();
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof ApiError ? err.message : "Failed to update webhook.",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRotateSecret = async (hook: WorkspaceWebhook): Promise<string | null> => {
    if (!activeWorkspaceId) return null;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{ webhook: WorkspaceWebhook; signing_secret?: string }>(
        `/api/webhooks/${hook.id}`,
        {
          method: "PATCH",
          workspaceId: activeWorkspaceId,
          json: { rotate_secret: true },
        }
      );
      setFeedback({ type: "success", message: `Rotated signing secret for "${hook.name}".` });
      await loadAll();
      return res.signing_secret || null;
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof ApiError ? err.message : "Failed to rotate webhook secret.",
      });
      return null;
    } finally {
      setBusy(false);
    }
  };

  const handleTestWebhook = async (hook: WorkspaceWebhook) => {
    if (!activeWorkspaceId) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{ delivery: WebhookDelivery }>(`/api/webhooks/${hook.id}/test`, {
        method: "POST",
        workspaceId: activeWorkspaceId,
      });
      setFeedback({
        type: res.delivery.status === "delivered" ? "success" : "error",
        message:
          res.delivery.status === "delivered"
            ? `Test delivery succeeded (HTTP ${res.delivery.http_status}).`
            : `Test delivery failed: ${res.delivery.error_message || "unreachable endpoint"}.`,
      });
      await loadAll();
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof ApiError ? err.message : "Failed to test webhook.",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteWebhook = async (hook: WorkspaceWebhook) => {
    if (!activeWorkspaceId) return;
    setBusy(true);
    setFeedback(null);
    try {
      await apiFetch(`/api/webhooks/${hook.id}`, {
        method: "DELETE",
        workspaceId: activeWorkspaceId,
      });
      setFeedback({ type: "success", message: `Deleted webhook "${hook.name}".` });
      await loadAll();
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof ApiError ? err.message : "Failed to delete webhook.",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRetryDelivery = async (delivery: WebhookDelivery) => {
    if (!activeWorkspaceId) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{ delivery: WebhookDelivery }>(
        `/api/webhooks/deliveries/${delivery.id}/retry`,
        {
          method: "POST",
          workspaceId: activeWorkspaceId,
        }
      );
      setFeedback({
        type: res.delivery.status === "delivered" ? "success" : "error",
        message:
          res.delivery.status === "delivered"
            ? `Retry delivered (HTTP ${res.delivery.http_status}).`
            : `Retry failed: ${res.delivery.error_message || "endpoint error"}.`,
      });
      await loadAll();
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof ApiError ? err.message : "Failed to retry delivery.",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleCreateRule = async (payload: {
    name: string;
    rule_type: AlertRuleType;
    channel_type: AlertChannelType;
    webhook_id?: string | null;
    channel_target?: string;
    threshold_config: Record<string, unknown>;
  }): Promise<boolean> => {
    if (!activeWorkspaceId) return false;
    setBusy(true);
    setFeedback(null);
    try {
      await apiFetch("/api/alerts", {
        method: "POST",
        workspaceId: activeWorkspaceId,
        json: payload,
      });
      setFeedback({ type: "success", message: `Created alert rule "${payload.name}".` });
      await loadAll();
      return true;
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof ApiError ? err.message : "Failed to create alert rule.",
      });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const handleToggleRule = async (rule: WorkspaceAlertRule, enabled: boolean) => {
    if (!activeWorkspaceId) return;
    setBusy(true);
    setFeedback(null);
    try {
      await apiFetch(`/api/alerts/${rule.id}`, {
        method: "PATCH",
        workspaceId: activeWorkspaceId,
        json: { is_enabled: enabled },
      });
      await loadAll();
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof ApiError ? err.message : "Failed to update alert rule.",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleTestRule = async (rule: WorkspaceAlertRule) => {
    if (!activeWorkspaceId) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{ delivered: boolean; error_message?: string | null }>(
        `/api/alerts/${rule.id}/test`,
        {
          method: "POST",
          workspaceId: activeWorkspaceId,
        }
      );
      setFeedback({
        type: res.delivered ? "success" : "error",
        message: res.delivered
          ? `Test notification dispatched for "${rule.name}".`
          : `Test notification failed: ${res.error_message || "channel error"}.`,
      });
      await loadAll();
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof ApiError ? err.message : "Failed to test alert rule.",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteRule = async (rule: WorkspaceAlertRule) => {
    if (!activeWorkspaceId) return;
    setBusy(true);
    setFeedback(null);
    try {
      await apiFetch(`/api/alerts/${rule.id}`, {
        method: "DELETE",
        workspaceId: activeWorkspaceId,
      });
      setFeedback({ type: "success", message: `Deleted alert rule "${rule.name}".` });
      await loadAll();
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof ApiError ? err.message : "Failed to delete alert rule.",
      });
    } finally {
      setBusy(false);
    }
  };

  const enabledWebhooks = webhooks.filter((w) => w.is_enabled).length;
  const enabledRules = rules.filter((r) => r.is_enabled).length;
  const totalDeliveries = deliverySummary.total;
  const failedDeliveries = deliverySummary.failed_count;

  return (
    <PageShell width="wide">
      <PageHeader
        title="Alerts & Webhooks"
        description="Configure signed outbound webhooks, inspect delivery logs, and route ingestion or evaluation regression alerts to Slack, Teams, Discord, or email."
        actions={
          <Button
            variant="outline"
            size="sm"
            onClick={() => void loadAll()}
            className="cursor-pointer"
          >
            <RefreshCw className={loading ? "animate-spin" : undefined} aria-hidden="true" />
            Refresh
          </Button>
        }
      />

      {!canAdmin && (
        <ReadOnlyNotice
          roleLabel={activeRole}
          scope="outbound webhooks or alert rules (admin/owner required)"
        />
      )}

      {feedback && (
        <StatusBanner
          variant={feedback.type === "error" ? "error" : "success"}
          onDismiss={() => setFeedback(null)}
        >
          {feedback.message}
        </StatusBanner>
      )}

      <MetricStrip columns={4}>
        <MetricStripItem
          label="Active Webhooks"
          value={`${enabledWebhooks} / ${webhooks.length}`}
          subtext="HMAC-SHA256 signed"
          icon={<Webhook className="size-3.5" aria-hidden="true" />}
        />
        <MetricStripItem
          label="Active Alert Rules"
          value={`${enabledRules} / ${rules.length}`}
          subtext="Multi-channel routing"
          icon={<BellRing className="size-3.5" aria-hidden="true" />}
        />
        <MetricStripItem
          label="Total Deliveries"
          value={totalDeliveries.toLocaleString()}
          subtext={`${deliverySummary.delivered_count} delivered workspace-wide`}
          icon={<Activity className="size-3.5" aria-hidden="true" />}
        />
        <MetricStripItem
          label="Failed Deliveries"
          value={failedDeliveries.toLocaleString()}
          valueClassName={failedDeliveries > 0 ? "text-destructive" : undefined}
          subtext="Retryable from delivery log"
          icon={<AlertTriangle className="size-3.5" aria-hidden="true" />}
        />
      </MetricStrip>

      <Tabs value={activeTab} onValueChange={handleTabChange}>
        <TabsList>
          <TabsTrigger value="webhooks">Outbound Webhooks ({webhooks.length})</TabsTrigger>
          <TabsTrigger value="rules">Alert Rules ({rules.length})</TabsTrigger>
        </TabsList>

        <TabsContent value="webhooks">
          <WebhooksTab
            webhooks={webhooks}
            deliveries={deliveries}
            loading={loading}
            canAdmin={canAdmin}
            busy={busy}
            deliveryStatusFilter={deliveryStatusFilter}
            onDeliveryStatusFilterChange={setDeliveryStatusFilter}
            onCreateWebhook={handleCreateWebhook}
            onToggleWebhook={handleToggleWebhook}
            onRotateSecret={handleRotateSecret}
            onTestWebhook={handleTestWebhook}
            onDeleteWebhook={handleDeleteWebhook}
            onRetryDelivery={handleRetryDelivery}
          />
        </TabsContent>

        <TabsContent value="rules">
          <AlertRulesTab
            rules={rules}
            webhooks={webhooks}
            loading={loading}
            canAdmin={canAdmin}
            busy={busy}
            onCreateRule={handleCreateRule}
            onToggleRule={handleToggleRule}
            onTestRule={handleTestRule}
            onDeleteRule={handleDeleteRule}
          />
        </TabsContent>
      </Tabs>
    </PageShell>
  );
}
