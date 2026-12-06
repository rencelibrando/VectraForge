"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Archive,
  Clock,
  FileWarning,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import { FreshnessTriageTab } from "@/components/documents/freshness-triage-tab";
import { TaxonomyRegistryTab } from "@/components/documents/taxonomy-registry-tab";
import {
  PageHeader,
  PageShell,
  ReadOnlyNotice,
  StatusBanner,
} from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useWorkspace } from "@/context/workspace-context";
import { ApiError, apiFetch } from "@/lib/api-client";
import type {
  TaxonomyEntryType,
  WorkspaceDocumentHubRow,
  WorkspaceDocumentsOverviewResponse,
  WorkspaceFreshnessKpis,
  WorkspaceTaxonomyEntry,
} from "@/types/rag-contracts";

const PAGE_SIZE = 25;

export default function ContentFreshnessPage() {
  const { activeWorkspaceId, activeRole, canEdit, knowledgeBases } = useWorkspace();
  return (
    <ContentFreshnessContent
      key={activeWorkspaceId || "none"}
      activeWorkspaceId={activeWorkspaceId}
      activeRole={activeRole}
      canEdit={canEdit}
      knowledgeBases={knowledgeBases}
    />
  );
}

function ContentFreshnessContent({
  activeWorkspaceId,
  activeRole,
  canEdit,
  knowledgeBases,
}: Pick<
  ReturnType<typeof useWorkspace>,
  "activeWorkspaceId" | "activeRole" | "canEdit" | "knowledgeBases"
>) {
  const [activeTab, setActiveTab] = useState("triage");
  const [triage, setTriage] = useState("all");
  const [kbFilter, setKbFilter] = useState("all");
  const [tagFilter, setTagFilter] = useState("all");
  const [aclFilter, setAclFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [offset, setOffset] = useState(0);

  const [kpis, setKpis] = useState<WorkspaceFreshnessKpis | null>(null);
  const [documents, setDocuments] = useState<WorkspaceDocumentHubRow[]>([]);
  const [total, setTotal] = useState(0);
  const [taxonomy, setTaxonomy] = useState<WorkspaceTaxonomyEntry[]>([]);
  const [loading, setLoading] = useState(Boolean(activeWorkspaceId));
  const [busyBulk, setBusyBulk] = useState(false);
  const [busyTax, setBusyTax] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; message: string } | null>(
    null
  );
  const reqSeqRef = useRef(0);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search), 250);
    return () => clearTimeout(timer);
  }, [search]);

  const loadAll = useCallback(async () => {
    if (!activeWorkspaceId) return;
    const reqId = ++reqSeqRef.current;
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      qs.set("limit", String(PAGE_SIZE));
      qs.set("offset", String(offset));
      qs.set("triage", triage);
      if (kbFilter !== "all") qs.set("kb_id", kbFilter);
      if (tagFilter !== "all") qs.set("tag_key", tagFilter);
      if (aclFilter !== "all") qs.set("acl_group", aclFilter);
      if (debouncedSearch.trim()) qs.set("search", debouncedSearch.trim());

      const [overviewRes, taxRes] = await Promise.all([
        apiFetch<WorkspaceDocumentsOverviewResponse>(
          `/api/documents/workspace-overview?${qs.toString()}`,
          { workspaceId: activeWorkspaceId }
        ),
        apiFetch<{ entries: WorkspaceTaxonomyEntry[] }>("/api/documents/taxonomy", {
          workspaceId: activeWorkspaceId,
        }),
      ]);

      if (reqId !== reqSeqRef.current) return;
      setKpis(overviewRes.kpis);
      setDocuments(overviewRes.documents);
      setTotal(overviewRes.total);
      setTaxonomy(taxRes.entries || []);
    } catch (err) {
      if (reqId !== reqSeqRef.current) return;
      setFeedback({
        type: "error",
        message: err instanceof ApiError ? err.message : "Failed to load workspace documents.",
      });
    } finally {
      if (reqId === reqSeqRef.current) setLoading(false);
    }
  }, [aclFilter, activeWorkspaceId, debouncedSearch, kbFilter, offset, tagFilter, triage]);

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

  const scopedKnowledgeBases = knowledgeBases.filter((kb) => kb.workspace_id === activeWorkspaceId);

  const handleBulkAction = async (
    action: "retry" | "archive" | "activate" | "tag" | "delete",
    items: Array<{ kb_id: string; document_id: string }>,
    tags?: Record<string, string>
  ): Promise<boolean> => {
    if (!activeWorkspaceId) return false;
    setBusyBulk(true);
    setFeedback(null);
    let succeeded = false;
    try {
      const res = await apiFetch<{ processed: number }>("/api/documents/workspace-bulk", {
        method: "POST",
        workspaceId: activeWorkspaceId,
        json: { action, items, ...(tags ? { tags } : {}) },
      });
      setFeedback({
        type: "success",
        message: `Completed bulk ${action} across ${res.processed} document(s).`,
      });
      succeeded = true;
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof ApiError ? err.message : "Bulk document action failed.",
      });
    } finally {
      await loadAll();
      setBusyBulk(false);
    }
    return succeeded;
  };

  const handleUpsertTaxonomy = async (payload: {
    entry_type: TaxonomyEntryType;
    key: string;
    label: string;
    description: string;
    allowed_values: string[];
  }): Promise<boolean> => {
    if (!activeWorkspaceId) return false;
    setBusyTax(true);
    setFeedback(null);
    try {
      await apiFetch("/api/documents/taxonomy", {
        method: "POST",
        workspaceId: activeWorkspaceId,
        json: payload,
      });
      setFeedback({ type: "success", message: `Saved taxonomy entry "${payload.key}".` });
      await loadAll();
      return true;
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof ApiError ? err.message : "Failed to save taxonomy entry.",
      });
      return false;
    } finally {
      setBusyTax(false);
    }
  };

  const handleDeleteTaxonomy = async (entry: WorkspaceTaxonomyEntry) => {
    if (!activeWorkspaceId) return;
    setBusyTax(true);
    setFeedback(null);
    try {
      await apiFetch(`/api/documents/taxonomy/${entry.id}`, {
        method: "DELETE",
        workspaceId: activeWorkspaceId,
      });
      setFeedback({ type: "success", message: `Deleted taxonomy entry "${entry.key}".` });
      await loadAll();
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof ApiError ? err.message : "Failed to delete taxonomy entry.",
      });
    } finally {
      setBusyTax(false);
    }
  };

  return (
    <PageShell width="wide">
      <PageHeader
        title="Content & Freshness"
        description="Triage expiring, failed, and OCR-flagged documents across every Knowledge Base and govern shared metadata tags and ACL groups."
        actions={
          <Button
            variant="outline"
            size="sm"
            onClick={() => void loadAll()}
            className="rounded-xl cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
            Refresh
          </Button>
        }
      />

      {!canEdit && <ReadOnlyNotice roleLabel={activeRole} scope="documents or taxonomy" />}

      {feedback && (
        <StatusBanner
          variant={feedback.type === "error" ? "error" : "success"}
          onDismiss={() => setFeedback(null)}
        >
          {feedback.message}
        </StatusBanner>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        {[
          {
            key: "expiring_soon",
            label: "Expiring Soon",
            value: kpis?.expiring_soon_count ?? 0,
            icon: Clock,
            tone: "bg-gold-soft text-primary",
          },
          {
            key: "expired",
            label: "Expired",
            value: kpis?.expired_count ?? 0,
            icon: ShieldAlert,
            tone: "bg-destructive/10 text-destructive",
          },
          {
            key: "error",
            label: "Failed",
            value: kpis?.error_count ?? 0,
            icon: AlertTriangle,
            tone: "bg-destructive/10 text-destructive",
          },
          {
            key: "ocr_warnings",
            label: "OCR Warnings",
            value: kpis?.ocr_warnings_count ?? 0,
            icon: FileWarning,
            tone: "bg-gold-soft text-primary",
          },
          {
            key: "archived",
            label: "Archived",
            value: kpis?.archived_count ?? 0,
            icon: Archive,
            tone: "bg-muted text-foreground",
          },
        ].map((item) => (
          <Card
            key={item.key}
            className={`border-border bg-card transition-colors ${
              triage === item.key ? "ring-2 ring-primary/40" : ""
            }`}
          >
            <CardContent className="p-0">
              <button
                type="button"
                aria-pressed={triage === item.key}
                onClick={() => {
                  setTriage(triage === item.key ? "all" : item.key);
                  setOffset(0);
                  setActiveTab("triage");
                }}
                className="w-full p-3.5 flex items-center justify-between text-left cursor-pointer rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                <div>
                  <p className="text-xs font-medium text-muted-foreground">{item.label}</p>
                  <p className="text-xl font-bold text-foreground tabular-nums mt-0.5">
                    {item.value}
                  </p>
                </div>
                <div className={`w-9 h-9 rounded-xl flex items-center justify-center ${item.tone}`}>
                  <item.icon className="w-4 h-4" aria-hidden="true" />
                </div>
              </button>
            </CardContent>
          </Card>
        ))}
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-4">
        <TabsList>
          <TabsTrigger value="triage">
            Freshness Triage ({kpis?.total_documents ?? total})
          </TabsTrigger>
          <TabsTrigger value="taxonomy">Taxonomy &amp; ACL ({taxonomy.length})</TabsTrigger>
        </TabsList>

        <TabsContent value="triage">
          <FreshnessTriageTab
            documents={documents}
            total={total}
            limit={PAGE_SIZE}
            offset={offset}
            loading={loading}
            canEdit={canEdit}
            busyBulk={busyBulk}
            knowledgeBases={scopedKnowledgeBases}
            taxonomy={taxonomy}
            triage={triage}
            kbFilter={kbFilter}
            tagFilter={tagFilter}
            aclFilter={aclFilter}
            search={search}
            onTriageChange={(v) => {
              setTriage(v);
              setOffset(0);
            }}
            onKbFilterChange={(v) => {
              setKbFilter(v);
              setOffset(0);
            }}
            onTagFilterChange={(v) => {
              setTagFilter(v);
              setOffset(0);
            }}
            onAclFilterChange={(v) => {
              setAclFilter(v);
              setOffset(0);
            }}
            onSearchChange={(v) => {
              setSearch(v);
              setOffset(0);
            }}
            onPageChange={setOffset}
            onBulkAction={handleBulkAction}
          />
        </TabsContent>

        <TabsContent value="taxonomy">
          <TaxonomyRegistryTab
            entries={taxonomy}
            canEdit={canEdit}
            busy={busyTax}
            onUpsert={handleUpsertTaxonomy}
            onDelete={handleDeleteTaxonomy}
          />
        </TabsContent>
      </Tabs>
    </PageShell>
  );
}
