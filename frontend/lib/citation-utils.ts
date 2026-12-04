/**
 * Domain-agnostic citation and ingestion progress utilities for VectraForge.
 */

import type { CitationItem, KBDocumentStatus, RetrievedChunk } from "@/types/rag-contracts";

export interface CitationLocationInput {
  page_number?: number | null;
  section_heading?: string | null;
  metadata?: Record<string, unknown>;
}

/**
 * Formats a concise human-readable structural location (page, section, sheet, slide, or rows).
 */
export function formatCitationLocation(item?: CitationLocationInput | null): string {
  if (!item) return "";
  const meta = item.metadata ?? {};
  const parts: string[] = [];

  const pageNumber = item.page_number ?? meta.page_number;
  if (typeof pageNumber === "number" && Number.isFinite(pageNumber)) {
    parts.push(`Page ${pageNumber}`);
  } else if (typeof pageNumber === "string" && pageNumber.trim()) {
    parts.push(`Page ${pageNumber.trim()}`);
  }

  const section = item.section_heading ?? meta.section_heading;
  if (typeof section === "string" && section.trim()) {
    parts.push(`Section: ${section.trim()}`);
  }

  const sheet = meta.sheet_name;
  if (typeof sheet === "string" && sheet.trim() && sheet.trim() !== section) {
    parts.push(`Sheet: ${sheet.trim()}`);
  }

  const slide = meta.slide_number;
  if (typeof slide === "number" && Number.isFinite(slide)) {
    parts.push(`Slide ${slide}`);
  }

  const rowRange = meta.row_range;
  if (typeof rowRange === "string" && rowRange.trim()) {
    parts.push(`Rows ${rowRange.trim()}`);
  }

  return parts.join(" · ");
}

/**
 * Formats a display title for a citation combining filename and structural location.
 */
export function formatCitationTitle(
  item?: Pick<CitationItem, "filename" | "page_number" | "section_heading"> | null
): string {
  if (!item) return "Source Excerpt";
  const name = (item.filename || "Source Document").trim();
  const loc = formatCitationLocation(item);
  return loc ? `${name} (${loc})` : name;
}

/**
 * Formats a 0..1 similarity/rerank score (or 0..100 percentage) cleanly as "84.2%".
 */
export function formatSimilarityPercent(score?: number | null): string {
  if (score === null || score === undefined || !Number.isFinite(Number(score))) {
    return "0.0%";
  }
  const num = Number(score);
  const pct = num <= 1 && num >= 0 ? num * 100 : num;
  const clamped = Math.max(0, Math.min(100, pct));
  return `${clamped.toFixed(1)}%`;
}

/**
 * Removes duplicate citations by chunk_id while preserving ranking order.
 */
export function dedupeCitations(citations?: CitationItem[] | null): CitationItem[] {
  if (!Array.isArray(citations) || citations.length === 0) return [];
  const seen = new Set<string>();
  const unique: CitationItem[] = [];
  for (const item of citations) {
    const key = String(item?.chunk_id || "").trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }
  return unique;
}

export interface GroupedCitationDocument {
  document_id: string;
  filename: string;
  topSimilarity: number;
  items: CitationItem[];
}

/**
 * Groups citations by source document while keeping highest-ranked documents first.
 */
export function groupCitationsByDocument(
  citations?: CitationItem[] | null
): GroupedCitationDocument[] {
  const unique = dedupeCitations(citations);
  const byDoc = new Map<string, GroupedCitationDocument>();

  for (const item of unique) {
    const docId = item.document_id || item.filename;
    const existing = byDoc.get(docId);
    if (!existing) {
      byDoc.set(docId, {
        document_id: item.document_id,
        filename: item.filename || "Untitled Document",
        topSimilarity: Number(item.similarity || 0),
        items: [item],
      });
    } else {
      existing.items.push(item);
      existing.topSimilarity = Math.max(existing.topSimilarity, Number(item.similarity || 0));
    }
  }

  return Array.from(byDoc.values()).sort((a, b) => b.topSimilarity - a.topSimilarity);
}

/**
 * Converts a RetrievedChunk into a CitationItem for unified preview and display.
 */
export function retrievedChunkToCitation(chunk: RetrievedChunk): CitationItem {
  const meta = chunk.metadata ?? {};
  const rawPage = meta.page_number;
  const pageNumber =
    typeof rawPage === "number"
      ? rawPage
      : typeof rawPage === "string" && /^\d+$/.test(rawPage)
        ? Number(rawPage)
        : null;
  const heading = meta.section_heading ?? meta.sheet_name ?? null;
  const similarity =
    chunk.rerank_score !== null &&
    chunk.rerank_score !== undefined &&
    chunk.rerank_score >= 0 &&
    chunk.rerank_score <= 1
      ? chunk.rerank_score
      : chunk.vector_similarity;

  return {
    chunk_id: chunk.chunk_id,
    document_id: chunk.document_id,
    filename: chunk.filename,
    page_number: pageNumber,
    section_heading: typeof heading === "string" && heading.trim() ? heading.trim() : null,
    similarity,
    excerpt: chunk.content.slice(0, 360),
  };
}

export interface DocumentProgressInput {
  status?: KBDocumentStatus | string | null;
  progress?: number | null;
  filename?: string | null;
}

/**
 * Resolves monotonic ingestion progress percentage and human-readable status text.
 */
export function resolveDocumentIngestionProgress(
  docData: DocumentProgressInput | null | undefined,
  prevProgress: number,
  fallbackFilename = "document"
): { progress: number; statusText: string } {
  const name = (docData?.filename || fallbackFilename || "document").trim();
  const status = String(docData?.status || "queued").toLowerCase();
  const raw = Number(docData?.progress);
  const safePrev = Number.isFinite(prevProgress)
    ? Math.max(0, Math.min(100, Math.round(prevProgress)))
    : 0;

  if (status === "ready") {
    return { progress: 100, statusText: `Indexed ${name} (100%)` };
  }
  if (status === "error") {
    return { progress: safePrev, statusText: `Failed to index ${name}` };
  }

  let progress = Number.isFinite(raw) && raw > 0 ? Math.round(raw) : safePrev;
  progress = Math.max(safePrev, Math.min(99, progress));

  switch (status) {
    case "queued":
      return { progress, statusText: `Queued ${name} for ingestion (${progress}%)` };
    case "extracting":
      return { progress, statusText: `Extracting structured text from ${name} (${progress}%)` };
    case "chunking":
      return { progress, statusText: `Splitting ${name} into token chunks (${progress}%)` };
    case "embedding":
      return { progress, statusText: `Generating vector embeddings for ${name} (${progress}%)` };
    default:
      return { progress, statusText: `Processing ${name} (${progress}%)` };
  }
}
