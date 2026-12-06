"use client";

import React, { useEffect, useState } from "react";
import { Loader2, Plus } from "lucide-react";
import { StatusBanner } from "@/components/layout/page-shell";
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
import { apiFetch, ApiError } from "@/lib/api-client";
import {
  buildEvalCaseDraftFromAssistantTurn,
  parseCommaSeparatedInts,
  parseCommaSeparatedTags,
} from "@/lib/eval-studio";
import type { CitationItem, EvalDataset } from "@/types/rag-contracts";

interface SaveToEvalDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  kbId: string;
  kbName?: string;
  question: string;
  answer: string;
  abstained?: boolean;
  citations?: CitationItem[];
}

export function SaveToEvalDialog({
  open,
  onOpenChange,
  kbId,
  kbName,
  question,
  answer,
  abstained = false,
  citations = [],
}: SaveToEvalDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && (
        <SaveToEvalDialogBody
          key={`${kbId}-${question.slice(0, 24)}-${answer.slice(0, 24)}`}
          kbId={kbId}
          kbName={kbName}
          question={question}
          answer={answer}
          abstained={abstained}
          citations={citations}
          onClose={() => onOpenChange(false)}
        />
      )}
    </Dialog>
  );
}

function SaveToEvalDialogBody({
  kbId,
  kbName,
  question: initialQuestion,
  answer: initialAnswer,
  abstained: initialAbstained,
  citations,
  onClose,
}: Omit<SaveToEvalDialogProps, "open" | "onOpenChange"> & { onClose: () => void }) {
  const draft = buildEvalCaseDraftFromAssistantTurn({
    question: initialQuestion,
    answer: initialAnswer,
    abstained: initialAbstained,
    citations,
  });

  const [datasets, setDatasets] = useState<EvalDataset[]>([]);
  const [loadingDatasets, setLoadingDatasets] = useState(true);
  const [selectedDatasetId, setSelectedDatasetId] = useState("");
  const [createNewMode, setCreateNewMode] = useState(false);
  const [newDatasetName, setNewDatasetName] = useState("");
  const [question, setQuestion] = useState(draft.question);
  const [expectedAnswer, setExpectedAnswer] = useState(draft.expected_answer);
  const [expectedPagesText, setExpectedPagesText] = useState(draft.expected_pages.join(", "));
  const [expectAbstention, setExpectAbstention] = useState(draft.expect_abstention);
  const [tagsText, setTagsText] = useState(draft.tags.join(", "));
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [savedSuccess, setSavedSuccess] = useState(false);

  useEffect(() => {
    let active = true;
    const load = async () => {
      setLoadingDatasets(true);
      try {
        const res = await apiFetch<{ datasets: EvalDataset[] }>(
          `/api/kbs/${kbId}/eval-datasets`
        );
        if (!active) return;
        const list = res.datasets || [];
        setDatasets(list);
        if (list.length > 0) {
          setSelectedDatasetId(list[0].id);
        } else {
          setCreateNewMode(true);
        }
      } catch (err) {
        if (active) {
          setErrorMsg(err instanceof Error ? err.message : "Failed to load evaluation datasets.");
        }
      } finally {
        if (active) setLoadingDatasets(false);
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [kbId]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSaving(true);
    try {
      let targetDatasetId = selectedDatasetId;
      if (createNewMode) {
        if (!newDatasetName.trim()) {
          setErrorMsg("Enter a name for the new evaluation dataset.");
          return;
        }
        const created = await apiFetch<{ dataset: EvalDataset }>(
          `/api/kbs/${kbId}/eval-datasets`,
          {
            method: "POST",
            json: {
              name: newDatasetName.trim(),
              description: "Curated from Playground turns",
            },
          }
        );
        targetDatasetId = created.dataset.id;
      }

      if (!targetDatasetId) {
        setErrorMsg("Select or create an evaluation dataset first.");
        return;
      }

      await apiFetch(`/api/kbs/${kbId}/eval-datasets/${targetDatasetId}/cases`, {
        method: "POST",
        json: {
          question: question.trim(),
          expected_answer: expectedAnswer.trim() || null,
          expected_document_ids: draft.expected_document_ids,
          expected_pages: parseCommaSeparatedInts(expectedPagesText),
          expect_abstention: expectAbstention,
          tags: parseCommaSeparatedTags(tagsText),
        },
      });
      setSavedSuccess(true);
      setTimeout(() => onClose(), 700);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError || err instanceof Error
          ? err.message
          : "Failed to save case to dataset."
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <DialogContent className="sm:max-w-lg rounded-2xl border-border bg-card">
      <form onSubmit={handleSubmit} className="flex flex-col min-h-0 gap-4">
        <DialogHeader>
          <DialogTitle>Save Turn to Eval Dataset</DialogTitle>
          <DialogDescription className="text-xs">
            Promote this Playground interaction into a golden regression case for{" "}
            {kbName || "this Knowledge Base"}.
          </DialogDescription>
        </DialogHeader>

        <DialogBody className="space-y-3.5">
          {errorMsg && <StatusBanner variant="error">{errorMsg}</StatusBanner>}
          {savedSuccess && (
            <StatusBanner variant="success">Saved to evaluation dataset.</StatusBanner>
          )}

          {loadingDatasets ? (
            <div className="py-4 flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="w-4 h-4 animate-spin text-primary" aria-hidden="true" />
              Loading datasets...
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <Label className="text-xs font-medium">Target Dataset</Label>
                {datasets.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setCreateNewMode((prev) => !prev)}
                    className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline cursor-pointer"
                  >
                    <Plus className="w-3 h-3" aria-hidden="true" />
                    {createNewMode ? "Use existing dataset" : "New dataset"}
                  </button>
                )}
              </div>
              {createNewMode ? (
                <Input
                  required
                  value={newDatasetName}
                  onChange={(e) => setNewDatasetName(e.target.value)}
                  placeholder="e.g. Playground Regression Set"
                  className="h-9 text-xs rounded-xl"
                />
              ) : (
                <SelectField
                  ariaLabel="Target evaluation dataset"
                  value={selectedDatasetId}
                  onValueChange={setSelectedDatasetId}
                  options={datasets.map((d) => ({
                    value: d.id,
                    label: `${d.name} (${d.case_count} cases)`,
                  }))}
                />
              )}
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="save-eval-q" className="text-xs font-medium">
              Question
            </Label>
            <Textarea
              id="save-eval-q"
              required
              rows={2}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              className="text-xs rounded-xl"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="save-eval-a" className="text-xs font-medium">
              Expected Answer
            </Label>
            <Textarea
              id="save-eval-a"
              rows={3}
              value={expectedAnswer}
              onChange={(e) => setExpectedAnswer(e.target.value)}
              className="text-xs rounded-xl"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="save-eval-pages" className="text-xs font-medium">
                Expected Pages
              </Label>
              <Input
                id="save-eval-pages"
                value={expectedPagesText}
                onChange={(e) => setExpectedPagesText(e.target.value)}
                placeholder="e.g. 1, 4"
                className="h-9 text-xs rounded-xl"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="save-eval-tags" className="text-xs font-medium">
                Tags
              </Label>
              <Input
                id="save-eval-tags"
                value={tagsText}
                onChange={(e) => setTagsText(e.target.value)}
                className="h-9 text-xs rounded-xl"
              />
            </div>
          </div>

          <div className="flex items-center justify-between rounded-xl border border-border bg-muted/20 px-3 py-2 text-xs">
            <span className="text-muted-foreground">
              Captured {draft.expected_document_ids.length} cited source doc(s)
            </span>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <span>Expect Abstention</span>
              <Switch
                size="sm"
                checked={expectAbstention}
                onCheckedChange={setExpectAbstention}
              />
            </label>
          </div>
        </DialogBody>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            className="rounded-xl h-9 text-xs cursor-pointer"
          >
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={saving || loadingDatasets || savedSuccess}
            className="rounded-xl h-9 text-xs cursor-pointer"
          >
            {saving && <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" aria-hidden="true" />}
            Save Case
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
