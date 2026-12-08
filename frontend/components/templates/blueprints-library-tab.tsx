"use client";

import React, { useState } from "react";
import { Check, Layers, Loader2, Play, Plus, Trash2 } from "lucide-react";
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
import { Textarea } from "@/components/ui/textarea";
import { BLUEPRINT_CATEGORY_LABELS } from "@/lib/phase14-ops";
import type {
  BlueprintCategory,
  KnowledgeBase,
  PipelineBlueprint,
} from "@/types/rag-contracts";

interface BlueprintsLibraryTabProps {
  blueprints: PipelineBlueprint[];
  knowledgeBases: KnowledgeBase[];
  loading: boolean;
  canEdit: boolean;
  busy: boolean;
  onCreate: (payload: {
    name: string;
    description: string;
    category: BlueprintCategory;
    source_kb_id?: string | null;
    config?: Record<string, unknown>;
  }) => Promise<boolean>;
  onApply: (blueprint: PipelineBlueprint, kbIds: string[], applyChunking: boolean) => Promise<boolean>;
  onDelete: (blueprint: PipelineBlueprint) => Promise<void>;
}

const CATEGORY_OPTIONS: Array<{ value: BlueprintCategory; label: string }> = [
  { value: "general", label: "General" },
  { value: "support", label: "Support" },
  { value: "legal", label: "Legal" },
  { value: "engineering", label: "Engineering" },
  { value: "compliance", label: "Compliance" },
  { value: "hr", label: "HR" },
];

export function BlueprintsLibraryTab({
  blueprints,
  knowledgeBases,
  loading,
  canEdit,
  busy,
  onCreate,
  onApply,
  onDelete,
}: BlueprintsLibraryTabProps) {
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState<BlueprintCategory>("general");
  const [sourceKbId, setSourceKbId] = useState("custom");
  const [customPrompt, setCustomPrompt] = useState("");

  const [applyTarget, setApplyTarget] = useState<PipelineBlueprint | null>(null);
  const [selectedKbIds, setSelectedKbIds] = useState<Set<string>>(new Set());
  const [applyChunking, setApplyChunking] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<PipelineBlueprint | null>(null);

  const toggleKb = (kbId: string) => {
    setSelectedKbIds((prev) => {
      const next = new Set(prev);
      if (next.has(kbId)) next.delete(kbId);
      else next.add(kbId);
      return next;
    });
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    const ok = await onCreate({
      name: name.trim(),
      description: description.trim(),
      category,
      ...(sourceKbId !== "custom"
        ? { source_kb_id: sourceKbId }
        : {
            config: {
              ...(customPrompt.trim() ? { system_prompt: customPrompt.trim() } : {}),
            },
          }),
    });
    if (ok) {
      setName("");
      setDescription("");
      setCategory("general");
      setSourceKbId("custom");
      setCustomPrompt("");
      setCreateOpen(false);
    }
  };

  return (
    <div className="space-y-4">
      <FilterToolbar>
        <p className="text-xs text-muted-foreground">
          Capture proven retrieval, prompt, generation, and guardrail configurations as reusable
          templates and roll them out across multiple Knowledge Bases.
        </p>
        {canEdit && (
          <Button
            size="sm"
            onClick={() => {
              setSourceKbId(knowledgeBases[0]?.id || "custom");
              setCreateOpen(true);
            }}
            className="shrink-0 cursor-pointer"
          >
            <Plus aria-hidden="true" />
            New Blueprint
          </Button>
        )}
      </FilterToolbar>

      <DataTableShell
        loading={loading && blueprints.length === 0}
        loadingState={
          <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
            <Loader2 className="size-4 animate-spin text-primary" aria-hidden="true" />
            Loading pipeline blueprints…
          </div>
        }
        empty={!loading && blueprints.length === 0}
        emptyState={
          <div className="mx-auto flex max-w-md flex-col items-center gap-1.5">
            <Layers className="size-6 text-muted-foreground" aria-hidden="true" />
            <p className="text-sm font-medium text-foreground">No pipeline blueprints yet</p>
            <p className="text-xs text-muted-foreground">
              Clone settings from any tuned Knowledge Base to standardize RAG quality across teams.
            </p>
          </div>
        }
      >
        <table className="w-full min-w-[700px] border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-border bg-muted/30 text-[11px] font-medium text-muted-foreground">
              <th scope="col" className="px-4 py-2.5 font-medium">
                Blueprint
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                Category
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                Source &amp; Profile
              </th>
              {canEdit && (
                <th scope="col" className="px-4 py-2.5 text-right font-medium">
                  Actions
                </th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {blueprints.map((bp) => {
              const cfg = bp.config || {};
              const chunkStrat =
                typeof cfg.chunking_strategy === "string" ? cfg.chunking_strategy : null;
              const retCfg =
                cfg.retrieval_config && typeof cfg.retrieval_config === "object"
                  ? (cfg.retrieval_config as Record<string, unknown>)
                  : null;
              return (
                <tr key={bp.id} className="transition-colors hover:bg-muted/40">
                  <td className="max-w-sm px-4 py-3 align-middle">
                    <p className="truncate text-[13px] font-semibold text-foreground">{bp.name}</p>
                    <p className="mt-0.5 line-clamp-1 text-[11px] text-muted-foreground">
                      {bp.description || "Reusable workspace pipeline recipe."}
                    </p>
                  </td>
                  <td className="px-4 py-3 align-middle whitespace-nowrap">
                    <Badge variant="secondary">
                      {BLUEPRINT_CATEGORY_LABELS[bp.category] || bp.category}
                    </Badge>
                  </td>
                  <td className="px-4 py-3 align-middle">
                    <div className="flex flex-wrap gap-1.5">
                      {bp.source_kb_name && (
                        <Badge variant="outline" className="text-[10px]">
                          From: {bp.source_kb_name}
                        </Badge>
                      )}
                      {chunkStrat && (
                        <Badge variant="outline" className="font-mono text-[10px]">
                          Chunk: {chunkStrat}
                        </Badge>
                      )}
                      {retCfg && typeof retCfg.top_k === "number" && (
                        <Badge variant="outline" className="font-mono text-[10px] tabular-nums">
                          Top-K: {retCfg.top_k}
                        </Badge>
                      )}
                      {!bp.source_kb_name && !chunkStrat && !retCfg && (
                        <span className="text-muted-foreground">Custom recipe</span>
                      )}
                    </div>
                  </td>
                  {canEdit && (
                    <td className="px-4 py-3 text-right align-middle whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={busy || knowledgeBases.length === 0}
                          onClick={() => {
                            setApplyTarget(bp);
                            setSelectedKbIds(new Set());
                            setApplyChunking(false);
                          }}
                          className="cursor-pointer"
                        >
                          <Play aria-hidden="true" />
                          Apply to KBs
                        </Button>
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          disabled={busy}
                          onClick={() => setDeleteTarget(bp)}
                          aria-label={`Delete blueprint ${bp.name}`}
                          className="cursor-pointer text-muted-foreground hover:text-destructive"
                        >
                          <Trash2 aria-hidden="true" />
                        </Button>
                      </div>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </DataTableShell>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="flex flex-col gap-0 overflow-hidden p-0 sm:max-w-lg">
          <DialogHeader className="border-b border-border px-5 py-4">
            <DialogTitle>Create Pipeline Blueprint</DialogTitle>
            <DialogDescription>
              Clone configuration from an existing Knowledge Base or define a custom prompt starter.
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={handleCreateSubmit}
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            <DialogBody className="space-y-3.5 px-5 py-4">
              <div className="space-y-1.5">
                <Label htmlFor="bp-name" className="text-xs font-medium">
                  Blueprint Name
                </Label>
                <Input
                  id="bp-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Strict Legal Citation RAG"
                  required
                />
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="bp-category" className="text-xs font-medium">
                    Category
                  </Label>
                  <SelectField
                    id="bp-category"
                    size="sm"
                    value={category}
                    onValueChange={(v) => setCategory(v as BlueprintCategory)}
                    options={CATEGORY_OPTIONS}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="bp-source" className="text-xs font-medium">
                    Clone From KB
                  </Label>
                  <SelectField
                    id="bp-source"
                    size="sm"
                    value={sourceKbId}
                    onValueChange={setSourceKbId}
                    options={[
                      { value: "custom", label: "Custom starter recipe" },
                      ...knowledgeBases.map((kb) => ({ value: kb.id, label: kb.name })),
                    ]}
                  />
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="bp-desc" className="text-xs font-medium">
                  Description
                </Label>
                <Input
                  id="bp-desc"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="When and how teams should use this blueprint"
                />
              </div>
              {sourceKbId === "custom" && (
                <div className="space-y-1.5">
                  <Label htmlFor="bp-prompt" className="text-xs font-medium">
                    System Prompt Template (optional)
                  </Label>
                  <Textarea
                    id="bp-prompt"
                    rows={4}
                    value={customPrompt}
                    onChange={(e) => setCustomPrompt(e.target.value)}
                    placeholder="Answer strictly using the provided citations…"
                    className="text-xs"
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
                disabled={busy || !name.trim()}
                className="cursor-pointer"
              >
                {busy && <Loader2 className="animate-spin" aria-hidden="true" />}
                Save Blueprint
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={applyTarget !== null} onOpenChange={(open) => !open && setApplyTarget(null)}>
        <DialogContent className="flex flex-col gap-0 overflow-hidden p-0 sm:max-w-lg">
          <DialogHeader className="border-b border-border px-5 py-4">
            <DialogTitle>Apply Blueprint: {applyTarget?.name}</DialogTitle>
            <DialogDescription>
              Select one or more Knowledge Bases. Each KB automatically saves a config version
              snapshot before applying changes so you can roll back at any time.
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-3.5 px-5 py-4">
            <div className="max-h-56 divide-y divide-border overflow-y-auto rounded-lg border border-border bg-card">
              {knowledgeBases.map((kb) => {
                const checked = selectedKbIds.has(kb.id);
                return (
                  <button
                    key={kb.id}
                    type="button"
                    aria-pressed={checked}
                    onClick={() => toggleKb(kb.id)}
                    className={`flex w-full cursor-pointer items-center justify-between px-3.5 py-2.5 text-left text-xs transition-colors ${
                      checked
                        ? "bg-muted/60 font-medium text-foreground"
                        : "text-foreground hover:bg-muted/35"
                    }`}
                  >
                    <span className="truncate">{kb.name}</span>
                    {checked && (
                      <Check className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
                    )}
                  </button>
                );
              })}
            </div>

            <div className="flex items-start gap-2.5 text-xs text-muted-foreground">
              <Checkbox
                id="apply-bp-chunking"
                checked={applyChunking}
                onCheckedChange={setApplyChunking}
                className="mt-0.5"
              />
              <Label htmlFor="apply-bp-chunking" className="cursor-pointer text-xs font-normal">
                Also overwrite chunking settings (chunk size, overlap, strategy). Changing chunking
                settings requires a KB re-index to take effect on existing documents.
              </Label>
            </div>
          </DialogBody>
          <DialogFooter className="mx-0 mb-0 px-5 py-3.5">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setApplyTarget(null)}
              className="cursor-pointer"
            >
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={busy || selectedKbIds.size === 0 || !applyTarget}
              onClick={async () => {
                if (!applyTarget) return;
                const ok = await onApply(applyTarget, Array.from(selectedKbIds), applyChunking);
                if (ok) setApplyTarget(null);
              }}
              className="cursor-pointer"
            >
              {busy && <Loader2 className="animate-spin" aria-hidden="true" />}
              Apply to {selectedKbIds.size} KB{selectedKbIds.size === 1 ? "" : "s"}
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
            <AlertDialogTitle>Delete Blueprint &ldquo;{deleteTarget?.name}&rdquo;?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes the saved blueprint from this workspace. Existing Knowledge Bases and
              their recorded version snapshots are preserved.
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
                await onDelete(deleteTarget);
                setDeleteTarget(null);
              }}
              className="cursor-pointer"
            >
              Delete Blueprint
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
