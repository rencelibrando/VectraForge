"use client";

import React, { useState } from "react";
import {
  FileSpreadsheet,
  Filter,
  Loader2,
  Plus,
  RotateCcw,
  Save,
  ShieldAlert,
  Sparkles,
  Trash2,
} from "lucide-react";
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
 * Per-KB declarative ingestion data-processing card (D1-D6, I2, I6).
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
    <Card className="rounded-2xl border-border/80 bg-card shadow-xs">
      <CardHeader className="pb-3 border-b border-border/60">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-sm font-semibold flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-primary" aria-hidden="true" />
            Data Processing, Cleaning &amp; Layout Parsing
          </CardTitle>
          <Badge variant="outline" className="text-[11px] font-normal">
            Applied at Ingest &amp; Re-Index
          </Badge>
        </div>
        <CardDescription className="text-xs">
          Configure Unicode/PDF cleaning, repeating header stripping, ingestion-time PII scrubbing,
          table serialization, hybrid OCR modes, and chunk deduplication.
        </CardDescription>
      </CardHeader>

      <CardContent className="pt-4 space-y-5">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Cleaning & Boilerplate (D1, D2) */}
          <div className="rounded-xl border border-border/70 bg-muted/20 p-3.5 space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
              <Filter className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
              Text Cleaning &amp; Boilerplate
            </div>

            <div className="flex items-start gap-3 text-xs">
              <Switch
                id="proc-text-norm"
                size="sm"
                checked={processingConfig.text_normalization}
                disabled={disabled}
                onCheckedChange={(checked) =>
                  onChange({ ...processingConfig, text_normalization: checked })
                }
              />
              <div className="space-y-0.5">
                <Label htmlFor="proc-text-norm" className="text-xs font-medium cursor-pointer">
                  Unicode NFKC &amp; Whitespace Normalization
                </Label>
                <p className="text-[11px] text-muted-foreground">
                  Repairs ligatures, zero-width control chars, and extra blank lines.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-3 text-xs">
              <Switch
                id="proc-dehyphenate"
                size="sm"
                checked={processingConfig.dehyphenate_pdf}
                disabled={disabled || !processingConfig.text_normalization}
                onCheckedChange={(checked) =>
                  onChange({ ...processingConfig, dehyphenate_pdf: checked })
                }
              />
              <div className="space-y-0.5">
                <Label htmlFor="proc-dehyphenate" className="text-xs font-medium cursor-pointer">
                  PDF Cross-Line De-Hyphenation
                </Label>
                <p className="text-[11px] text-muted-foreground">
                  Rejoins split prose words across PDF line breaks while preserving code blocks.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-3 text-xs">
              <Switch
                id="proc-strip-hf"
                size="sm"
                checked={processingConfig.strip_headers_footers}
                disabled={disabled}
                onCheckedChange={(checked) =>
                  onChange({ ...processingConfig, strip_headers_footers: checked })
                }
              />
              <div className="space-y-1 flex-1">
                <Label htmlFor="proc-strip-hf" className="text-xs font-medium cursor-pointer">
                  Strip Repeating Headers, Footers &amp; Page Numbers
                </Label>
                <p className="text-[11px] text-muted-foreground">
                  Removes boilerplate repeating across multi-page documents.
                </p>
                {processingConfig.strip_headers_footers && (
                  <div className="pt-1 flex items-center gap-2">
                    <Label
                      htmlFor="proc-hf-ratio"
                      className="text-[11px] text-muted-foreground whitespace-nowrap"
                    >
                      Min Page Ratio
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
                      className="h-7 w-20 rounded-lg text-xs"
                    />
                  </div>
                )}
              </div>
            </div>

            <div className="flex items-start gap-3 text-xs">
              <Switch
                id="proc-strip-toc"
                size="sm"
                checked={processingConfig.strip_toc_lines}
                disabled={disabled}
                onCheckedChange={(checked) =>
                  onChange({ ...processingConfig, strip_toc_lines: checked })
                }
              />
              <div className="space-y-0.5">
                <Label htmlFor="proc-strip-toc" className="text-xs font-medium cursor-pointer">
                  Strip Table-of-Contents Dot Leaders
                </Label>
                <p className="text-[11px] text-muted-foreground">
                  Drops dotted TOC index lines before chunking.
                </p>
              </div>
            </div>
          </div>

          {/* Tables, Layout & Hybrid OCR (I2, D4, I6) */}
          <div className="rounded-xl border border-border/70 bg-muted/20 p-3.5 space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
              <FileSpreadsheet className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
              Tables, Layout &amp; Hybrid OCR
            </div>

            <div className="flex items-start gap-3 text-xs">
              <Switch
                id="proc-extract-tables"
                size="sm"
                checked={processingConfig.extract_tables}
                disabled={disabled}
                onCheckedChange={(checked) =>
                  onChange({ ...processingConfig, extract_tables: checked })
                }
              />
              <div className="space-y-0.5">
                <Label htmlFor="proc-extract-tables" className="text-xs font-medium cursor-pointer">
                  Extract PDF Tables via Layout Analysis
                </Label>
                <p className="text-[11px] text-muted-foreground">
                  Detects structured PDF tables and deduplicates overlapping raw text blocks.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label htmlFor="proc-tabular-mode" className="text-[11px] font-medium">
                  Tabular Serialization
                </Label>
                <SelectField
                  id="proc-tabular-mode"
                  size="sm"
                  value={processingConfig.tabular_mode}
                  disabled={disabled}
                  onValueChange={(v) =>
                    onChange({ ...processingConfig, tabular_mode: v as TabularMode })
                  }
                  options={TABULAR_MODE_OPTIONS}
                />
              </div>

              <div className="space-y-1">
                <Label htmlFor="proc-ocr-mode" className="text-[11px] font-medium">
                  PDF OCR Mode
                </Label>
                <SelectField
                  id="proc-ocr-mode"
                  size="sm"
                  value={processingConfig.ocr_mode}
                  disabled={disabled}
                  onValueChange={(v) =>
                    onChange({ ...processingConfig, ocr_mode: v as OcrMode })
                  }
                  options={OCR_MODE_OPTIONS}
                />
              </div>
            </div>

            <div className="flex items-start gap-3 text-xs">
              <Switch
                id="proc-skip-blank"
                size="sm"
                checked={processingConfig.skip_blank_pages}
                disabled={disabled}
                onCheckedChange={(checked) =>
                  onChange({ ...processingConfig, skip_blank_pages: checked })
                }
              />
              <div className="space-y-0.5">
                <Label htmlFor="proc-skip-blank" className="text-xs font-medium cursor-pointer">
                  Fast-Skip Blank Scanned Pages
                </Label>
                <p className="text-[11px] text-muted-foreground">
                  Skips uniform blank scan pages before invoking OCR.
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Enrichment & Chunk Quality (D5, D6) */}
        <div className="rounded-xl border border-border/70 bg-muted/20 p-3.5 space-y-3">
          <div className="text-xs font-semibold text-foreground">
            Metadata Enrichment &amp; Chunk Quality Filtering
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="flex items-start gap-2.5 text-xs">
              <Switch
                id="proc-enrich-meta"
                size="sm"
                checked={processingConfig.enrich_metadata}
                disabled={disabled}
                onCheckedChange={(checked) =>
                  onChange({ ...processingConfig, enrich_metadata: checked })
                }
              />
              <div>
                <Label htmlFor="proc-enrich-meta" className="text-xs font-medium cursor-pointer">
                  Language &amp; Keyphrases
                </Label>
                <p className="text-[11px] text-muted-foreground">
                  Tags language, title, and keyphrases.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-2.5 text-xs">
              <Switch
                id="proc-dedupe-exact"
                size="sm"
                checked={processingConfig.deduplicate_chunks}
                disabled={disabled}
                onCheckedChange={(checked) =>
                  onChange({ ...processingConfig, deduplicate_chunks: checked })
                }
              />
              <div>
                <Label htmlFor="proc-dedupe-exact" className="text-xs font-medium cursor-pointer">
                  Exact Chunk Deduplication
                </Label>
                <p className="text-[11px] text-muted-foreground">
                  Drops identical whitespace-normalized chunks.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-2.5 text-xs">
              <Switch
                id="proc-dedupe-near"
                size="sm"
                checked={processingConfig.near_deduplicate_chunks}
                disabled={disabled}
                onCheckedChange={(checked) =>
                  onChange({ ...processingConfig, near_deduplicate_chunks: checked })
                }
              />
              <div>
                <Label htmlFor="proc-dedupe-near" className="text-xs font-medium cursor-pointer">
                  Near-Duplicate SimHash
                </Label>
                <p className="text-[11px] text-muted-foreground">
                  64-bit fingerprint pruning for near copies.
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
            <div className="space-y-1">
              <Label htmlFor="proc-min-tokens" className="text-[11px] font-medium">
                Min Chunk Tokens (0–200)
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
                className="h-8 rounded-xl text-xs"
              />
            </div>

            <div className="space-y-1">
              <Label htmlFor="proc-min-alnum" className="text-[11px] font-medium">
                Min Alnum Ratio (0.00–0.95)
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
                className="h-8 rounded-xl text-xs"
              />
            </div>

            <div className="space-y-1">
              <Label htmlFor="proc-simhash-dist" className="text-[11px] font-medium">
                SimHash Max Hamming (0–12)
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
                    simhash_max_hamming_distance: Number.isNaN(n)
                      ? 3
                      : Math.max(0, Math.min(12, n)),
                  });
                }}
                className="h-8 rounded-xl text-xs"
              />
            </div>
          </div>
        </div>

        {/* Ingestion PII Scrubbing (D3) */}
        <div className="rounded-xl border border-border/70 bg-muted/20 p-3.5 space-y-3">
          <div className="flex items-start gap-3 text-xs">
            <Switch
              id="proc-ingest-pii"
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
            <div className="space-y-0.5">
              <Label
                htmlFor="proc-ingest-pii"
                className="text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <ShieldAlert className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
                Ingestion-Time PII Scrubbing
              </Label>
              <p className="text-[11px] text-muted-foreground">
                Masks built-in PII and custom regex rules before saving extracted text or chunks.
              </p>
            </div>
          </div>

          {piiCfg.enabled && (
            <div className="space-y-3 pt-1 pl-1">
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
                      <Label htmlFor={checkboxId} className="text-xs font-normal cursor-pointer">
                        {opt.label}
                      </Label>
                    </div>
                  );
                })}
              </div>

              <div className="space-y-2">
                <p className="text-[11px] font-medium text-foreground">
                  Custom Regex Rules (max 10, ReDoS-validated)
                </p>

                {piiCfg.custom_patterns.length > 0 && (
                  <div className="space-y-1.5">
                    {piiCfg.custom_patterns.map((rule, idx) => (
                      <div
                        key={`${rule.label}-${idx}`}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-background px-2.5 py-1.5 text-xs"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <Badge variant="secondary" className="font-mono text-[10px]">
                            {rule.label}
                          </Badge>
                          <code className="font-mono text-[11px] text-muted-foreground truncate">
                            {rule.pattern}
                          </code>
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={disabled}
                          aria-label={`Remove custom PII rule ${rule.label}`}
                          onClick={() => handleRemoveCustomRule(idx)}
                          className="h-6 px-1.5 text-muted-foreground hover:text-destructive cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        </Button>
                      </div>
                    ))}
                  </div>
                )}

                {canEdit && piiCfg.custom_patterns.length < 10 && (
                  <div className="grid grid-cols-1 sm:grid-cols-[160px_1fr_auto] gap-2 items-center">
                    <Input
                      value={newRuleLabel}
                      onChange={(e) => setNewRuleLabel(e.target.value)}
                      disabled={disabled}
                      placeholder="Label (e.g. emp_id)"
                      aria-label="Custom PII rule label"
                      className="h-8 rounded-xl text-xs"
                    />
                    <Input
                      value={newRulePattern}
                      onChange={(e) => setNewRulePattern(e.target.value)}
                      disabled={disabled}
                      placeholder="Regex (e.g. \bEMP-\d{5}\b)"
                      aria-label="Custom PII rule regex pattern"
                      className="h-8 rounded-xl text-xs font-mono"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={disabled || !newRuleLabel.trim() || !newRulePattern.trim()}
                      onClick={handleAddCustomRule}
                      className="h-8 rounded-xl text-xs cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5 mr-1" aria-hidden="true" />
                      Add Rule
                    </Button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </CardContent>

      <CardFooter className="border-t border-border/60 py-3.5 flex flex-wrap items-center justify-between gap-2 bg-muted/15">
        <div className="text-xs">
          {feedback ? (
            <span
              role="status"
              className={
                feedback.type === "success"
                  ? "text-green font-medium"
                  : "text-destructive font-medium"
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
              className="rounded-xl h-8 text-xs cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
              Reset Defaults
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={disabled}
              onClick={() => void onSave()}
              className="rounded-xl h-8 px-3.5 text-xs cursor-pointer"
            >
              {saving ? (
                <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" aria-hidden="true" />
              ) : (
                <Save className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
              )}
              Save Data Processing
            </Button>
          </div>
        )}
      </CardFooter>
    </Card>
  );
}
