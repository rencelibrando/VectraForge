"use client";

import React from "react";
import dynamic from "next/dynamic";
import { Loader2 } from "lucide-react";
import { StatusBanner } from "@/components/layout/page-shell";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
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
import { CHUNKING_STRATEGY_OPTIONS } from "@/lib/chunking-config";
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
      <div className="flex h-full items-center justify-center gap-2 text-xs text-muted-foreground">
        <Loader2 className="size-4 animate-spin text-primary" aria-hidden="true" />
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
      <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
        <Loader2 className="size-4 animate-spin text-primary" aria-hidden="true" />
        Loading embedding catalog…
      </div>
    ),
  }
);

const STRATEGY_OPTIONS: Array<{ value: ChunkingStrategy; label: string }> =
  CHUNKING_STRATEGY_OPTIONS.map((o) => ({ value: o.value, label: o.label }));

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
        <DialogContent className="flex h-[82vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-4xl">
          <DialogHeader className="border-b border-border px-5 py-3.5">
            <DialogTitle className="truncate pr-8">
              {previewDoc?.filename || "Document Preview"}
            </DialogTitle>
            <DialogDescription>
              Authorized private preview via short-lived 60s HMAC token / Bearer session.
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="min-h-0 flex-1 p-4">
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

      <AlertDialog open={Boolean(deletingDoc)} onOpenChange={(open) => !open && onCloseDeleteDoc()}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Document</AlertDialogTitle>
            <AlertDialogDescription>
              Permanently remove <strong>{deletingDoc?.filename}</strong>, its private storage blob,
              and all {deletingDoc?.chunk_count ?? 0} indexed chunks?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deletingDocBusy}>Cancel</AlertDialogCancel>
            <Button
              type="button"
              variant="destructive"
              disabled={deletingDocBusy}
              onClick={() => void onConfirmDeleteDoc()}
              className="cursor-pointer"
            >
              {deletingDocBusy && <Loader2 className="animate-spin" aria-hidden="true" />}
              Delete Document
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={isReindexOpen} onOpenChange={onReindexOpenChange}>
        <DialogContent className="flex flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl">
          <DialogHeader className="border-b border-border px-5 py-4">
            <DialogTitle>Switch Embedding Model &amp; Zero-Downtime Re-Index</DialogTitle>
            <DialogDescription>
              Builds index version v{kb.active_index_version + 1} in the background while live
              queries continue serving from v{kb.active_index_version}.
            </DialogDescription>
          </DialogHeader>

          <DialogBody className="space-y-4 px-5 py-4">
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

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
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
                  className="tabular-nums"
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
                  className="tabular-nums"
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

          <DialogFooter className="mx-0 mb-0 px-5 py-3.5">
            <Button
              type="button"
              variant="outline"
              onClick={() => onReindexOpenChange(false)}
              className="cursor-pointer"
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={reindexingBusy}
              onClick={() => void onConfirmReindex()}
              className="cursor-pointer"
            >
              {reindexingBusy && <Loader2 className="animate-spin" aria-hidden="true" />}
              Start Zero-Downtime Re-Index
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={isDeleteKbOpen} onOpenChange={onDeleteKbOpenChange}>
        <DialogContent className="flex flex-col gap-0 overflow-hidden p-0 sm:max-w-md">
          <DialogHeader className="border-b border-border px-5 py-4">
            <DialogTitle>Delete Knowledge Base</DialogTitle>
            <DialogDescription>
              This permanently removes <strong>{kb.name}</strong>, all {documentCount} private
              storage files, and all vector chunks. Type the KB name to confirm.
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="px-5 py-4">
            <div className="space-y-1.5">
              <Label htmlFor="delete-kb-confirm-name" className="text-xs font-medium">
                Knowledge base name
              </Label>
              <Input
                id="delete-kb-confirm-name"
                value={deleteKbConfirm}
                onChange={(e) => onDeleteKbConfirmChange(e.target.value)}
                placeholder={kb.name}
              />
            </div>
          </DialogBody>
          <DialogFooter className="mx-0 mb-0 px-5 py-3.5">
            <Button
              type="button"
              variant="outline"
              onClick={() => onDeleteKbOpenChange(false)}
              className="cursor-pointer"
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={deletingKb || deleteKbConfirm !== kb.name}
              onClick={() => void onConfirmDeleteKb()}
              className="cursor-pointer"
            >
              {deletingKb && <Loader2 className="animate-spin" aria-hidden="true" />}
              Delete Knowledge Base
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
