"use client";

import React, { useState } from "react";
import { Layers, Loader2, Pencil, Plus, Sparkles, Trash2 } from "lucide-react";
import {
  DataTableShell,
  SectionGroup,
  SectionRow,
  StatusBanner,
} from "@/components/layout/page-shell";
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
import { Textarea } from "@/components/ui/textarea";
import { CHUNKING_STRATEGY_OPTIONS } from "@/lib/chunking-config";
import type {
  ChunkingStrategy,
  KbContentProfile,
} from "@/types/rag-contracts";

interface KbProfilesTabProps {
  canEdit: boolean;
  profiles: KbContentProfile[];
  loading: boolean;
  onCreateProfile: (payload: Record<string, unknown>) => Promise<boolean>;
  onUpdateProfile: (profileId: string, payload: Record<string, unknown>) => Promise<boolean>;
  onDeleteProfile: (profileId: string) => Promise<boolean>;
}

interface ProfileFormState {
  name: string;
  slug: string;
  description: string;
  priority: number;
  is_default: boolean;
  is_enabled: boolean;
  metadata_match_json: string;
  chunking_strategy: string;
  chunk_size: string;
  chunk_overlap: string;
  parent_chunk_size: string;
  child_chunk_size: string;
  near_dedup_override: string;
  top_k: string;
  fts_weight: string;
  min_similarity: string;
  neighbor_window: string;
  mmr_enabled: string;
  exact_match_enabled: boolean;
  companion_graph_enabled: boolean;
  pii_redaction_enabled: string;
}

const EMPTY_FORM: ProfileFormState = {
  name: "",
  slug: "",
  description: "",
  priority: 100,
  is_default: false,
  is_enabled: true,
  metadata_match_json: "{}",
  chunking_strategy: "",
  chunk_size: "",
  chunk_overlap: "",
  parent_chunk_size: "",
  child_chunk_size: "",
  near_dedup_override: "",
  top_k: "",
  fts_weight: "",
  min_similarity: "",
  neighbor_window: "",
  mmr_enabled: "",
  exact_match_enabled: false,
  companion_graph_enabled: false,
  pii_redaction_enabled: "",
};

const LEGAL_UNIFIED_STARTER_PROFILES: Array<Record<string, unknown>> = [
  {
    name: "Statutes (RA 386 & EO 209)",
    slug: "statutes",
    description:
      "Civil Code & Family Code articles with hierarchical heading chunking, exact statutory citations, and companion graph expansion.",
    priority: 10,
    is_default: false,
    is_enabled: true,
    metadata_match: { source_type: "article" },
    chunking_strategy: "hierarchical_context",
    chunk_size: 512,
    chunk_overlap: 64,
    processing_config: { near_deduplicate_chunks: false },
    retrieval_config: {
      top_k: 10,
      vector_weight: 1.0,
      fts_weight: 2.0,
      min_similarity: 0.0,
      lexical_query_mode: "auto",
      neighbor_window: 1,
      mmr_enabled: false,
      exact_match: { enabled: true, weight: 2.5, presets: ["legal_citations"] },
      companion_graph: { enabled: true },
    },
  },
  {
    name: "Supreme Court Jurisprudence",
    slug: "jurisprudence",
    description:
      "Philippine Supreme Court decisions with parent-child chunking, G.R. docket exact lookup, and MMR diversity.",
    priority: 20,
    is_default: false,
    is_enabled: true,
    metadata_match: { source_type: "case" },
    chunking_strategy: "parent_child",
    chunk_size: 512,
    chunk_overlap: 64,
    chunking_config: {
      parent_chunk_size: 1000,
      parent_chunk_overlap: 100,
      child_chunk_size: 256,
      child_chunk_overlap: 32,
    },
    retrieval_config: {
      top_k: 8,
      vector_weight: 1.0,
      fts_weight: 1.5,
      min_similarity: 0.15,
      lexical_query_mode: "auto",
      neighbor_window: 0,
      mmr_enabled: true,
      mmr_lambda: 0.7,
      exact_match: { enabled: true, weight: 2.5, presets: ["legal_citations"] },
      companion_graph: { enabled: false },
    },
  },
  {
    name: "Citizen Documents",
    slug: "citizen_documents",
    description:
      "User-uploaded PDFs, DOCX, and scanned images with recursive chunking and PII redaction.",
    priority: 30,
    is_default: true,
    is_enabled: true,
    metadata_match: { source_type: "user_document" },
    chunking_strategy: "recursive",
    chunk_size: 512,
    chunk_overlap: 64,
    retrieval_config: {
      top_k: 6,
      vector_weight: 1.0,
      fts_weight: 1.2,
      min_similarity: 0.15,
      lexical_query_mode: "auto",
      neighbor_window: 1,
      mmr_enabled: false,
      exact_match: { enabled: false },
      companion_graph: { enabled: false },
    },
    guardrail_config: {
      pii_redaction: {
        enabled: true,
        redact_input: true,
        redact_output: false,
        entities: ["email", "phone", "credit_card", "ssn_id"],
      },
    },
  },
];

function formFromProfile(profile: KbContentProfile): ProfileFormState {
  const ret = profile.retrieval_config || {};
  const proc = profile.processing_config || {};
  const chunkCfg = profile.chunking_config || {};
  const guard = profile.guardrail_config || {};
  return {
    name: profile.name || "",
    slug: profile.slug || "",
    description: profile.description || "",
    priority: profile.priority ?? 100,
    is_default: Boolean(profile.is_default),
    is_enabled: profile.is_enabled !== false,
    metadata_match_json: JSON.stringify(profile.metadata_match || {}, null, 2),
    chunking_strategy: profile.chunking_strategy || "",
    chunk_size: profile.chunk_size != null ? String(profile.chunk_size) : "",
    chunk_overlap: profile.chunk_overlap != null ? String(profile.chunk_overlap) : "",
    parent_chunk_size:
      chunkCfg.parent_chunk_size != null ? String(chunkCfg.parent_chunk_size) : "",
    child_chunk_size:
      chunkCfg.child_chunk_size != null ? String(chunkCfg.child_chunk_size) : "",
    near_dedup_override:
      typeof proc.near_deduplicate_chunks === "boolean"
        ? String(proc.near_deduplicate_chunks)
        : "",
    top_k: ret.top_k != null ? String(ret.top_k) : "",
    fts_weight: ret.fts_weight != null ? String(ret.fts_weight) : "",
    min_similarity: ret.min_similarity != null ? String(ret.min_similarity) : "",
    neighbor_window: ret.neighbor_window != null ? String(ret.neighbor_window) : "",
    mmr_enabled: typeof ret.mmr_enabled === "boolean" ? String(ret.mmr_enabled) : "",
    exact_match_enabled: Boolean(ret.exact_match?.enabled),
    companion_graph_enabled: Boolean(ret.companion_graph?.enabled),
    pii_redaction_enabled:
      typeof guard.pii_redaction?.enabled === "boolean"
        ? String(guard.pii_redaction.enabled)
        : "",
  };
}

export function KbProfilesTab({
  canEdit,
  profiles,
  loading,
  onCreateProfile,
  onUpdateProfile,
  onDeleteProfile,
}: KbProfilesTabProps) {
  const [modalOpen, setModalOpen] = useState(false);
  const [editingProfile, setEditingProfile] = useState<KbContentProfile | null>(null);
  const [form, setForm] = useState<ProfileFormState>(EMPTY_FORM);
  const [busy, setBusy] = useState(false);
  const [starterBusy, setStarterBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; message: string } | null>(
    null
  );
  const [formError, setFormError] = useState<string | null>(null);

  const openCreate = () => {
    setEditingProfile(null);
    setForm(EMPTY_FORM);
    setFormError(null);
    setModalOpen(true);
  };

  const openEdit = (profile: KbContentProfile) => {
    setEditingProfile(profile);
    setForm(formFromProfile(profile));
    setFormError(null);
    setModalOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    let parsedMatch: Record<string, unknown> = {};
    try {
      const raw = form.metadata_match_json.trim();
      parsedMatch = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    } catch {
      setFormError("Metadata match rules must be valid JSON (for example {\"source_type\": \"article\"}).");
      return;
    }

    const payload: Record<string, unknown> = {
      name: form.name.trim(),
      slug: form.slug.trim(),
      description: form.description.trim(),
      priority: Number(form.priority) || 100,
      is_default: form.is_default,
      is_enabled: form.is_enabled,
      metadata_match: parsedMatch,
      chunking_strategy: form.chunking_strategy ? (form.chunking_strategy as ChunkingStrategy) : null,
      chunk_size: form.chunk_size ? Number(form.chunk_size) : null,
      chunk_overlap: form.chunk_overlap ? Number(form.chunk_overlap) : null,
    };

    if (form.parent_chunk_size || form.child_chunk_size) {
      payload.chunking_config = {
        ...(form.parent_chunk_size ? { parent_chunk_size: Number(form.parent_chunk_size) } : {}),
        ...(form.child_chunk_size ? { child_chunk_size: Number(form.child_chunk_size) } : {}),
      };
    } else if (editingProfile) {
      payload.chunking_config = null;
    }

    if (form.near_dedup_override) {
      payload.processing_config = {
        near_deduplicate_chunks: form.near_dedup_override === "true",
      };
    } else if (editingProfile) {
      payload.processing_config = null;
    }

    const hasRetrievalOverride =
      form.top_k ||
      form.fts_weight ||
      form.min_similarity ||
      form.neighbor_window ||
      form.mmr_enabled ||
      form.exact_match_enabled ||
      form.companion_graph_enabled;

    if (hasRetrievalOverride) {
      payload.retrieval_config = {
        ...(form.top_k ? { top_k: Number(form.top_k) } : {}),
        ...(form.fts_weight ? { fts_weight: Number(form.fts_weight) } : {}),
        ...(form.min_similarity ? { min_similarity: Number(form.min_similarity) } : {}),
        ...(form.neighbor_window ? { neighbor_window: Number(form.neighbor_window) } : {}),
        ...(form.mmr_enabled ? { mmr_enabled: form.mmr_enabled === "true" } : {}),
        exact_match: { enabled: form.exact_match_enabled },
        companion_graph: { enabled: form.companion_graph_enabled },
      };
    } else if (editingProfile) {
      payload.retrieval_config = null;
    }

    if (form.pii_redaction_enabled) {
      payload.guardrail_config = {
        pii_redaction: { enabled: form.pii_redaction_enabled === "true" },
      };
    } else if (editingProfile) {
      payload.guardrail_config = null;
    }

    setBusy(true);
    try {
      const ok = editingProfile
        ? await onUpdateProfile(editingProfile.id, payload)
        : await onCreateProfile(payload);
      if (ok) {
        setModalOpen(false);
        setFeedback({
          type: "success",
          message: editingProfile
            ? `Updated content profile "${form.name.trim()}".`
            : `Created content profile "${form.name.trim()}".`,
        });
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Failed to save content profile.");
    } finally {
      setBusy(false);
    }
  };

  const handleApplyLegalStarter = async () => {
    if (!canEdit) return;
    setStarterBusy(true);
    setFeedback(null);
    try {
      const existingSlugs = new Set(profiles.map((p) => p.slug));
      let created = 0;
      for (const preset of LEGAL_UNIFIED_STARTER_PROFILES) {
        if (!existingSlugs.has(String(preset.slug))) {
          const ok = await onCreateProfile(preset);
          if (ok) created += 1;
        }
      }
      setFeedback({
        type: "success",
        message:
          created > 0
            ? `Added ${created} unified legal content profile(s) (Statutes, Jurisprudence, Citizen Documents).`
            : "All unified legal content profiles already exist in this Knowledge Base.",
      });
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to create starter profiles.",
      });
    } finally {
      setStarterBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <StatusBanner variant="info" title="Single-KB Multi-Configuration via Content Profiles">
        Content Profiles let one Knowledge Base ingest and retrieve heterogeneous corpora (such as
        Statutes, Supreme Court Jurisprudence, and Citizen Documents) using distinct chunking
        strategies, FTS weights, exact-match rules, companion graphs, and PII settings while
        sharing one embedding model, one System Prompt, and one API endpoint.
      </StatusBanner>

      {feedback && <StatusBanner variant={feedback.type}>{feedback.message}</StatusBanner>}

      <SectionGroup>
        <SectionRow
          title="Configured Content Profiles"
          description="Documents are matched automatically by upload metadata tags (ordered by priority) or selected explicitly on upload."
          meta={
            canEdit ? (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={starterBusy}
                  onClick={() => void handleApplyLegalStarter()}
                  className="cursor-pointer"
                >
                  {starterBusy ? (
                    <Loader2 className="animate-spin" aria-hidden="true" />
                  ) : (
                    <Sparkles aria-hidden="true" />
                  )}
                  Apply Legal Unified Pack
                </Button>
                <Button type="button" size="xs" onClick={openCreate} className="cursor-pointer">
                  <Plus aria-hidden="true" />
                  New Content Profile
                </Button>
              </div>
            ) : undefined
          }
        >
          <DataTableShell
            loading={loading}
            empty={profiles.length === 0}
            emptyState={
              <div className="space-y-2 py-4">
                <Layers className="mx-auto size-6 text-muted-foreground" aria-hidden="true" />
                <p className="text-xs font-medium text-foreground">No content profiles yet</p>
                <p className="mx-auto max-w-md text-xs text-muted-foreground">
                  All uploads currently use the Knowledge Base base chunking and retrieval settings.
                  Create profiles or apply the Legal Unified Pack to handle multiple corpus types in
                  this single KB.
                </p>
              </div>
            }
          >
            <div className="divide-y divide-border">
              {profiles.map((profile) => {
                const matchEntries = Object.entries(profile.metadata_match || {});
                const ret = profile.retrieval_config || {};
                return (
                  <div
                    key={profile.id}
                    className="flex flex-col justify-between gap-3 px-4 py-3 sm:flex-row sm:items-center"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-xs font-semibold text-foreground">
                          {profile.name}
                        </span>
                        <Badge variant="outline" className="font-mono text-[10px]">
                          {profile.slug}
                        </Badge>
                        {profile.is_default && <Badge variant="info">Default</Badge>}
                        {!profile.is_enabled && <Badge variant="secondary">Disabled</Badge>}
                        <Badge variant="outline" className="font-mono text-[10px]">
                          priority {profile.priority}
                        </Badge>
                      </div>

                      {profile.description && (
                        <p className="text-xs text-muted-foreground">{profile.description}</p>
                      )}

                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        {profile.chunking_strategy && (
                          <Badge variant="secondary" className="font-mono text-[10px]">
                            chunk: {profile.chunking_strategy}
                          </Badge>
                        )}
                        {ret.fts_weight != null && (
                          <Badge variant="secondary" className="font-mono text-[10px]">
                            fts: {ret.fts_weight}
                          </Badge>
                        )}
                        {ret.exact_match?.enabled && (
                          <Badge variant="secondary" className="font-mono text-[10px]">
                            exact_match
                          </Badge>
                        )}
                        {ret.companion_graph?.enabled && (
                          <Badge variant="secondary" className="font-mono text-[10px]">
                            companion_graph
                          </Badge>
                        )}
                        {ret.mmr_enabled && (
                          <Badge variant="secondary" className="font-mono text-[10px]">
                            mmr
                          </Badge>
                        )}
                        {profile.guardrail_config?.pii_redaction?.enabled && (
                          <Badge variant="secondary" className="font-mono text-[10px]">
                            pii_redact
                          </Badge>
                        )}
                        {matchEntries.map(([k, v]) => (
                          <Badge key={k} variant="outline" className="font-mono text-[10px]">
                            match {k}={Array.isArray(v) ? v.join("|") : String(v)}
                          </Badge>
                        ))}
                        <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                          {profile.document_count ?? 0} docs &middot;{" "}
                          {(profile.chunk_count ?? 0).toLocaleString()} chunks
                        </span>
                      </div>
                    </div>

                    {canEdit && (
                      <div className="flex shrink-0 items-center gap-2">
                        <Switch
                          aria-label={`Enable profile ${profile.name}`}
                          size="sm"
                          checked={profile.is_enabled}
                          onCheckedChange={(checked) =>
                            void onUpdateProfile(profile.id, { is_enabled: checked })
                          }
                        />
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={() => openEdit(profile)}
                          className="cursor-pointer"
                        >
                          <Pencil aria-hidden="true" />
                          Edit
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          aria-label={`Delete profile ${profile.name}`}
                          onClick={() => void onDeleteProfile(profile.id)}
                          className="cursor-pointer text-muted-foreground hover:text-destructive"
                        >
                          <Trash2 aria-hidden="true" />
                        </Button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </DataTableShell>
        </SectionRow>
      </SectionGroup>

      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>
              {editingProfile ? `Edit Profile: ${editingProfile.name}` : "New Content Profile"}
            </DialogTitle>
            <DialogDescription>
              Leave override fields blank to inherit this Knowledge Base&apos;s base setting.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSubmit}>
            <DialogBody className="max-h-[70vh] space-y-4 overflow-y-auto">
              {formError && <StatusBanner variant="error">{formError}</StatusBanner>}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="space-y-1">
                  <Label htmlFor="prof-name">Profile Name</Label>
                  <Input
                    id="prof-name"
                    required
                    value={form.name}
                    onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))}
                    placeholder="e.g. Statutes"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="prof-slug">Slug</Label>
                  <Input
                    id="prof-slug"
                    value={form.slug}
                    onChange={(e) => setForm((prev) => ({ ...prev, slug: e.target.value }))}
                    placeholder="e.g. statutes"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="prof-priority">Priority (1 = highest)</Label>
                  <Input
                    id="prof-priority"
                    type="number"
                    min={1}
                    max={1000}
                    value={form.priority}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, priority: Number(e.target.value) || 100 }))
                    }
                  />
                </div>
              </div>

              <div className="space-y-1">
                <Label htmlFor="prof-desc">Description</Label>
                <Input
                  id="prof-desc"
                  value={form.description}
                  onChange={(e) => setForm((prev) => ({ ...prev, description: e.target.value }))}
                  placeholder="Optional note on what documents belong to this profile"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="flex items-center justify-between rounded-md border border-border px-3 py-2">
                  <span className="text-xs font-medium text-foreground">Enabled</span>
                  <Switch
                    checked={form.is_enabled}
                    onCheckedChange={(checked) =>
                      setForm((prev) => ({ ...prev, is_enabled: checked }))
                    }
                    size="sm"
                  />
                </div>
                <div className="flex items-center justify-between rounded-md border border-border px-3 py-2">
                  <span className="text-xs font-medium text-foreground">
                    Default Profile for Unmatched Uploads
                  </span>
                  <Switch
                    checked={form.is_default}
                    onCheckedChange={(checked) =>
                      setForm((prev) => ({ ...prev, is_default: checked }))
                    }
                    size="sm"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <Label htmlFor="prof-match">Auto-Match Metadata Rules (JSON)</Label>
                <Textarea
                  id="prof-match"
                  rows={2}
                  value={form.metadata_match_json}
                  onChange={(e) =>
                    setForm((prev) => ({ ...prev, metadata_match_json: e.target.value }))
                  }
                  placeholder='{"source_type": "article"}'
                  className="font-mono text-xs"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="space-y-1">
                  <Label htmlFor="prof-strategy">Chunking Strategy Override</Label>
                  <SelectField
                    id="prof-strategy"
                    size="sm"
                    value={form.chunking_strategy}
                    onValueChange={(val) =>
                      setForm((prev) => ({ ...prev, chunking_strategy: val }))
                    }
                    options={[
                      { value: "", label: "Inherit KB Default" },
                      ...CHUNKING_STRATEGY_OPTIONS.map((o) => ({
                        value: o.value,
                        label: o.label,
                      })),
                    ]}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="prof-chunk-size">Chunk Size Override</Label>
                  <Input
                    id="prof-chunk-size"
                    type="number"
                    min={100}
                    max={4000}
                    value={form.chunk_size}
                    onChange={(e) => setForm((prev) => ({ ...prev, chunk_size: e.target.value }))}
                    placeholder="Inherit"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="prof-chunk-overlap">Chunk Overlap Override</Label>
                  <Input
                    id="prof-chunk-overlap"
                    type="number"
                    min={0}
                    max={2000}
                    value={form.chunk_overlap}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, chunk_overlap: e.target.value }))
                    }
                    placeholder="Inherit"
                  />
                </div>
              </div>

              {form.chunking_strategy === "parent_child" && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label htmlFor="prof-parent-size">Parent Chunk Size</Label>
                    <Input
                      id="prof-parent-size"
                      type="number"
                      min={300}
                      max={4000}
                      value={form.parent_chunk_size}
                      onChange={(e) =>
                        setForm((prev) => ({ ...prev, parent_chunk_size: e.target.value }))
                      }
                      placeholder="1000"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="prof-child-size">Child Chunk Size</Label>
                    <Input
                      id="prof-child-size"
                      type="number"
                      min={64}
                      max={512}
                      value={form.child_chunk_size}
                      onChange={(e) =>
                        setForm((prev) => ({ ...prev, child_chunk_size: e.target.value }))
                      }
                      placeholder="256"
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="space-y-1">
                  <Label htmlFor="prof-topk">Top-K Override</Label>
                  <Input
                    id="prof-topk"
                    type="number"
                    min={1}
                    max={30}
                    value={form.top_k}
                    onChange={(e) => setForm((prev) => ({ ...prev, top_k: e.target.value }))}
                    placeholder="Inherit"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="prof-fts">FTS Weight</Label>
                  <Input
                    id="prof-fts"
                    type="number"
                    step="0.1"
                    min={0}
                    max={5}
                    value={form.fts_weight}
                    onChange={(e) => setForm((prev) => ({ ...prev, fts_weight: e.target.value }))}
                    placeholder="Inherit"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="prof-minsim">Min Similarity</Label>
                  <Input
                    id="prof-minsim"
                    type="number"
                    step="0.05"
                    min={0}
                    max={1}
                    value={form.min_similarity}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, min_similarity: e.target.value }))
                    }
                    placeholder="Inherit"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="prof-neighbor">Neighbor Window</Label>
                  <SelectField
                    id="prof-neighbor"
                    size="sm"
                    value={form.neighbor_window}
                    onValueChange={(val) => setForm((prev) => ({ ...prev, neighbor_window: val }))}
                    options={[
                      { value: "", label: "Inherit" },
                      { value: "0", label: "0" },
                      { value: "1", label: "+/- 1" },
                      { value: "2", label: "+/- 2" },
                    ]}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="space-y-1">
                  <Label htmlFor="prof-mmr">MMR Diversity</Label>
                  <SelectField
                    id="prof-mmr"
                    size="sm"
                    value={form.mmr_enabled}
                    onValueChange={(val) => setForm((prev) => ({ ...prev, mmr_enabled: val }))}
                    options={[
                      { value: "", label: "Inherit" },
                      { value: "true", label: "Enabled" },
                      { value: "false", label: "Disabled" },
                    ]}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="prof-dedup">Near-Dedup (SimHash)</Label>
                  <SelectField
                    id="prof-dedup"
                    size="sm"
                    value={form.near_dedup_override}
                    onValueChange={(val) =>
                      setForm((prev) => ({ ...prev, near_dedup_override: val }))
                    }
                    options={[
                      { value: "", label: "Inherit" },
                      { value: "false", label: "Disabled" },
                      { value: "true", label: "Enabled" },
                    ]}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="prof-pii">PII Redaction</Label>
                  <SelectField
                    id="prof-pii"
                    size="sm"
                    value={form.pii_redaction_enabled}
                    onValueChange={(val) =>
                      setForm((prev) => ({ ...prev, pii_redaction_enabled: val }))
                    }
                    options={[
                      { value: "", label: "Inherit" },
                      { value: "true", label: "Enabled" },
                      { value: "false", label: "Disabled" },
                    ]}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="flex items-center justify-between rounded-md border border-border px-3 py-2">
                  <span className="text-xs font-medium text-foreground">
                    Exact Citation Lookup Lane
                  </span>
                  <Switch
                    checked={form.exact_match_enabled}
                    onCheckedChange={(checked) =>
                      setForm((prev) => ({ ...prev, exact_match_enabled: checked }))
                    }
                    size="sm"
                  />
                </div>
                <div className="flex items-center justify-between rounded-md border border-border px-3 py-2">
                  <span className="text-xs font-medium text-foreground">
                    Companion Graph Expansion
                  </span>
                  <Switch
                    checked={form.companion_graph_enabled}
                    onCheckedChange={(checked) =>
                      setForm((prev) => ({ ...prev, companion_graph_enabled: checked }))
                    }
                    size="sm"
                  />
                </div>
              </div>
            </DialogBody>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setModalOpen(false)}
                disabled={busy}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={busy}>
                {busy && <Loader2 className="animate-spin" aria-hidden="true" />}
                {editingProfile ? "Save Profile" : "Create Profile"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
