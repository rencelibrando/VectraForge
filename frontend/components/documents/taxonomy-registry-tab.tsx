"use client";

import React, { useState } from "react";
import { Loader2, Plus, Shield, Tag, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
    <div className="space-y-4">
      {canEdit && (
        <Card className="border-border bg-card">
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Register Metadata Tag Key or ACL Group</CardTitle>
            <CardDescription>
              Standardize document metadata tags and access-control group identifiers across every
              Knowledge Base in this workspace.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSubmit} className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="tax-type" className="text-xs font-medium">
                  Registry Type
                </Label>
                <SelectField
                  id="tax-type"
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
                  className="rounded-xl"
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
                  className="rounded-xl"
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
                    className="rounded-xl"
                  />
                ) : (
                  <Input
                    id="tax-values"
                    value={descriptionInput}
                    onChange={(e) => setDescriptionInput(e.target.value)}
                    placeholder="Who should belong to this ACL group"
                    className="rounded-xl"
                  />
                )}
              </div>

              {entryType === "tag_key" && (
                <div className="md:col-span-2 lg:col-span-3 space-y-1.5">
                  <Label htmlFor="tax-desc" className="text-xs font-medium">
                    Description (optional)
                  </Label>
                  <Input
                    id="tax-desc"
                    value={descriptionInput}
                    onChange={(e) => setDescriptionInput(e.target.value)}
                    placeholder="Guidance for editors tagging documents with this key"
                    className="rounded-xl"
                  />
                </div>
              )}

              <div className="flex items-end">
                <Button
                  type="submit"
                  size="sm"
                  disabled={busy || !keyInput.trim()}
                  className="w-full rounded-xl cursor-pointer"
                >
                  {busy ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" aria-hidden="true" />
                  ) : (
                    <Plus className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
                  )}
                  Save Entry
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card className="border-border bg-card">
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2">
              <Tag className="w-4 h-4 text-primary" aria-hidden="true" />
              Metadata Tag Keys ({tagEntries.length})
            </CardTitle>
            <CardDescription>Canonical tag keys shared across Knowledge Bases.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {tagEntries.length === 0 ? (
              <p className="text-xs text-muted-foreground py-6 text-center">
                No canonical tag keys defined yet.
              </p>
            ) : (
              tagEntries.map((entry) => (
                <div
                  key={entry.id}
                  className="flex items-start justify-between gap-3 rounded-xl border border-border/80 p-3"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-semibold text-foreground">{entry.label}</span>
                      <code className="text-[11px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground">
                        {entry.key}
                      </code>
                    </div>
                    {entry.description && (
                      <p className="text-xs text-muted-foreground">{entry.description}</p>
                    )}
                    {entry.allowed_values.length > 0 && (
                      <div className="flex flex-wrap gap-1 pt-0.5">
                        {entry.allowed_values.map((val) => (
                          <Badge key={val} variant="outline" className="text-[10px] py-0 px-1.5">
                            {val}
                          </Badge>
                        ))}
                      </div>
                    )}
                  </div>
                  {canEdit && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void onDelete(entry)}
                      aria-label={`Delete tag key ${entry.key}`}
                      className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive shrink-0 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    </Button>
                  )}
                </div>
              ))
            )}
          </CardContent>
        </Card>

        <Card className="border-border bg-card">
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2">
              <Shield className="w-4 h-4 text-primary" aria-hidden="true" />
              ACL Access Groups ({aclEntries.length})
            </CardTitle>
            <CardDescription>
              Standard access-control groups for document-level retrieval filtering.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {aclEntries.length === 0 ? (
              <p className="text-xs text-muted-foreground py-6 text-center">
                No ACL access groups registered yet.
              </p>
            ) : (
              aclEntries.map((entry) => (
                <div
                  key={entry.id}
                  className="flex items-start justify-between gap-3 rounded-xl border border-border/80 p-3"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-semibold text-foreground">{entry.label}</span>
                      <Badge
                        variant="outline"
                        className="text-[10px] bg-gold-soft text-primary border-primary/25"
                      >
                        {entry.key}
                      </Badge>
                    </div>
                    {entry.description && (
                      <p className="text-xs text-muted-foreground">{entry.description}</p>
                    )}
                  </div>
                  {canEdit && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void onDelete(entry)}
                      aria-label={`Delete ACL group ${entry.key}`}
                      className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive shrink-0 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    </Button>
                  )}
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
