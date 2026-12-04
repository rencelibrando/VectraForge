"use client";

import { useState } from "react";
import { ShieldCheck, Save, Loader2, RotateCcw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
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
    <Card className="bg-card border border-border rounded-2xl shadow-sm">
      <CardHeader className="pb-3 border-b border-border/60">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-sm font-semibold">
            <ShieldCheck className="w-4 h-4 text-primary" />
            Ingestion Guardrails (Per-KB Caps)
          </CardTitle>
          <Badge variant="outline" className="text-[11px] font-normal">
            Workspace Owner / Admin
          </Badge>
        </div>
        <CardDescription className="text-xs">
          Override chunk and scanned-PDF OCR caps for this Knowledge Base. Leave blank to inherit
          platform defaults. Values above platform ceilings are clamped automatically.
        </CardDescription>
      </CardHeader>

      <CardContent className="pt-4 space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">
              Max Chunks per Document
            </label>
            <Input
              type="number"
              min={1}
              max={platformLimits.max_chunks_per_document_ceiling}
              placeholder={`Platform default (${platformLimits.default_max_chunks_per_document.toLocaleString()})`}
              value={maxChunksInput}
              onChange={(e) => setMaxChunksInput(e.target.value)}
              disabled={!canAdmin || saving}
              className="rounded-xl h-9 text-xs"
            />
            <p className="text-[11px] text-muted-foreground">
              Platform default: {platformLimits.default_max_chunks_per_document.toLocaleString()} ·
              Platform ceiling: {platformLimits.max_chunks_per_document_ceiling.toLocaleString()}
            </p>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">
              Max OCR Pages per Scanned PDF
            </label>
            <Input
              type="number"
              min={0}
              max={platformLimits.max_ocr_pages_ceiling}
              placeholder={`Platform default (${platformLimits.default_max_ocr_pages})`}
              value={maxOcrInput}
              onChange={(e) => setMaxOcrInput(e.target.value)}
              disabled={!canAdmin || saving}
              className="rounded-xl h-9 text-xs"
            />
            <p className="text-[11px] text-muted-foreground">
              Platform default: {platformLimits.default_max_ocr_pages} pages · Platform ceiling:{" "}
              {platformLimits.max_ocr_pages_ceiling} pages
            </p>
          </div>
        </div>

        {!canAdmin && (
          <p className="text-xs text-muted-foreground bg-muted/40 border border-border rounded-xl px-3 py-2">
            Only workspace owners and admins can edit per-KB ingestion caps.
          </p>
        )}
      </CardContent>

      <CardFooter className="border-t border-border/60 py-3 flex flex-wrap items-center justify-between gap-2 bg-muted/15">
        <div className="text-xs">
          {feedback ? (
            <span
              className={
                feedback.type === "success"
                  ? "text-emerald-600 dark:text-emerald-400 font-medium"
                  : "text-destructive font-medium"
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
              className="rounded-xl h-8 text-xs cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5 mr-1.5" />
              Use Defaults
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={saving}
              onClick={handleSave}
              className="rounded-xl h-8 px-3.5 text-xs cursor-pointer"
            >
              {saving ? (
                <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
              ) : (
                <Save className="w-3.5 h-3.5 mr-1.5" />
              )}
              Save Guardrails
            </Button>
          </div>
        )}
      </CardFooter>
    </Card>
  );
}
