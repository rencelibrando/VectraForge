"use client";

import React, { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { EvalCompareView } from "@/components/knowledge-bases/eval-studio/eval-compare-view";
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
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select";
import { apiFetch } from "@/lib/api-client";
import type { EvalHubKbScorecard, EvalRun } from "@/types/rag-contracts";

interface EvalCompareModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string | null;
  scorecards: EvalHubKbScorecard[];
  initialKbId?: string | null;
}

export function EvalCompareModal({
  open,
  onOpenChange,
  workspaceId,
  scorecards,
  initialKbId = null,
}: EvalCompareModalProps) {
  const comparableKbs = scorecards.filter((s) => s.completed_run_count >= 2);
  const defaultKb =
    (initialKbId && comparableKbs.some((k) => k.kb_id === initialKbId)
      ? initialKbId
      : comparableKbs[0]?.kb_id) || "";

  const [selectedKbId, setSelectedKbId] = useState(defaultKb);
  const [loadedKbId, setLoadedKbId] = useState<string | null>(null);
  const [runs, setRuns] = useState<EvalRun[]>([]);
  const [loadingRuns, setLoadingRuns] = useState(false);
  const [runAId, setRunAId] = useState("");
  const [runBId, setRunBId] = useState("");

  const effectiveKbId = comparableKbs.some((k) => k.kb_id === selectedKbId)
    ? selectedKbId
    : defaultKb;

  useEffect(() => {
    if (!open || !workspaceId || !effectiveKbId) return;
    let cancelled = false;
    const load = async () => {
      setLoadingRuns(true);
      try {
        const res = await apiFetch<{ runs: EvalRun[] }>(
          `/api/kbs/${effectiveKbId}/eval-runs?limit=50`,
          { workspaceId }
        );
        if (cancelled) return;
        const comparable = (res.runs || []).filter(
          (r) => r.status === "completed" || r.status === "cancelled"
        );
        setRuns(comparable);
        setRunBId(comparable[0]?.id || "");
        setRunAId(comparable[1]?.id || comparable[0]?.id || "");
        setLoadedKbId(effectiveKbId);
      } catch {
        if (!cancelled) {
          setRuns([]);
          setRunAId("");
          setRunBId("");
          setLoadedKbId(effectiveKbId);
        }
      } finally {
        if (!cancelled) setLoadingRuns(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [effectiveKbId, open, workspaceId]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl">
        <DialogHeader className="border-b border-border px-5 py-4">
          <DialogTitle>Compare Evaluation Runs (A/B Diff)</DialogTitle>
          <DialogDescription>
            Compare two completed runs from the same Knowledge Base side by side to inspect metric
            deltas and per-case regressions.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4 px-5 py-4">
          {comparableKbs.length === 0 ? (
            <p className="py-8 text-center text-xs text-muted-foreground">
              Complete at least two evaluation runs on a Knowledge Base to compare results.
            </p>
          ) : (
            <>
              <div className="max-w-sm space-y-1.5">
                <Label htmlFor="compare-kb-select" className="text-xs font-medium">
                  Knowledge Base
                </Label>
                <SelectField
                  id="compare-kb-select"
                  size="sm"
                  value={effectiveKbId}
                  onValueChange={setSelectedKbId}
                  options={comparableKbs.map((kb) => ({
                    value: kb.kb_id,
                    label: `${kb.kb_name} (${kb.completed_run_count} completed runs)`,
                  }))}
                />
              </div>

              {loadingRuns || loadedKbId !== effectiveKbId ? (
                <div className="flex items-center justify-center gap-2 py-10 text-xs text-muted-foreground">
                  <Loader2 className="size-4 animate-spin text-primary" aria-hidden="true" />
                  Loading runs for comparison…
                </div>
              ) : (
                <EvalCompareView
                  kbId={effectiveKbId}
                  runs={runs}
                  runAId={runAId}
                  runBId={runBId}
                  onRunAIdChange={setRunAId}
                  onRunBIdChange={setRunBId}
                />
              )}
            </>
          )}
        </DialogBody>
        <DialogFooter className="mx-0 mb-0 px-5 py-3.5">
          <Button
            variant="outline"
            size="sm"
            onClick={() => onOpenChange(false)}
            className="cursor-pointer"
          >
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
