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
import { DataTableShell, FilterToolbar } from "@/components/layout/page-shell";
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

function freshnessVariant(
  tone: "ok" | "warn" | "danger" | "muted"
): "success" | "warning" | "destructive" | "secondary" {
  switch (tone) {
    case "ok":
      return "success";
    case "warn":
      return "warning";
    case "danger":
      return "destructive";
    case "muted":
      return "secondary";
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
      <FilterToolbar className="items-stretch">
        <div className="relative min-w-[220px] flex-1">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search filename, Knowledge Base, or error message…"
            aria-label="Search workspace documents"
            className="bg-card pl-8"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="w-40">
            <SelectField
              ariaLabel="Filter by triage bucket"
              size="sm"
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
          </div>

          <div className="w-44">
            <SelectField
              ariaLabel="Filter by Knowledge Base"
              size="sm"
              value={kbFilter}
              onValueChange={onKbFilterChange}
              options={[
                { value: "all", label: "All Knowledge Bases" },
                ...knowledgeBases.map((kb) => ({ value: kb.id, label: kb.name })),
              ]}
            />
          </div>

          <div className="w-40">
            <SelectField
              ariaLabel="Filter by ACL group"
              size="sm"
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
            <div className="w-44">
              <SelectField
                ariaLabel="Filter by metadata tag key"
                size="sm"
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
          )}
        </div>
      </FilterToolbar>

      {canEdit && activeSelectedDocs.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary/35 bg-card px-4 py-2.5">
          <p className="text-xs font-semibold text-foreground tabular-nums">
            {activeSelectedDocs.length} document{activeSelectedDocs.length === 1 ? "" : "s"}{" "}
            selected across {new Set(activeSelectedDocs.map((d) => d.kb_id)).size} KB(s)
          </p>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="xs"
              variant="outline"
              disabled={busyBulk}
              onClick={() => void runBulk("retry")}
              className="cursor-pointer"
            >
              <RotateCcw aria-hidden="true" />
              Retry Failed
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={busyBulk}
              onClick={() => setTagDialogOpen(true)}
              className="cursor-pointer"
            >
              <Tag aria-hidden="true" />
              Add Tag
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={busyBulk}
              onClick={() => void runBulk("archive")}
              className="cursor-pointer"
            >
              <Archive aria-hidden="true" />
              Archive
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={busyBulk}
              onClick={() => void runBulk("activate")}
              className="cursor-pointer"
            >
              <CheckCircle2 aria-hidden="true" />
              Activate
            </Button>
            <Button
              size="xs"
              variant="destructive"
              disabled={busyBulk}
              onClick={() => setConfirmDeleteOpen(true)}
              className="cursor-pointer"
            >
              <Trash2 aria-hidden="true" />
              Delete
            </Button>
          </div>
        </div>
      )}

      <DataTableShell
        loading={loading && documents.length === 0}
        loadingState={
          <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
            <Loader2 className="size-4 animate-spin text-primary" aria-hidden="true" />
            Loading workspace corpus…
          </div>
        }
        empty={!loading && documents.length === 0}
        emptyState={
          <div className="space-y-1">
            <p className="text-sm font-medium text-foreground">No documents match this filter</p>
            <p className="text-xs text-muted-foreground">
              Try switching the triage filter or upload documents inside any Knowledge Base.
            </p>
          </div>
        }
        footer={
          total > limit ? (
            <>
              <span className="tabular-nums">
                Showing {offset + 1}-{Math.min(offset + documents.length, total)} of {total}{" "}
                documents
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  size="xs"
                  variant="outline"
                  disabled={offset === 0}
                  onClick={() => onPageChange(Math.max(0, offset - limit))}
                  className="cursor-pointer"
                >
                  <ChevronLeft aria-hidden="true" />
                  Prev
                </Button>
                <span className="px-1 font-mono tabular-nums">
                  {page} / {totalPages}
                </span>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={offset + limit >= total}
                  onClick={() => onPageChange(offset + limit)}
                  className="cursor-pointer"
                >
                  Next
                  <ChevronRight aria-hidden="true" />
                </Button>
              </div>
            </>
          ) : undefined
        }
      >
        <table className="w-full min-w-[780px] border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-border bg-muted/30 text-[11px] font-medium text-muted-foreground">
              {canEdit && (
                <th scope="col" className="w-10 px-4 py-2.5">
                  <Checkbox
                    checked={allVisibleSelected}
                    onCheckedChange={toggleAllVisible}
                    aria-label="Select all visible documents"
                  />
                </th>
              )}
              <th scope="col" className="px-4 py-2.5 font-medium">
                Document
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                Knowledge Base
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                Freshness
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                Ingestion
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                Expires
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                Tags &amp; ACL
              </th>
              <th scope="col" className="px-4 py-2.5 text-right font-medium">
                Open
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {documents.map((doc) => {
              const fresh = formatFreshnessBadge(doc.freshness_status);
              const tagEntriesDoc = Object.entries(doc.tags || {}).slice(0, 2);
              return (
                <tr key={doc.id} className="transition-colors hover:bg-muted/40">
                  {canEdit && (
                    <td className="px-4 py-3 align-middle">
                      <Checkbox
                        checked={selectedIds.has(doc.id)}
                        onCheckedChange={() => toggleOne(doc.id)}
                        aria-label={`Select ${doc.filename}`}
                      />
                    </td>
                  )}
                  <td className="max-w-[280px] px-4 py-3 align-middle">
                    <p className="truncate font-medium text-foreground">{doc.filename}</p>
                    <p className="mt-0.5 truncate text-[11px] text-muted-foreground tabular-nums">
                      {doc.error_message
                        ? doc.error_message
                        : doc.warnings.length > 0
                          ? `${doc.warnings.length} OCR warning(s)`
                          : `${doc.chunk_count} chunks`}
                    </p>
                  </td>
                  <td className="px-4 py-3 align-middle whitespace-nowrap text-foreground">
                    {doc.kb_name}
                  </td>
                  <td className="px-4 py-3 align-middle whitespace-nowrap">
                    <Badge variant={freshnessVariant(fresh.tone)}>{fresh.label}</Badge>
                  </td>
                  <td className="px-4 py-3 align-middle whitespace-nowrap">
                    <Badge
                      variant={
                        doc.status === "error"
                          ? "destructive"
                          : doc.status === "ready"
                            ? "success"
                            : "secondary"
                      }
                      className="capitalize"
                    >
                      {doc.status}
                    </Badge>
                  </td>
                  <td className="px-4 py-3 align-middle whitespace-nowrap text-muted-foreground tabular-nums">
                    {formatDateShort(doc.expires_at)}
                  </td>
                  <td className="max-w-[200px] px-4 py-3 align-middle">
                    <div className="flex flex-wrap gap-1">
                      {tagEntriesDoc.map(([k, v]) => (
                        <Badge key={k} variant="outline" className="text-[10px]">
                          {k}={String(v)}
                        </Badge>
                      ))}
                      {doc.allowed_groups.slice(0, 2).map((grp) => (
                        <Badge key={grp} variant="info" className="text-[10px]">
                          acl:{grp}
                        </Badge>
                      ))}
                      {tagEntriesDoc.length === 0 && doc.allowed_groups.length === 0 && (
                        <span className="text-muted-foreground">--</span>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-right align-middle whitespace-nowrap">
                    <Link
                      href={`/knowledge-bases/${doc.kb_id}`}
                      className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
                    >
                      KB
                      <ExternalLink className="size-3" aria-hidden="true" />
                    </Link>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </DataTableShell>

      <Dialog open={tagDialogOpen} onOpenChange={setTagDialogOpen}>
        <DialogContent className="flex flex-col gap-0 overflow-hidden p-0 sm:max-w-md">
          <DialogHeader className="border-b border-border px-5 py-4">
            <DialogTitle>Tag Selected Documents</DialogTitle>
            <DialogDescription>
              Apply a metadata key-value tag across {activeSelectedDocs.length} selected
              document(s).
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-3 px-5 py-4">
            <div className="space-y-1.5">
              <Label htmlFor="bulk-tag-key" className="text-xs font-medium">
                Tag Key
              </Label>
              <Input
                id="bulk-tag-key"
                value={tagKeyInput}
                onChange={(e) => setTagKeyInput(e.target.value)}
                placeholder="e.g. department or region"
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
              />
            </div>
          </DialogBody>
          <DialogFooter className="mx-0 mb-0 px-5 py-3.5">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setTagDialogOpen(false)}
              className="cursor-pointer"
            >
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
              className="cursor-pointer"
            >
              Apply Tag
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirmDeleteOpen} onOpenChange={setConfirmDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Selected Documents?</AlertDialogTitle>
            <AlertDialogDescription>
              This permanently removes {activeSelectedDocs.length} document(s), their chunks, and
              source files from storage.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busyBulk}>Cancel</AlertDialogCancel>
            <Button
              variant="destructive"
              size="sm"
              disabled={busyBulk}
              onClick={async () => {
                const ok = await runBulk("delete");
                if (ok) setConfirmDeleteOpen(false);
              }}
              className="cursor-pointer"
            >
              Delete Permanently
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
