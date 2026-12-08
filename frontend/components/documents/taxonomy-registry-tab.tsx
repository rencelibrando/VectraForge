"use client";

import React, { useState } from "react";
import { Loader2, Plus, Shield, Tag, Trash2 } from "lucide-react";
import {
  DataTableShell,
  SectionGroup,
  SectionRow,
} from "@/components/layout/page-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select";
import { parseCsvList } from "@/lib/phase14-ops";
import type { TaxonomyEntryType, WorkspaceTaxonomyEntry } from "@/types/rag-contracts";

interface TaxonomyRegistryTabProps {
  entries: WorkspaceTaxonomyEntry[];
  canEdit: boolean;
  busy: boolean;
  onUpsert: (payload: {
    entry_type: TaxonomyEntryType;
    key: string;
    label: string;
    description: string;
    allowed_values: string[];
  }) => Promise<boolean>;
  onDelete: (entry: WorkspaceTaxonomyEntry) => Promise<void>;
}

export function TaxonomyRegistryTab({
  entries,
  canEdit,
  busy,
  onUpsert,
  onDelete,
}: TaxonomyRegistryTabProps) {
  const [entryType, setEntryType] = useState<TaxonomyEntryType>("tag_key");
  const [keyInput, setKeyInput] = useState("");
  const [labelInput, setLabelInput] = useState("");
  const [descriptionInput, setDescriptionInput] = useState("");
  const [allowedValuesInput, setAllowedValuesInput] = useState("");

  const tagEntries = entries.filter((e) => e.entry_type === "tag_key");
  const aclEntries = entries.filter((e) => e.entry_type === "acl_group");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!keyInput.trim()) return;
    const ok = await onUpsert({
      entry_type: entryType,
      key: keyInput.trim(),
      label: labelInput.trim() || keyInput.trim(),
      description: descriptionInput.trim(),
      allowed_values: entryType === "tag_key" ? parseCsvList(allowedValuesInput) : [],
    });
    if (ok) {
      setKeyInput("");
      setLabelInput("");
      setDescriptionInput("");
      setAllowedValuesInput("");
    }
  };

  return (
    <SectionGroup>
      {canEdit && (
        <SectionRow
          title="Register Tag Key or ACL Group"
          description="Standardize document metadata tags and access-control group identifiers across every Knowledge Base in this workspace."
        >
          <form onSubmit={handleSubmit} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="tax-type" className="text-xs font-medium">
                Registry Type
              </Label>
              <SelectField
                id="tax-type"
                size="sm"
                value={entryType}
                onValueChange={(v) => setEntryType(v as TaxonomyEntryType)}
                options={[
                  { value: "tag_key", label: "Metadata Tag Key" },
                  { value: "acl_group", label: "ACL Access Group" },
                ]}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="tax-key" className="text-xs font-medium">
                Identifier Key
              </Label>
              <Input
                id="tax-key"
                value={keyInput}
                onChange={(e) => setKeyInput(e.target.value)}
                placeholder={entryType === "tag_key" ? "e.g. department" : "e.g. finance-team"}
                required
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="tax-label" className="text-xs font-medium">
                Display Label
              </Label>
              <Input
                id="tax-label"
                value={labelInput}
                onChange={(e) => setLabelInput(e.target.value)}
                placeholder={entryType === "tag_key" ? "Department" : "Finance Team"}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="tax-values" className="text-xs font-medium">
                {entryType === "tag_key" ? "Allowed Values (CSV, optional)" : "Description"}
              </Label>
              {entryType === "tag_key" ? (
                <Input
                  id="tax-values"
                  value={allowedValuesInput}
                  onChange={(e) => setAllowedValuesInput(e.target.value)}
                  placeholder="legal, finance, support"
                />
              ) : (
                <Input
                  id="tax-values"
                  value={descriptionInput}
                  onChange={(e) => setDescriptionInput(e.target.value)}
                  placeholder="Who should belong to this ACL group"
                />
              )}
            </div>

            {entryType === "tag_key" && (
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="tax-desc" className="text-xs font-medium">
                  Description (optional)
                </Label>
                <Input
                  id="tax-desc"
                  value={descriptionInput}
                  onChange={(e) => setDescriptionInput(e.target.value)}
                  placeholder="Guidance for editors tagging documents with this key"
                />
              </div>
            )}

            <div className="sm:col-span-2">
              <Button
                type="submit"
                size="sm"
                disabled={busy || !keyInput.trim()}
                className="cursor-pointer"
              >
                {busy ? (
                  <Loader2 className="animate-spin" aria-hidden="true" />
                ) : (
                  <Plus aria-hidden="true" />
                )}
                Save Entry
              </Button>
            </div>
          </form>
        </SectionRow>
      )}

      <SectionRow
        title="Metadata Tag Keys"
        description="Canonical tag keys shared across Knowledge Bases for consistent metadata filtering."
        badge={
          <Badge variant="secondary" className="font-mono tabular-nums">
            {tagEntries.length}
          </Badge>
        }
      >
        <DataTableShell
          empty={tagEntries.length === 0}
          emptyState={
            <p className="text-xs text-muted-foreground">No canonical tag keys defined yet.</p>
          }
        >
          <div className="divide-y divide-border">
            {tagEntries.map((entry) => (
              <div
                key={entry.id}
                className="flex items-start justify-between gap-3 px-4 py-3 transition-colors hover:bg-muted/30"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Tag className="size-3.5 text-muted-foreground" aria-hidden="true" />
                    <span className="text-[13px] font-semibold text-foreground">{entry.label}</span>
                    <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                      {entry.key}
                    </code>
                  </div>
                  {entry.description && (
                    <p className="text-xs text-muted-foreground">{entry.description}</p>
                  )}
                  {entry.allowed_values.length > 0 && (
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {entry.allowed_values.map((val) => (
                        <Badge key={val} variant="outline" className="text-[10px]">
                          {val}
                        </Badge>
                      ))}
                    </div>
                  )}
                </div>
                {canEdit && (
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => void onDelete(entry)}
                    aria-label={`Delete tag key ${entry.key}`}
                    className="shrink-0 cursor-pointer text-muted-foreground hover:text-destructive"
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                )}
              </div>
            ))}
          </div>
        </DataTableShell>
      </SectionRow>

      <SectionRow
        title="ACL Access Groups"
        description="Standard access-control groups for document-level retrieval filtering."
        badge={
          <Badge variant="secondary" className="font-mono tabular-nums">
            {aclEntries.length}
          </Badge>
        }
      >
        <DataTableShell
          empty={aclEntries.length === 0}
          emptyState={
            <p className="text-xs text-muted-foreground">No ACL access groups registered yet.</p>
          }
        >
          <div className="divide-y divide-border">
            {aclEntries.map((entry) => (
              <div
                key={entry.id}
                className="flex items-start justify-between gap-3 px-4 py-3 transition-colors hover:bg-muted/30"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Shield className="size-3.5 text-muted-foreground" aria-hidden="true" />
                    <span className="text-[13px] font-semibold text-foreground">{entry.label}</span>
                    <Badge variant="info" className="font-mono text-[10px]">
                      {entry.key}
                    </Badge>
                  </div>
                  {entry.description && (
                    <p className="text-xs text-muted-foreground">{entry.description}</p>
                  )}
                </div>
                {canEdit && (
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => void onDelete(entry)}
                    aria-label={`Delete ACL group ${entry.key}`}
                    className="shrink-0 cursor-pointer text-muted-foreground hover:text-destructive"
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                )}
              </div>
            ))}
          </div>
        </DataTableShell>
      </SectionRow>
    </SectionGroup>
  );
}
