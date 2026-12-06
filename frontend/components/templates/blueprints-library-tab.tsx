"use client";

import React, { useState } from "react";
import { Check, Layers, Loader2, Play, Plus, Trash2 } from "lucide-react";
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
      <div className="flex items-center justify-between gap-3">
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
            className="rounded-xl shrink-0 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
            New Blueprint
          </Button>
        )}
      </div>

      {loading && blueprints.length === 0 ? (
        <Card className="border-border bg-card">
          <CardContent className="py-16 flex items-center justify-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="w-4 h-4 animate-spin text-primary" aria-hidden="true" />
            Loading pipeline blueprints...
          </CardContent>
        </Card>
      ) : blueprints.length === 0 ? (
        <Card className="border-border bg-card">
          <CardContent className="py-16 text-center px-4">
            <Layers className="w-8 h-8 text-muted-foreground mx-auto mb-2" aria-hidden="true" />
            <p className="text-sm font-medium text-foreground">No pipeline blueprints yet</p>
            <p className="text-xs text-muted-foreground mt-1">
              Clone settings from any tuned Knowledge Base to standardize RAG quality across teams.
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {blueprints.map((bp) => {
            const cfg = bp.config || {};
            const chunkStrat =
              typeof cfg.chunking_strategy === "string" ? cfg.chunking_strategy : null;
            const retCfg =
              cfg.retrieval_config && typeof cfg.retrieval_config === "object"
                ? (cfg.retrieval_config as Record<string, unknown>)
                : null;
            return (
              <Card key={bp.id} className="border-border bg-card flex flex-col justify-between">
                <CardHeader className="pb-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <CardTitle className="text-base truncate">{bp.name}</CardTitle>
                      <CardDescription className="line-clamp-2 mt-1">
                        {bp.description || "Reusable workspace pipeline recipe."}
                      </CardDescription>
                    </div>
                    <Badge
                      variant="outline"
                      className="text-[10px] shrink-0 bg-gold-soft text-primary border-primary/25"
                    >
                      {BLUEPRINT_CATEGORY_LABELS[bp.category] || bp.category}
                    </Badge>
                  </div>
                </CardHeader>
                <CardContent className="space-y-3 pt-0">
                  <div className="flex flex-wrap gap-1.5 text-[11px]">
                    {bp.source_kb_name && (
                      <Badge variant="outline" className="text-[10px]">
                        From: {bp.source_kb_name}
                      </Badge>
                    )}
                    {chunkStrat && (
                      <Badge variant="outline" className="text-[10px]">
                        Chunk: {chunkStrat}
                      </Badge>
                    )}
                    {retCfg && typeof retCfg.top_k === "number" && (
                      <Badge variant="outline" className="text-[10px]">
                        Top-K: {retCfg.top_k}
                      </Badge>
                    )}
                  </div>

                  {canEdit && (
                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-border/70">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy || knowledgeBases.length === 0}
                        onClick={() => {
                          setApplyTarget(bp);
                          setSelectedKbIds(new Set());
                          setApplyChunking(false);
                        }}
                        className="h-8 text-xs rounded-lg flex-1 cursor-pointer"
                      >
                        <Play className="w-3 h-3 mr-1.5" aria-hidden="true" />
                        Apply to KBs
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => setDeleteTarget(bp)}
                        aria-label={`Delete blueprint ${bp.name}`}
                        className="h-8 w-8 p-0 text-muted-foreground hover:text-destructive cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </Button>
                    </div>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Create Pipeline Blueprint</DialogTitle>
            <DialogDescription>
              Clone configuration from an existing Knowledge Base or define a custom prompt starter.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateSubmit}>
            <DialogBody className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="bp-name" className="text-xs font-medium">
                  Blueprint Name
                </Label>
                <Input
                  id="bp-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Strict Legal Citation RAG"
                  className="rounded-xl"
                  required
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="bp-category" className="text-xs font-medium">
                    Category
                  </Label>
                  <SelectField
                    id="bp-category"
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
                  className="rounded-xl"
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
                    placeholder="Answer strictly using the provided citations..."
                    className="rounded-xl"
                  />
                </div>
              )}
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="outline" size="sm" onClick={() => setCreateOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={busy || !name.trim()}>
                {busy && <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" aria-hidden="true" />}
                Save Blueprint
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={applyTarget !== null} onOpenChange={(open) => !open && setApplyTarget(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Apply Blueprint: {applyTarget?.name}</DialogTitle>
            <DialogDescription>
              Select one or more Knowledge Bases. Each KB automatically saves a config version
              snapshot before applying changes so you can roll back at any time.
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-3">
            <div className="max-h-56 overflow-y-auto space-y-1.5 rounded-xl border border-border p-2">
              {knowledgeBases.map((kb) => {
                const checked = selectedKbIds.has(kb.id);
                return (
                  <button
                    key={kb.id}
                    type="button"
                    aria-pressed={checked}
                    onClick={() => toggleKb(kb.id)}
                    className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-left text-xs transition-colors cursor-pointer ${
                      checked
                        ? "bg-gold-soft/70 text-foreground border border-primary/30"
                        : "hover:bg-accent/40 text-foreground border border-transparent"
                    }`}
                  >
                    <span className="font-medium truncate">{kb.name}</span>
                    {checked && <Check className="w-3.5 h-3.5 text-primary shrink-0" aria-hidden="true" />}
                  </button>
                );
              })}
            </div>

            <label className="flex items-start gap-2.5 text-xs text-muted-foreground cursor-pointer">
              <input
                type="checkbox"
                checked={applyChunking}
                onChange={(e) => setApplyChunking(e.target.checked)}
                className="mt-0.5 rounded border-border"
              />
              <span>
                Also overwrite chunking settings (chunk size, overlap, strategy). Changing chunking
                settings requires a KB re-index to take effect on existing documents.
              </span>
            </label>
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setApplyTarget(null)}>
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
            >
              {busy && <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" aria-hidden="true" />}
              Apply to {selectedKbIds.size} KB{selectedKbIds.size === 1 ? "" : "s"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={deleteTarget !== null} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Delete Blueprint &ldquo;{deleteTarget?.name}&rdquo;?</DialogTitle>
            <DialogDescription>
              This removes the saved blueprint from this workspace. Existing Knowledge Bases and
              their recorded version snapshots are preserved.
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
                await onDelete(deleteTarget);
                setDeleteTarget(null);
              }}
            >
              Delete Blueprint
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
