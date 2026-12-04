/**
 * Utilities for partitioning multi-file Knowledge Base uploads into
 * sequential HTTP batches so large selections never fail on per-request limits.
 */

export const DEFAULT_UPLOAD_BATCH_SIZE = 20;

export interface UploadProgressState {
  completedFiles: number;
  totalFiles: number;
  currentBatch: number;
  totalBatches: number;
}

export interface BatchUploadSummaryInput {
  queued: number;
  deduplicated: number;
  failedBatches: number;
  firstError: string | null;
}

export function partitionFilesIntoBatches<T>(
  files: readonly T[],
  batchSize: number = DEFAULT_UPLOAD_BATCH_SIZE
): T[][] {
  if (!Array.isArray(files) || files.length === 0) return [];
  const safeSize =
    Number.isInteger(batchSize) && batchSize > 0 ? batchSize : DEFAULT_UPLOAD_BATCH_SIZE;

  const batches: T[][] = [];
  for (let i = 0; i < files.length; i += safeSize) {
    batches.push(files.slice(i, i + safeSize));
  }
  return batches;
}

export function summarizeBatchResults(input: BatchUploadSummaryInput): {
  type: "success" | "info" | "error";
  message: string;
} {
  const { queued, deduplicated, failedBatches, firstError } = input;
  const parts: string[] = [];
  if (queued > 0) parts.push(`${queued} file(s) queued for ingestion`);
  if (deduplicated > 0) parts.push(`${deduplicated} duplicate(s) skipped`);

  if (failedBatches > 0) {
    const suffix = firstError ? ` (${firstError})` : "";
    if (parts.length > 0) {
      return {
        type: "error",
        message: `${parts.join(", ")}; ${failedBatches} batch(es) failed${suffix}`,
      };
    }
    return {
      type: "error",
      message: firstError || `Upload failed across ${failedBatches} batch(es).`,
    };
  }

  if (queued > 0) {
    return {
      type: "success",
      message: parts.join(" | "),
    };
  }

  if (deduplicated > 0) {
    return {
      type: "info",
      message: `${deduplicated} duplicate file(s) already indexed (enable Replace Duplicates to re-ingest).`,
    };
  }

  return {
    type: "info",
    message: "Upload complete.",
  };
}
