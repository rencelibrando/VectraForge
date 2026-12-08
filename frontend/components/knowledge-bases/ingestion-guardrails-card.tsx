"use client";

import { useState } from "react";
import { Loader2, RotateCcw, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiFetch } from "@/lib/api-client";
import type {
  ChunkSizeWarning,
  KbIngestionConfig,
  KnowledgeBase,
  PlatformGuardrailLimits,
} from "@/types/rag-contracts";

interface IngestionGuardrailsCardProps {
  kbId: string;
  workspaceId: string;
  initialConfig?: KbIngestionConfig;
  platformLimits: PlatformGuardrailLimits;
  canAdmin: boolean;
  onUpdated: (kb: KnowledgeBase, warnings: ChunkSizeWarning[]) => void;
}

export function IngestionGuardrailsCard({
  kbId,
  workspaceId,
  initialConfig,
  platformLimits,
  canAdmin,
  onUpdated,
}: IngestionGuardrailsCardProps) {
  const [maxChunksInput, setMaxChunksInput] = useState<string>(
    initialConfig?.max_chunks_per_document != null
      ? String(initialConfig.max_chunks_per_document)
      : ""
  );
  const [maxOcrInput, setMaxOcrInput] = useState<string>(
    initialConfig?.max_ocr_pages != null ? String(initialConfig.max_ocr_pages) : ""
  );
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; message: string } | null>(
    null
  );

  const handleSave = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      const payload: KbIngestionConfig = {
        max_chunks_per_document:
          maxChunksInput.trim() === "" ? null : Number.parseInt(maxChunksInput.trim(), 10),
        max_ocr_pages: maxOcrInput.trim() === "" ? null : Number.parseInt(maxOcrInput.trim(), 10),
      };
      const res = await apiFetch<{
        knowledge_base: KnowledgeBase;
        warnings: ChunkSizeWarning[];
      }>(`/api/kbs/${encodeURIComponent(kbId)}`, {
        method: "PATCH",
        workspaceId,
        json: { ingestion_config: payload },
      });

      const savedCfg = res.knowledge_base.ingestion_config || {};
      setMaxChunksInput(
        savedCfg.max_chunks_per_document != null ? String(savedCfg.max_chunks_per_document) : ""
      );
      setMaxOcrInput(savedCfg.max_ocr_pages != null ? String(savedCfg.max_ocr_pages) : "");
      onUpdated(res.knowledge_base, res.warnings || []);

      const clampWarning = (res.warnings || []).find(
        (w) =>
          w.code === "MAX_CHUNKS_CLAMPED_TO_CEILING" ||
          w.code === "MAX_OCR_PAGES_CLAMPED_TO_CEILING"
      );
      setFeedback({
        type: "success",
        message: clampWarning
          ? `Saved with ceiling clamp: ${clampWarning.message}`
          : "Per-KB ingestion guardrails saved.",
      });
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to save ingestion guardrails.",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleClearOverrides = () => {
    setMaxChunksInput("");
    setMaxOcrInput("");
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="kb-guardrail-max-chunks" className="text-xs font-medium text-foreground">
            Max Chunks per Document
          </Label>
          <Input
            id="kb-guardrail-max-chunks"
            type="number"
            min={1}
            max={platformLimits.max_chunks_per_document_ceiling}
            placeholder={`Platform default (${platformLimits.default_max_chunks_per_document.toLocaleString()})`}
            value={maxChunksInput}
            onChange={(e) => setMaxChunksInput(e.target.value)}
            disabled={!canAdmin || saving}
            className="tabular-nums"
          />
          <p className="text-[11px] text-muted-foreground tabular-nums">
            Default: {platformLimits.default_max_chunks_per_document.toLocaleString()} &middot;
            Ceiling: {platformLimits.max_chunks_per_document_ceiling.toLocaleString()}
          </p>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="kb-guardrail-max-ocr" className="text-xs font-medium text-foreground">
            Max OCR Pages per Scanned PDF
          </Label>
          <Input
            id="kb-guardrail-max-ocr"
            type="number"
            min={0}
            max={platformLimits.max_ocr_pages_ceiling}
            placeholder={`Platform default (${platformLimits.default_max_ocr_pages})`}
            value={maxOcrInput}
            onChange={(e) => setMaxOcrInput(e.target.value)}
            disabled={!canAdmin || saving}
            className="tabular-nums"
          />
          <p className="text-[11px] text-muted-foreground tabular-nums">
            Default: {platformLimits.default_max_ocr_pages} pages &middot; Ceiling:{" "}
            {platformLimits.max_ocr_pages_ceiling} pages
          </p>
        </div>
      </div>

      {!canAdmin && (
        <p className="rounded-md border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
          Only workspace owners and admins can edit per-KB ingestion caps.
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
        <div className="text-xs">
          {feedback ? (
            <span
              role="status"
              className={
                feedback.type === "success"
                  ? "font-medium text-green"
                  : "font-medium text-destructive"
              }
            >
              {feedback.message}
            </span>
          ) : (
            <span className="text-muted-foreground">
              Applies to subsequent uploads and re-parse jobs.
            </span>
          )}
        </div>
        {canAdmin && (
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={saving || (maxChunksInput === "" && maxOcrInput === "")}
              onClick={handleClearOverrides}
              className="cursor-pointer"
            >
              <RotateCcw aria-hidden="true" />
              Use Defaults
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={saving}
              onClick={handleSave}
              className="cursor-pointer"
            >
              {saving ? (
                <Loader2 className="animate-spin" aria-hidden="true" />
              ) : (
                <Save aria-hidden="true" />
              )}
              Save Guardrails
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
