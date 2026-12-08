"use client";

import React, { useState } from "react";
import { Loader2, Plus, RotateCcw, Save, Trash2 } from "lucide-react";
import { PropertyList, PropertyRow } from "@/components/layout/page-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { DEFAULT_PROCESSING_CONFIG } from "@/lib/processing-config";
import type {
  KbProcessingConfig,
  OcrMode,
  PiiEntityType,
  TabularMode,
} from "@/types/rag-contracts";

const TABULAR_MODE_OPTIONS: Array<{ value: TabularMode; label: string }> = [
  { value: "markdown_table", label: "Markdown Tables (| col |)" },
  { value: "row_kv_records", label: "Row Key-Value Records (Header: Value)" },
];

const OCR_MODE_OPTIONS: Array<{ value: OcrMode; label: string }> = [
  { value: "scanned_only", label: "Scanned Pages Only (Default)" },
  { value: "embedded_images", label: "Hybrid: Text + Embedded Figures" },
  { value: "force_all", label: "Force OCR Every Page" },
];

const PII_ENTITY_OPTIONS: Array<{ id: PiiEntityType; label: string }> = [
  { id: "email", label: "Emails" },
  { id: "phone", label: "Phone Numbers" },
  { id: "credit_card", label: "Credit Cards (Luhn)" },
  { id: "ssn_id", label: "SSN / Gov IDs" },
];

interface DataProcessingCardProps {
  processingConfig: KbProcessingConfig;
  onChange: (next: KbProcessingConfig) => void;
  canEdit: boolean;
  isReindexing: boolean;
  saving: boolean;
  feedback: { type: "success" | "error"; message: string } | null;
  onSave: () => Promise<boolean>;
}

/**
 * Per-KB declarative ingestion data-processing panel (D1-D6, I2, I6).
 */
export function DataProcessingCard({
  processingConfig,
  onChange,
  canEdit,
  isReindexing,
  saving,
  feedback,
  onSave,
}: DataProcessingCardProps) {
  const [newRuleLabel, setNewRuleLabel] = useState("");
  const [newRulePattern, setNewRulePattern] = useState("");
  const disabled = !canEdit || isReindexing || saving;

  const piiCfg = processingConfig.ingest_pii_redaction;

  const togglePiiEntity = (entity: PiiEntityType) => {
    const exists = piiCfg.entities.includes(entity);
    const nextEntities = exists
      ? piiCfg.entities.filter((e) => e !== entity)
      : [...piiCfg.entities, entity];
    onChange({
      ...processingConfig,
      ingest_pii_redaction: { ...piiCfg, entities: nextEntities },
    });
  };

  const handleAddCustomRule = () => {
    const label = newRuleLabel.trim();
    const pattern = newRulePattern.trim();
    if (!label || !pattern || piiCfg.custom_patterns.length >= 10) return;
    onChange({
      ...processingConfig,
      ingest_pii_redaction: {
        ...piiCfg,
        custom_patterns: [...piiCfg.custom_patterns, { label, pattern }],
      },
    });
    setNewRuleLabel("");
    setNewRulePattern("");
  };

  const handleRemoveCustomRule = (idx: number) => {
    onChange({
      ...processingConfig,
      ingest_pii_redaction: {
        ...piiCfg,
        custom_patterns: piiCfg.custom_patterns.filter((_, i) => i !== idx),
      },
    });
  };

  return (
    <div className="space-y-4">
      <PropertyList>
        <PropertyRow
          label="Unicode NFKC & Whitespace Normalization"
          description="Repairs ligatures, zero-width control chars, and extra blank lines."
          control={
            <Switch
              id="proc-text-norm"
              aria-label="Unicode NFKC and whitespace normalization"
              size="sm"
              checked={processingConfig.text_normalization}
              disabled={disabled}
              onCheckedChange={(checked) =>
                onChange({ ...processingConfig, text_normalization: checked })
              }
            />
          }
        />
        <PropertyRow
          label="PDF Cross-Line De-Hyphenation"
          description="Rejoins split prose words across PDF line breaks while preserving code blocks."
          control={
            <Switch
              id="proc-dehyphenate"
              aria-label="PDF cross-line de-hyphenation"
              size="sm"
              checked={processingConfig.dehyphenate_pdf}
              disabled={disabled || !processingConfig.text_normalization}
              onCheckedChange={(checked) =>
                onChange({ ...processingConfig, dehyphenate_pdf: checked })
              }
            />
          }
        />
        <PropertyRow
          label="Strip Repeating Headers, Footers & Page Numbers"
          description="Removes boilerplate repeating across multi-page documents."
          control={
            <div className="flex items-center gap-2.5">
              {processingConfig.strip_headers_footers && (
                <div className="flex items-center gap-1.5">
                  <Label
                    htmlFor="proc-hf-ratio"
                    className="text-[11px] whitespace-nowrap text-muted-foreground"
                  >
                    Min Ratio
                  </Label>
                  <Input
                    id="proc-hf-ratio"
                    type="number"
                    min={0.3}
                    max={1.0}
                    step={0.05}
                    value={processingConfig.header_footer_min_page_ratio}
                    disabled={disabled}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      if (Number.isFinite(val)) {
                        onChange({
                          ...processingConfig,
                          header_footer_min_page_ratio: val,
                        });
                      }
                    }}
                    onBlur={(e) => {
                      const val = Number(e.target.value);
                      const clamped = Number.isFinite(val)
                        ? Math.max(0.3, Math.min(1.0, val))
                        : 0.6;
                      onChange({
                        ...processingConfig,
                        header_footer_min_page_ratio: clamped,
                      });
                    }}
                    className="h-7 w-20 text-xs tabular-nums"
                  />
                </div>
              )}
              <Switch
                id="proc-strip-hf"
                aria-label="Strip repeating headers and footers"
                size="sm"
                checked={processingConfig.strip_headers_footers}
                disabled={disabled}
                onCheckedChange={(checked) =>
                  onChange({ ...processingConfig, strip_headers_footers: checked })
                }
              />
            </div>
          }
        />
        <PropertyRow
          label="Strip Table-of-Contents Dot Leaders"
          description="Drops dotted TOC index lines before chunking."
          control={
            <Switch
              id="proc-strip-toc"
              aria-label="Strip table of contents dot leaders"
              size="sm"
              checked={processingConfig.strip_toc_lines}
              disabled={disabled}
              onCheckedChange={(checked) =>
                onChange({ ...processingConfig, strip_toc_lines: checked })
              }
            />
          }
        />
        <PropertyRow
          label="Extract PDF Tables via Layout Analysis"
          description="Detects structured PDF tables and deduplicates overlapping raw text blocks."
          control={
            <Switch
              id="proc-extract-tables"
              aria-label="Extract PDF tables via layout analysis"
              size="sm"
              checked={processingConfig.extract_tables}
              disabled={disabled}
              onCheckedChange={(checked) =>
                onChange({ ...processingConfig, extract_tables: checked })
              }
            />
          }
        />
        <PropertyRow
          label="Fast-Skip Blank Scanned Pages"
          description="Skips uniform blank scan pages before invoking OCR."
          control={
            <Switch
              id="proc-skip-blank"
              aria-label="Fast-skip blank scanned pages"
              size="sm"
              checked={processingConfig.skip_blank_pages}
              disabled={disabled}
              onCheckedChange={(checked) =>
                onChange({ ...processingConfig, skip_blank_pages: checked })
              }
            />
          }
        />
        <PropertyRow
          label="Language & Keyphrases Enrichment"
          description="Tags detected language, document title, and keyphrases onto chunk metadata."
          control={
            <Switch
              id="proc-enrich-meta"
              aria-label="Language and keyphrases enrichment"
              size="sm"
              checked={processingConfig.enrich_metadata}
              disabled={disabled}
              onCheckedChange={(checked) =>
                onChange({ ...processingConfig, enrich_metadata: checked })
              }
            />
          }
        />
        <PropertyRow
          label="Exact Chunk Deduplication"
          description="Drops identical whitespace-normalized chunks."
          control={
            <Switch
              id="proc-dedupe-exact"
              aria-label="Exact chunk deduplication"
              size="sm"
              checked={processingConfig.deduplicate_chunks}
              disabled={disabled}
              onCheckedChange={(checked) =>
                onChange({ ...processingConfig, deduplicate_chunks: checked })
              }
            />
          }
        />
        <PropertyRow
          label="Near-Duplicate SimHash Pruning"
          description="64-bit fingerprint pruning for near-duplicate boilerplate chunks."
          control={
            <Switch
              id="proc-dedupe-near"
              aria-label="Near-duplicate SimHash pruning"
              size="sm"
              checked={processingConfig.near_deduplicate_chunks}
              disabled={disabled}
              onCheckedChange={(checked) =>
                onChange({ ...processingConfig, near_deduplicate_chunks: checked })
              }
            />
          }
        />
      </PropertyList>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="proc-tabular-mode" className="text-xs font-medium">
            Tabular Serialization
          </Label>
          <SelectField
            id="proc-tabular-mode"
            size="sm"
            value={processingConfig.tabular_mode}
            disabled={disabled}
            onValueChange={(v) => onChange({ ...processingConfig, tabular_mode: v as TabularMode })}
            options={TABULAR_MODE_OPTIONS}
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="proc-ocr-mode" className="text-xs font-medium">
            PDF OCR Mode
          </Label>
          <SelectField
            id="proc-ocr-mode"
            size="sm"
            value={processingConfig.ocr_mode}
            disabled={disabled}
            onValueChange={(v) => onChange({ ...processingConfig, ocr_mode: v as OcrMode })}
            options={OCR_MODE_OPTIONS}
          />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="space-y-1.5">
          <Label htmlFor="proc-min-tokens" className="text-xs font-medium">
            Min Chunk Tokens (0-200)
          </Label>
          <Input
            id="proc-min-tokens"
            type="number"
            min={0}
            max={200}
            value={processingConfig.min_chunk_tokens}
            disabled={disabled}
            onChange={(e) => {
              const n = Number.parseInt(e.target.value, 10);
              onChange({
                ...processingConfig,
                min_chunk_tokens: Number.isNaN(n) ? 0 : Math.max(0, Math.min(200, n)),
              });
            }}
            className="tabular-nums"
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="proc-min-alnum" className="text-xs font-medium">
            Min Alnum Ratio (0.00-0.95)
          </Label>
          <Input
            id="proc-min-alnum"
            type="number"
            min={0}
            max={0.95}
            step={0.05}
            value={processingConfig.min_alnum_ratio}
            disabled={disabled}
            onChange={(e) => {
              const n = Number(e.target.value);
              if (Number.isFinite(n)) {
                onChange({
                  ...processingConfig,
                  min_alnum_ratio: Math.max(0, Math.min(0.95, n)),
                });
              }
            }}
            className="tabular-nums"
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="proc-simhash-dist" className="text-xs font-medium">
            SimHash Max Hamming (0-12)
          </Label>
          <Input
            id="proc-simhash-dist"
            type="number"
            min={0}
            max={12}
            value={processingConfig.simhash_max_hamming_distance}
            disabled={disabled || !processingConfig.near_deduplicate_chunks}
            onChange={(e) => {
              const n = Number.parseInt(e.target.value, 10);
              onChange({
                ...processingConfig,
                simhash_max_hamming_distance: Number.isNaN(n) ? 3 : Math.max(0, Math.min(12, n)),
              });
            }}
            className="tabular-nums"
          />
        </div>
      </div>

      <PropertyList>
        <PropertyRow
          label="Ingestion-Time PII Scrubbing"
          description="Masks built-in PII and custom regex rules before saving extracted text or chunks."
          control={
            <Switch
              id="proc-ingest-pii"
              aria-label="Enable ingestion-time PII scrubbing"
              size="sm"
              checked={piiCfg.enabled}
              disabled={disabled}
              onCheckedChange={(checked) =>
                onChange({
                  ...processingConfig,
                  ingest_pii_redaction: { ...piiCfg, enabled: checked },
                })
              }
            />
          }
        />

        {piiCfg.enabled && (
          <div className="space-y-3 bg-muted/15 px-4 py-3">
            <div className="flex flex-wrap items-center gap-4">
              {PII_ENTITY_OPTIONS.map((opt) => {
                const checkboxId = `proc-pii-entity-${opt.id}`;
                return (
                  <div key={opt.id} className="inline-flex items-center gap-2 text-xs">
                    <Checkbox
                      id={checkboxId}
                      checked={piiCfg.entities.includes(opt.id)}
                      disabled={disabled}
                      onCheckedChange={() => togglePiiEntity(opt.id)}
                    />
                    <Label htmlFor={checkboxId} className="cursor-pointer text-xs font-normal">
                      {opt.label}
                    </Label>
                  </div>
                );
              })}
            </div>

            <div className="space-y-2 border-t border-border pt-3">
              <p className="text-[11px] font-medium text-foreground">
                Custom Regex Rules (max 10, ReDoS-validated)
              </p>

              {piiCfg.custom_patterns.length > 0 && (
                <div className="divide-y divide-border rounded-md border border-border bg-card">
                  {piiCfg.custom_patterns.map((rule, idx) => (
                    <div
                      key={`${rule.label}-${idx}`}
                      className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <Badge variant="secondary" className="font-mono text-[10px]">
                          {rule.label}
                        </Badge>
                        <code className="truncate font-mono text-[11px] text-muted-foreground">
                          {rule.pattern}
                        </code>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        disabled={disabled}
                        aria-label={`Remove custom PII rule ${rule.label}`}
                        onClick={() => handleRemoveCustomRule(idx)}
                        className="cursor-pointer text-muted-foreground hover:text-destructive"
                      >
                        <Trash2 aria-hidden="true" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}

              {canEdit && piiCfg.custom_patterns.length < 10 && (
                <div className="grid grid-cols-1 items-center gap-2 sm:grid-cols-[160px_1fr_auto]">
                  <Input
                    value={newRuleLabel}
                    onChange={(e) => setNewRuleLabel(e.target.value)}
                    disabled={disabled}
                    placeholder="Label (e.g. emp_id)"
                    aria-label="Custom PII rule label"
                  />
                  <Input
                    value={newRulePattern}
                    onChange={(e) => setNewRulePattern(e.target.value)}
                    disabled={disabled}
                    placeholder="Regex (e.g. \bEMP-\d{5}\b)"
                    aria-label="Custom PII rule regex pattern"
                    className="font-mono"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={disabled || !newRuleLabel.trim() || !newRulePattern.trim()}
                    onClick={handleAddCustomRule}
                    className="cursor-pointer"
                  >
                    <Plus aria-hidden="true" />
                    Add Rule
                  </Button>
                </div>
              )}
            </div>
          </div>
        )}
      </PropertyList>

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
              Applies to new uploads and KB re-indexing runs.
            </span>
          )}
        </div>
        {canEdit && (
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled}
              onClick={() => onChange({ ...DEFAULT_PROCESSING_CONFIG })}
              className="cursor-pointer"
            >
              <RotateCcw aria-hidden="true" />
              Reset Defaults
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={disabled}
              onClick={() => void onSave()}
              className="cursor-pointer"
            >
              {saving ? (
                <Loader2 className="animate-spin" aria-hidden="true" />
              ) : (
                <Save aria-hidden="true" />
              )}
              Save Data Processing
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
