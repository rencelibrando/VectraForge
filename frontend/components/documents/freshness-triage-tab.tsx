"use client";

import React, { useState } from "react";
import Link from "next/link";
import {
  Archive,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Loader2,
  RotateCcw,
  Search,
  Tag,
  Trash2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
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
import { formatFreshnessBadge } from "@/lib/phase14-ops";
import type {
  KnowledgeBase,
  WorkspaceDocumentHubRow,
  WorkspaceTaxonomyEntry,
} from "@/types/rag-contracts";

interface FreshnessTriageTabProps {
  documents: WorkspaceDocumentHubRow[];
  total: number;
  limit: number;
  offset: number;
  loading: boolean;
  canEdit: boolean;
  busyBulk: boolean;
  knowledgeBases: KnowledgeBase[];
  taxonomy: WorkspaceTaxonomyEntry[];
  triage: string;
  kbFilter: string;
  tagFilter: string;
  aclFilter: string;
  search: string;
  onTriageChange: (value: string) => void;
  onKbFilterChange: (value: string) => void;
  onTagFilterChange: (value: string) => void;
  onAclFilterChange: (value: string) => void;
  onSearchChange: (value: string) => void;
  onPageChange: (nextOffset: number) => void;
  onBulkAction: (
    action: "retry" | "archive" | "activate" | "tag" | "delete",
    items: Array<{ kb_id: string; document_id: string }>,
    tags?: Record<string, string>
  ) => Promise<boolean>;
}

function freshnessPillClass(tone: "ok" | "warn" | "danger" | "muted"): string {
  switch (tone) {
    case "ok":
      return "bg-green-soft text-green border-green/30";
    case "warn":
      return "bg-gold-soft text-primary border-primary/30";
    case "danger":
      return "bg-destructive/10 text-destructive border-destructive/30";
    case "muted":
      return "bg-muted text-muted-foreground border-border";
  }
}

function formatDateShort(iso: string | null): string {
  if (!iso) return "--";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "--";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

export function FreshnessTriageTab({
  documents,
  total,
  limit,
  offset,
  loading,
  canEdit,
  busyBulk,
  knowledgeBases,
  taxonomy,
  triage,
  kbFilter,
  tagFilter,
  aclFilter,
  search,
  onTriageChange,
  onKbFilterChange,
  onTagFilterChange,
  onAclFilterChange,
  onSearchChange,
  onPageChange,
  onBulkAction,
}: FreshnessTriageTabProps) {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [tagDialogOpen, setTagDialogOpen] = useState(false);
  const [tagKeyInput, setTagKeyInput] = useState("");
  const [tagValueInput, setTagValueInput] = useState("");
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  const visibleDocMap = new Map(documents.map((d) => [d.id, d]));
  const activeSelectedDocs = Array.from(selectedIds)
    .map((id) => visibleDocMap.get(id))
    .filter((d): d is WorkspaceDocumentHubRow => Boolean(d));
  const allVisibleSelected =
    documents.length > 0 && documents.every((d) => selectedIds.has(d.id));

  const toggleAllVisible = () => {
    if (allVisibleSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(documents.map((d) => d.id)));
    }
  };

  const toggleOne = (docId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(docId)) next.delete(docId);
      else next.add(docId);
      return next;
    });
  };

  const runBulk = async (
    action: "retry" | "archive" | "activate" | "tag" | "delete",
    tags?: Record<string, string>
  ): Promise<boolean> => {
    if (activeSelectedDocs.length === 0) return false;
    const ok = await onBulkAction(
      action,
      activeSelectedDocs.map((d) => ({ kb_id: d.kb_id, document_id: d.id })),
      tags
    );
    if (ok) setSelectedIds(new Set());
    return ok;
  };

  const tagEntries = taxonomy.filter((e) => e.entry_type === "tag_key");
  const aclEntries = taxonomy.filter((e) => e.entry_type === "acl_group");
  const page = Math.floor(offset / limit) + 1;
  const totalPages = Math.max(1, Math.ceil(total / limit));

  return (
    <div className="space-y-4">
      <Card className="border-border bg-card">
        <CardContent className="p-4 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="relative lg:col-span-2">
              <Search
                className="w-4 h-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <Input
                value={search}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder="Search filename, Knowledge Base, or error message..."
                aria-label="Search workspace documents"
                className="pl-9 rounded-xl"
              />
            </div>

            <SelectField
              ariaLabel="Filter by triage bucket"
              value={triage}
              onValueChange={onTriageChange}
              options={[
                { value: "all", label: "All Documents" },
                { value: "expiring_soon", label: "Expiring Soon" },
                { value: "expired", label: "Expired" },
                { value: "error", label: "Failed Ingestion" },
                { value: "ocr_warnings", label: "OCR Warnings" },
                { value: "archived", label: "Archived" },
                { value: "active", label: "Active & Healthy" },
              ]}
            />

            <SelectField
              ariaLabel="Filter by Knowledge Base"
              value={kbFilter}
              onValueChange={onKbFilterChange}
              options={[
                { value: "all", label: "All Knowledge Bases" },
                ...knowledgeBases.map((kb) => ({ value: kb.id, label: kb.name })),
              ]}
            />

            <SelectField
              ariaLabel="Filter by ACL group"
              value={aclFilter}
              onValueChange={onAclFilterChange}
              options={[
                { value: "all", label: "All ACL Groups" },
                ...aclEntries.map((entry) => ({
                  value: entry.key,
                  label: `${entry.label} (${entry.key})`,
                })),
              ]}
            />
          </div>

          {tagEntries.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <span className="text-xs font-medium text-muted-foreground">Tag filter:</span>
              <div className="w-56">
                <SelectField
                  ariaLabel="Filter by metadata tag key"
                  value={tagFilter}
                  onValueChange={onTagFilterChange}
                  options={[
                    { value: "all", label: "Any Metadata Tag" },
                    ...tagEntries.map((entry) => ({
                      value: entry.key,
                      label: `${entry.label} (${entry.key})`,
                    })),
                  ]}
                />
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {canEdit && activeSelectedDocs.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/30 bg-gold-soft/50 px-4 py-2.5">
          <p className="text-xs font-semibold text-foreground tabular-nums">
            {activeSelectedDocs.length} document{activeSelectedDocs.length === 1 ? "" : "s"} selected across{" "}
            {new Set(activeSelectedDocs.map((d) => d.kb_id)).size} KB(s)
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={busyBulk}
              onClick={() => void runBulk("retry")}
              className="h-7 px-2.5 text-xs rounded-lg cursor-pointer"
            >
              <RotateCcw className="w-3 h-3 mr-1" aria-hidden="true" />
              Retry Failed
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busyBulk}
              onClick={() => setTagDialogOpen(true)}
              className="h-7 px-2.5 text-xs rounded-lg cursor-pointer"
            >
              <Tag className="w-3 h-3 mr-1" aria-hidden="true" />
              Add Tag
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busyBulk}
              onClick={() => void runBulk("archive")}
              className="h-7 px-2.5 text-xs rounded-lg cursor-pointer"
            >
              <Archive className="w-3 h-3 mr-1" aria-hidden="true" />
              Archive
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busyBulk}
              onClick={() => void runBulk("activate")}
              className="h-7 px-2.5 text-xs rounded-lg cursor-pointer"
            >
              <CheckCircle2 className="w-3 h-3 mr-1" aria-hidden="true" />
              Activate
            </Button>
            <Button
              size="sm"
              variant="destructive"
              disabled={busyBulk}
              onClick={() => setConfirmDeleteOpen(true)}
              className="h-7 px-2.5 text-xs rounded-lg cursor-pointer"
            >
              <Trash2 className="w-3 h-3 mr-1" aria-hidden="true" />
              Delete
            </Button>
          </div>
        </div>
      )}

      <Card className="border-border bg-card overflow-hidden">
        <CardContent className="p-0">
          {loading && documents.length === 0 ? (
            <div className="py-16 flex items-center justify-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="w-4 h-4 animate-spin text-primary" aria-hidden="true" />
              Loading workspace corpus...
            </div>
          ) : documents.length === 0 ? (
            <div className="py-16 text-center px-4">
              <p className="text-sm font-medium text-foreground">No documents match this filter</p>
              <p className="text-xs text-muted-foreground mt-1">
                Try switching the triage filter or upload documents inside any Knowledge Base.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border bg-muted/40 text-left text-xs font-medium text-muted-foreground">
                    {canEdit && (
                      <th className="py-3 px-4 w-10">
                        <input
                          type="checkbox"
                          checked={allVisibleSelected}
                          onChange={toggleAllVisible}
                          aria-label="Select all visible documents"
                          className="rounded border-border cursor-pointer"
                        />
                      </th>
                    )}
                    <th className="py-3 px-4">Document</th>
                    <th className="py-3 px-4">Knowledge Base</th>
                    <th className="py-3 px-4">Freshness</th>
                    <th className="py-3 px-4">Ingestion</th>
                    <th className="py-3 px-4">Expires</th>
                    <th className="py-3 px-4">Tags &amp; ACL</th>
                    <th className="py-3 px-4 text-right">Open</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {documents.map((doc) => {
                    const fresh = formatFreshnessBadge(doc.freshness_status);
                    const tagEntriesDoc = Object.entries(doc.tags || {}).slice(0, 2);
                    return (
                      <tr key={doc.id} className="hover:bg-accent/20 transition-colors">
                        {canEdit && (
                          <td className="py-3 px-4">
                            <input
                              type="checkbox"
                              checked={selectedIds.has(doc.id)}
                              onChange={() => toggleOne(doc.id)}
                              aria-label={`Select ${doc.filename}`}
                              className="rounded border-border cursor-pointer"
                            />
                          </td>
                        )}
                        <td className="py-3 px-4 max-w-[280px]">
                          <p className="font-medium text-foreground truncate">{doc.filename}</p>
                          <p className="text-[11px] text-muted-foreground truncate mt-0.5">
                            {doc.error_message
                              ? doc.error_message
                              : doc.warnings.length > 0
                                ? `${doc.warnings.length} OCR warning(s)`
                                : `${doc.chunk_count} chunks`}
                          </p>
                        </td>
                        <td className="py-3 px-4 text-xs text-foreground whitespace-nowrap">
                          {doc.kb_name}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <Badge
                            variant="outline"
                            className={`text-[11px] ${freshnessPillClass(fresh.tone)}`}
                          >
                            {fresh.label}
                          </Badge>
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <Badge
                            variant="outline"
                            className={`text-[11px] capitalize ${
                              doc.status === "error"
                                ? "bg-destructive/10 text-destructive border-destructive/30"
                                : doc.status === "ready"
                                  ? "bg-green-soft text-green border-green/30"
                                  : "bg-muted text-foreground border-border"
                            }`}
                          >
                            {doc.status}
                          </Badge>
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap text-xs text-muted-foreground tabular-nums">
                          {formatDateShort(doc.expires_at)}
                        </td>
                        <td className="py-3 px-4 max-w-[200px]">
                          <div className="flex flex-wrap gap-1">
                            {tagEntriesDoc.map(([k, v]) => (
                              <Badge key={k} variant="outline" className="text-[10px] py-0 px-1.5">
                                {k}={String(v)}
                              </Badge>
                            ))}
                            {doc.allowed_groups.slice(0, 2).map((grp) => (
                              <Badge
                                key={grp}
                                variant="outline"
                                className="text-[10px] py-0 px-1.5 bg-gold-soft text-primary border-primary/25"
                              >
                                acl:{grp}
                              </Badge>
                            ))}
                            {tagEntriesDoc.length === 0 && doc.allowed_groups.length === 0 && (
                              <span className="text-xs text-muted-foreground">--</span>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <Link
                            href={`/knowledge-bases/${doc.kb_id}`}
                            className="inline-flex items-center h-7 px-2 text-xs font-medium rounded-lg text-foreground hover:bg-accent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                          >
                            KB
                            <ExternalLink className="w-3 h-3 ml-1" aria-hidden="true" />
                          </Link>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {total > limit && (
            <div className="flex items-center justify-between border-t border-border px-4 py-3 text-xs text-muted-foreground">
              <span>
                Showing {offset + 1}-{Math.min(offset + documents.length, total)} of {total}{" "}
                documents
              </span>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={offset === 0}
                  onClick={() => onPageChange(Math.max(0, offset - limit))}
                  className="h-7 px-2 rounded-lg cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
                  Prev
                </Button>
                <span className="tabular-nums">
                  Page {page} / {totalPages}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={offset + limit >= total}
                  onClick={() => onPageChange(offset + limit)}
                  className="h-7 px-2 rounded-lg cursor-pointer"
                >
                  Next
                  <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={tagDialogOpen} onOpenChange={setTagDialogOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Tag Selected Documents</DialogTitle>
            <DialogDescription>
              Apply a metadata key-value tag across {activeSelectedDocs.length} selected document(s).
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="bulk-tag-key" className="text-xs font-medium">
                Tag Key
              </Label>
              <Input
                id="bulk-tag-key"
                value={tagKeyInput}
                onChange={(e) => setTagKeyInput(e.target.value)}
                placeholder="e.g. department or region"
                className="rounded-xl"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="bulk-tag-value" className="text-xs font-medium">
                Tag Value
              </Label>
              <Input
                id="bulk-tag-value"
                value={tagValueInput}
                onChange={(e) => setTagValueInput(e.target.value)}
                placeholder="e.g. legal or us-east"
                className="rounded-xl"
              />
            </div>
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setTagDialogOpen(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={!tagKeyInput.trim() || !tagValueInput.trim() || busyBulk}
              onClick={async () => {
                const ok = await runBulk("tag", { [tagKeyInput.trim()]: tagValueInput.trim() });
                if (ok) {
                  setTagKeyInput("");
                  setTagValueInput("");
                  setTagDialogOpen(false);
                }
              }}
            >
              Apply Tag
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={confirmDeleteOpen} onOpenChange={setConfirmDeleteOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Delete Selected Documents?</DialogTitle>
            <DialogDescription>
              This permanently removes {activeSelectedDocs.length} document(s), their chunks, and
              source files from storage.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setConfirmDeleteOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              size="sm"
              disabled={busyBulk}
              onClick={async () => {
                const ok = await runBulk("delete");
                if (ok) setConfirmDeleteOpen(false);
              }}
            >
              Delete Permanently
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
