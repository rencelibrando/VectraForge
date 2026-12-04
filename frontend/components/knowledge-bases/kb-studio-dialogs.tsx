"use client";

import React from "react";
import dynamic from "next/dynamic";
import { Loader2 } from "lucide-react";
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
import type {
  ChunkingStrategy,
  EmbeddingModel,
  KBDocument,
  KnowledgeBase,
  ReparseMode,
  SupportedEmbeddingDim,
} from "@/types/rag-contracts";

const DocumentPreview = dynamic(
  () => import("@/components/document-preview").then((mod) => mod.DocumentPreview),
  {
    ssr: false,
    loading: () => (
      <div className="h-full flex items-center justify-center text-xs text-muted-foreground gap-2">
        <Loader2 className="w-4 h-4 animate-spin text-primary" aria-hidden="true" />
        Loading document preview…
      </div>
    ),
  }
);

const EmbeddingModelPicker = dynamic(
  () =>
    import("@/components/knowledge-bases/embedding-model-picker").then(
      (mod) => mod.EmbeddingModelPicker
    ),
  {
    ssr: false,
    loading: () => (
      <div className="py-8 flex items-center justify-center text-xs text-muted-foreground gap-2">
        <Loader2 className="w-4 h-4 animate-spin text-primary" aria-hidden="true" />
        Loading embedding catalog…
      </div>
    ),
  }
);

const STRATEGY_OPTIONS: Array<{ value: ChunkingStrategy; label: string }> = [
  { value: "recursive", label: "Recursive" },
  { value: "heading", label: "Heading-Aware" },
  { value: "sentence", label: "Sentence" },
  { value: "fixed_words", label: "Fixed Window" },
];

const REPARSE_OPTIONS: Array<{ value: ReparseMode; label: string }> = [
  {
    value: "none",
    label: "Reuse cached extracted text (fastest, embeddings & chunking only)",
  },
  {
    value: "ocr_only",
    label: "Re-OCR scanned PDFs and images with active PaddleOCR engine",
  },
  { value: "all", label: "Re-parse every document from private storage" },
];

interface KbStudioDialogsProps {
  kb: KnowledgeBase;
  activeWorkspaceId: string | null;
  documentCount: number;
  previewDoc: KBDocument | null;
  onClosePreview: () => void;
  deletingDoc: KBDocument | null;
  deletingDocBusy: boolean;
  onCloseDeleteDoc: () => void;
  onConfirmDeleteDoc: () => Promise<void>;
  isReindexOpen: boolean;
  onReindexOpenChange: (open: boolean) => void;
  embeddingModels: EmbeddingModel[];
  loadingModels: boolean;
  reindexModelId: string;
  reindexDim: SupportedEmbeddingDim;
  reindexConnId: string | null;
  onSelectReindexModel: (sel: {
    modelId: string;
    dim: SupportedEmbeddingDim;
    connectionId: string | null;
  }) => void;
  reindexStrategy: ChunkingStrategy;
  onReindexStrategyChange: (val: ChunkingStrategy) => void;
  reindexChunkSize: number;
  onReindexChunkSizeChange: (val: number) => void;
  reindexChunkOverlap: number;
  onReindexChunkOverlapChange: (val: number) => void;
  reindexReparseMode: ReparseMode;
  onReindexReparseModeChange: (val: ReparseMode) => void;
  reindexingBusy: boolean;
  reindexError: string | null;
  onConfirmReindex: () => Promise<void>;
  isDeleteKbOpen: boolean;
  onDeleteKbOpenChange: (open: boolean) => void;
  deleteKbConfirm: string;
  onDeleteKbConfirmChange: (val: string) => void;
  deletingKb: boolean;
  onConfirmDeleteKb: () => Promise<void>;
}

/**
 * Consolidated dialogs for KB Studio (Document Preview, Delete Document,
 * Zero-Downtime Re-Index, and Delete Knowledge Base).
 */
export function KbStudioDialogs({
  kb,
  activeWorkspaceId,
  documentCount,
  previewDoc,
  onClosePreview,
  deletingDoc,
  deletingDocBusy,
  onCloseDeleteDoc,
  onConfirmDeleteDoc,
  isReindexOpen,
  onReindexOpenChange,
  embeddingModels,
  loadingModels,
  reindexModelId,
  reindexDim,
  reindexConnId,
  onSelectReindexModel,
  reindexStrategy,
  onReindexStrategyChange,
  reindexChunkSize,
  onReindexChunkSizeChange,
  reindexChunkOverlap,
  onReindexChunkOverlapChange,
  reindexReparseMode,
  onReindexReparseModeChange,
  reindexingBusy,
  reindexError,
  onConfirmReindex,
  isDeleteKbOpen,
  onDeleteKbOpenChange,
  deleteKbConfirm,
  onDeleteKbConfirmChange,
  deletingKb,
  onConfirmDeleteKb,
}: KbStudioDialogsProps) {
  return (
    <>
      <Dialog open={Boolean(previewDoc)} onOpenChange={(open) => !open && onClosePreview()}>
        <DialogContent className="sm:max-w-4xl h-[82vh] p-0 flex flex-col overflow-hidden bg-card border-border rounded-2xl">
          <DialogHeader className="p-5 pb-3 border-b border-border/60">
            <DialogTitle className="truncate pr-8">
              {previewDoc?.filename || "Document Preview"}
            </DialogTitle>
            <DialogDescription className="text-xs">
              Authorized private preview via short-lived 60s HMAC token / Bearer session.
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="p-4 flex-1 min-h-0">
            {previewDoc && (
              <DocumentPreview
                document={previewDoc}
                kbId={kb.id}
                workspaceId={activeWorkspaceId || undefined}
                className="h-full"
              />
            )}
          </DialogBody>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(deletingDoc)} onOpenChange={(open) => !open && onCloseDeleteDoc()}>
        <DialogContent className="sm:max-w-md p-0 flex flex-col overflow-hidden bg-card border-border rounded-2xl">
          <DialogHeader className="p-5 pb-4 border-b border-border/60">
            <DialogTitle>Delete Document</DialogTitle>
            <DialogDescription className="text-xs mt-1">
              Permanently remove <strong>{deletingDoc?.filename}</strong>, its private storage blob,
              and all {deletingDoc?.chunk_count ?? 0} indexed chunks?
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="mx-0 mb-0 p-4 bg-muted/30 border-t border-border">
            <Button
              type="button"
              variant="outline"
              onClick={onCloseDeleteDoc}
              className="rounded-xl cursor-pointer"
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={deletingDocBusy}
              onClick={() => void onConfirmDeleteDoc()}
              className="rounded-xl cursor-pointer"
            >
              {deletingDocBusy && <Loader2 className="w-4 h-4 mr-1.5 animate-spin" aria-hidden="true" />}
              Delete Document
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={isReindexOpen} onOpenChange={onReindexOpenChange}>
        <DialogContent className="sm:max-w-2xl p-0 flex flex-col overflow-hidden bg-card border-border rounded-2xl">
          <DialogHeader className="p-5 pb-4 border-b border-border/60">
            <DialogTitle>Switch Embedding Model &amp; Zero-Downtime Re-Index</DialogTitle>
            <DialogDescription className="text-xs mt-1">
              Builds index version v{kb.active_index_version + 1} in the background while live
              queries continue serving from v{kb.active_index_version}.
            </DialogDescription>
          </DialogHeader>

          <DialogBody className="p-5 space-y-4">
            <EmbeddingModelPicker
              models={embeddingModels}
              loading={loadingModels}
              selectedModelId={reindexModelId}
              selectedConnectionId={reindexConnId}
              selectedDim={reindexDim}
              onSelect={({ model, dim, connectionId }) =>
                onSelectReindexModel({
                  modelId: model.id,
                  dim,
                  connectionId,
                })
              }
            />

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="reindex-strategy" className="text-xs font-medium">
                  Strategy
                </Label>
                <SelectField
                  id="reindex-strategy"
                  size="sm"
                  value={reindexStrategy}
                  onValueChange={(v) => onReindexStrategyChange(v as ChunkingStrategy)}
                  options={STRATEGY_OPTIONS}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="reindex-chunk-size" className="text-xs font-medium">
                  Chunk Size (tokens)
                </Label>
                <Input
                  id="reindex-chunk-size"
                  type="number"
                  min={100}
                  max={4000}
                  value={reindexChunkSize}
                  onChange={(e) => onReindexChunkSizeChange(Number(e.target.value) || 100)}
                  className="rounded-xl h-9 text-xs"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="reindex-chunk-overlap" className="text-xs font-medium">
                  Overlap (tokens)
                </Label>
                <Input
                  id="reindex-chunk-overlap"
                  type="number"
                  min={0}
                  max={Math.floor(reindexChunkSize / 2)}
                  value={reindexChunkOverlap}
                  onChange={(e) =>
                    onReindexChunkOverlapChange(Math.max(0, Number(e.target.value) || 0))
                  }
                  className="rounded-xl h-9 text-xs"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="reindex-reparse-mode" className="text-xs font-medium">
                Document Re-Parse Mode
              </Label>
              <SelectField
                id="reindex-reparse-mode"
                size="sm"
                value={reindexReparseMode}
                onValueChange={(v) => onReindexReparseModeChange(v as ReparseMode)}
                options={REPARSE_OPTIONS}
              />
            </div>

            {reindexError && <StatusBanner variant="error">{reindexError}</StatusBanner>}
          </DialogBody>

          <DialogFooter className="mx-0 mb-0 p-4 bg-muted/30 border-t border-border">
            <Button
              type="button"
              variant="outline"
              onClick={() => onReindexOpenChange(false)}
              className="rounded-xl cursor-pointer"
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={reindexingBusy}
              onClick={() => void onConfirmReindex()}
              className="rounded-xl cursor-pointer"
            >
              {reindexingBusy && <Loader2 className="w-4 h-4 mr-1.5 animate-spin" aria-hidden="true" />}
              Start Zero-Downtime Re-Index
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={isDeleteKbOpen} onOpenChange={onDeleteKbOpenChange}>
        <DialogContent className="sm:max-w-md p-0 flex flex-col overflow-hidden bg-card border-border rounded-2xl">
          <DialogHeader className="p-5 pb-4 border-b border-border/60">
            <DialogTitle>Delete Knowledge Base</DialogTitle>
            <DialogDescription className="text-xs mt-1">
              This permanently removes <strong>{kb.name}</strong>, all {documentCount} private
              storage files, and all vector chunks. Type the KB name to confirm.
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="p-5">
            <div className="space-y-1.5">
              <Label htmlFor="delete-kb-confirm-name" className="text-xs font-medium">
                Knowledge base name
              </Label>
              <Input
                id="delete-kb-confirm-name"
                value={deleteKbConfirm}
                onChange={(e) => onDeleteKbConfirmChange(e.target.value)}
                placeholder={kb.name}
                className="rounded-xl h-9 text-xs"
              />
            </div>
          </DialogBody>
          <DialogFooter className="mx-0 mb-0 p-4 bg-muted/30 border-t border-border">
            <Button
              type="button"
              variant="outline"
              onClick={() => onDeleteKbOpenChange(false)}
              className="rounded-xl cursor-pointer"
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={deletingKb || deleteKbConfirm !== kb.name}
              onClick={() => void onConfirmDeleteKb()}
              className="rounded-xl cursor-pointer"
            >
              {deletingKb && <Loader2 className="w-4 h-4 mr-1.5 animate-spin" aria-hidden="true" />}
              Delete Knowledge Base
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
