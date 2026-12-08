"use client";

import React, { useState } from "react";
import { FileUp, Loader2, Plus } from "lucide-react";
import { PropertyList, PropertyRow, StatusBanner } from "@/components/layout/page-shell";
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
import { SegmentedControlField } from "@/components/ui/segmented-control";
import { SelectField } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { apiFetch, ApiError } from "@/lib/api-client";
import { parseCommaSeparatedInts, parseCommaSeparatedTags } from "@/lib/eval-studio";
import type { EvalCase, EvalDataset, KBDocument } from "@/types/rag-contracts";

interface EvalDatasetModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  kbId: string;
  documents: KBDocument[];
  editingDataset?: EvalDataset | null;
  targetDatasetId?: string | null;
  editingCase?: EvalCase | null;
  initialMode?: "dataset" | "case" | "import";
  onCompleted: (datasetId?: string) => Promise<void> | void;
}

export function EvalDatasetModal({
  open,
  onOpenChange,
  kbId,
  documents,
  editingDataset = null,
  targetDatasetId = null,
  editingCase = null,
  initialMode = "dataset",
  onCompleted,
}: EvalDatasetModalProps) {
  const readyDocs = documents.filter((d) => d.status === "ready");
  const modeKey = `${open}-${initialMode}-${editingDataset?.id || ""}-${targetDatasetId || ""}-${editingCase?.id || ""}`;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && (
        <EvalDatasetModalBody
          key={modeKey}
          kbId={kbId}
          documents={readyDocs.length > 0 ? readyDocs : documents}
          editingDataset={editingDataset}
          targetDatasetId={targetDatasetId}
          editingCase={editingCase}
          initialMode={initialMode}
          onClose={() => onOpenChange(false)}
          onCompleted={onCompleted}
        />
      )}
    </Dialog>
  );
}

interface EvalDatasetModalBodyProps {
  kbId: string;
  documents: KBDocument[];
  editingDataset: EvalDataset | null;
  targetDatasetId: string | null;
  editingCase: EvalCase | null;
  initialMode: "dataset" | "case" | "import";
  onClose: () => void;
  onCompleted: (datasetId?: string) => Promise<void> | void;
}

function EvalDatasetModalBody({
  kbId,
  documents,
  editingDataset,
  targetDatasetId,
  editingCase,
  initialMode,
  onClose,
  onCompleted,
}: EvalDatasetModalBodyProps) {
  const [modalMode, setModalMode] = useState<"dataset" | "case" | "import">(initialMode);
  const [name, setName] = useState(editingDataset?.name || "");
  const [description, setDescription] = useState(editingDataset?.description || "");

  const [question, setQuestion] = useState(editingCase?.question || "");
  const [expectedAnswer, setExpectedAnswer] = useState(editingCase?.expected_answer || "");
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>(
    editingCase?.expected_document_ids || []
  );
  const [expectedPagesText, setExpectedPagesText] = useState(
    (editingCase?.expected_pages || []).join(", ")
  );
  const [expectAbstention, setExpectAbstention] = useState(
    Boolean(editingCase?.expect_abstention)
  );
  const [tagsText, setTagsText] = useState((editingCase?.tags || []).join(", "));
  const [filterJsonText, setFilterJsonText] = useState(
    editingCase?.metadata_filter ? JSON.stringify(editingCase.metadata_filter, null, 2) : ""
  );

  const [importFormat, setImportFormat] = useState<"jsonl" | "csv">("jsonl");
  const [importContent, setImportContent] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const toggleDoc = (docId: string) => {
    setSelectedDocIds((prev) =>
      prev.includes(docId) ? prev.filter((id) => id !== docId) : [...prev, docId]
    );
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.name.toLowerCase().endsWith(".csv")) {
      setImportFormat("csv");
    } else if (file.name.toLowerCase().endsWith(".jsonl")) {
      setImportFormat("jsonl");
    }
    const text = await file.text();
    setImportContent(text);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSubmitting(true);
    try {
      if (modalMode === "dataset") {
        if (editingDataset) {
          await apiFetch(`/api/kbs/${kbId}/eval-datasets/${editingDataset.id}`, {
            method: "PATCH",
            json: { name: name.trim(), description: description.trim() },
          });
          await onCompleted(editingDataset.id);
        } else {
          const res = await apiFetch<{ dataset: EvalDataset }>(
            `/api/kbs/${kbId}/eval-datasets`,
            {
              method: "POST",
              json: { name: name.trim(), description: description.trim() },
            }
          );
          await onCompleted(res.dataset.id);
        }
        onClose();
        return;
      }

      const dsId = editingCase?.dataset_id || targetDatasetId;
      if (!dsId) {
        setErrorMsg("Select a dataset before adding evaluation cases.");
        return;
      }

      if (modalMode === "import") {
        await apiFetch(`/api/kbs/${kbId}/eval-datasets/${dsId}/cases`, {
          method: "POST",
          json: { format: importFormat, content: importContent },
        });
        await onCompleted(dsId);
        onClose();
        return;
      }

      let parsedFilter: Record<string, unknown> | null = null;
      if (filterJsonText.trim()) {
        try {
          parsedFilter = JSON.parse(filterJsonText) as Record<string, unknown>;
        } catch {
          setErrorMsg("Metadata filter must be valid JSON.");
          return;
        }
      }

      const payload = {
        question: question.trim(),
        expected_answer: expectedAnswer.trim() || null,
        expected_document_ids: selectedDocIds,
        expected_pages: parseCommaSeparatedInts(expectedPagesText),
        expect_abstention: expectAbstention,
        metadata_filter: parsedFilter,
        tags: parseCommaSeparatedTags(tagsText),
      };

      if (editingCase) {
        await apiFetch(`/api/kbs/${kbId}/eval-datasets/${dsId}/cases/${editingCase.id}`, {
          method: "PATCH",
          json: payload,
        });
      } else {
        await apiFetch(`/api/kbs/${kbId}/eval-datasets/${dsId}/cases`, {
          method: "POST",
          json: payload,
        });
      }
      await onCompleted(dsId);
      onClose();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError || err instanceof Error
          ? err.message
          : "Failed to save evaluation data."
      );
    } finally {
      setSubmitting(false);
    }
  };

  const title =
    modalMode === "dataset"
      ? editingDataset
        ? "Edit Evaluation Dataset"
        : "Create Evaluation Dataset"
      : modalMode === "import"
        ? "Bulk Import Evaluation Cases"
        : editingCase
          ? "Edit Evaluation Case"
          : "Add Evaluation Case";

  return (
    <DialogContent className="flex flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl">
      <DialogHeader className="border-b border-border px-5 py-4">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>
          Curate golden Q&amp;A cases, ground-truth citations, and negative abstention checks.
        </DialogDescription>
      </DialogHeader>

      <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <DialogBody className="space-y-4 px-5 py-4">
          {!editingDataset && !editingCase && targetDatasetId && initialMode !== "dataset" && (
            <SegmentedControlField
              ariaLabel="Case creation mode"
              size="sm"
              value={modalMode === "import" ? "import" : "case"}
              onValueChange={(v) => setModalMode(v)}
              options={[
                {
                  value: "case",
                  label: (
                    <span className="inline-flex items-center gap-1">
                      <Plus className="size-3.5" aria-hidden="true" />
                      Single Case
                    </span>
                  ),
                },
                {
                  value: "import",
                  label: (
                    <span className="inline-flex items-center gap-1">
                      <FileUp className="size-3.5" aria-hidden="true" />
                      CSV / JSONL Import
                    </span>
                  ),
                },
              ]}
            />
          )}

          {errorMsg && <StatusBanner variant="error">{errorMsg}</StatusBanner>}

          {modalMode === "dataset" && (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="eval-ds-name" className="text-xs font-medium">
                  Dataset Name
                </Label>
                <Input
                  id="eval-ds-name"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Support Policy Golden Set"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="eval-ds-desc" className="text-xs font-medium">
                  Description
                </Label>
                <Textarea
                  id="eval-ds-desc"
                  rows={3}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="What regression scenarios or compliance checks does this set verify?"
                  className="text-xs"
                />
              </div>
            </div>
          )}

          {modalMode === "case" && (
            <div className="space-y-3.5">
              <div className="space-y-1.5">
                <Label htmlFor="eval-case-question" className="text-xs font-medium">
                  Test Question
                </Label>
                <Textarea
                  id="eval-case-question"
                  required
                  rows={2}
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  placeholder="What is the maximum refund window for enterprise accounts?"
                  className="text-xs"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="eval-case-answer" className="text-xs font-medium">
                  Expected Reference Answer (Optional, enables Answer Correctness)
                </Label>
                <Textarea
                  id="eval-case-answer"
                  rows={3}
                  value={expectedAnswer}
                  onChange={(e) => setExpectedAnswer(e.target.value)}
                  placeholder="Reference answer facts to grade generated responses against…"
                  className="text-xs"
                />
              </div>

              <PropertyList>
                <PropertyRow
                  label="Expect Abstention (Negative / Out-of-Scope Case)"
                  description="Enable when the pipeline should refuse or abstain due to missing context."
                  control={
                    <Switch
                      aria-label="Expect abstention"
                      size="sm"
                      checked={expectAbstention}
                      onCheckedChange={setExpectAbstention}
                    />
                  }
                />
              </PropertyList>

              <div className="space-y-1.5">
                <Label className="text-xs font-medium tabular-nums">
                  Expected Source Documents ({selectedDocIds.length} selected)
                </Label>
                {documents.length === 0 ? (
                  <p className="text-[11px] text-muted-foreground">
                    No indexed documents in this KB yet.
                  </p>
                ) : (
                  <div className="max-h-36 divide-y divide-border overflow-y-auto rounded-lg border border-border bg-card">
                    {documents.map((doc) => (
                      <label
                        key={doc.id}
                        className="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-xs text-foreground hover:bg-muted/40"
                      >
                        <Checkbox
                          checked={selectedDocIds.includes(doc.id)}
                          onCheckedChange={() => toggleDoc(doc.id)}
                        />
                        <span className="min-w-0 flex-1 truncate">{doc.filename}</span>
                        <span className="shrink-0 font-mono text-[10px] text-muted-foreground tabular-nums">
                          {doc.chunk_count} chunks
                        </span>
                      </label>
                    ))}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="eval-case-pages" className="text-xs font-medium">
                    Expected Pages (comma-separated)
                  </Label>
                  <Input
                    id="eval-case-pages"
                    value={expectedPagesText}
                    onChange={(e) => setExpectedPagesText(e.target.value)}
                    placeholder="e.g. 2, 5"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="eval-case-tags" className="text-xs font-medium">
                    Tags (comma-separated)
                  </Label>
                  <Input
                    id="eval-case-tags"
                    value={tagsText}
                    onChange={(e) => setTagsText(e.target.value)}
                    placeholder="e.g. billing, compliance"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="eval-case-filter" className="text-xs font-medium">
                  Optional Metadata Filter JSON
                </Label>
                <Textarea
                  id="eval-case-filter"
                  rows={2}
                  value={filterJsonText}
                  onChange={(e) => setFilterJsonText(e.target.value)}
                  placeholder='{"department": "finance"}'
                  className="font-mono text-xs"
                />
              </div>
            </div>
          )}

          {modalMode === "import" && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label className="text-xs font-medium">Format</Label>
                  <SelectField
                    ariaLabel="Bulk import format"
                    size="sm"
                    value={importFormat}
                    onValueChange={(val) => setImportFormat(val as "jsonl" | "csv")}
                    options={[
                      { value: "jsonl", label: "JSONL (recommended)" },
                      { value: "csv", label: "CSV (with header row)" },
                    ]}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="eval-import-file" className="text-xs font-medium">
                    Load from File (.jsonl / .csv)
                  </Label>
                  <Input
                    id="eval-import-file"
                    type="file"
                    accept=".jsonl,.csv,.txt"
                    onChange={(e) => void handleFileUpload(e)}
                    className="cursor-pointer"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="eval-import-content" className="text-xs font-medium">
                  Paste Cases (max 200 per batch)
                </Label>
                <Textarea
                  id="eval-import-content"
                  required
                  rows={8}
                  value={importContent}
                  onChange={(e) => setImportContent(e.target.value)}
                  placeholder={
                    importFormat === "jsonl"
                      ? '{"question":"What is the SLA?","expected_answer":"99.9% uptime","tags":["sla"]}'
                      : 'question,expected_answer,expect_abstention,tags\n"What is the SLA?","99.9% uptime",false,"sla"'
                  }
                  className="font-mono text-xs"
                />
              </div>
            </div>
          )}
        </DialogBody>

        <DialogFooter className="mx-0 mb-0 px-5 py-3.5">
          <Button type="button" variant="outline" onClick={onClose} className="cursor-pointer">
            Cancel
          </Button>
          <Button type="submit" disabled={submitting} className="cursor-pointer">
            {submitting && <Loader2 className="animate-spin" aria-hidden="true" />}
            {modalMode === "import" ? "Import Cases" : "Save"}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
