/**
 * Pure document preview classification and URL resolution helpers.
 */

export type PreviewKind = "image" | "docx" | "text" | "pdf" | "unsupported";

export interface PreviewUrlTarget {
  id?: string | null;
  kb_id?: string | null;
  file_url?: string | null;
}

export interface PreviewTokenTarget {
  id: string;
  kb_id?: string | null;
}

export interface PreviewClassificationInput {
  filename?: string | null;
  mime_type?: string | null;
}

const IMAGE_MIME_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
]);

const TEXT_MIME_TYPES = new Set([
  "text/plain",
  "text/markdown",
  "text/csv",
  "application/csv",
  "application/json",
  "text/html",
]);

const DOCX_MIME_TYPE =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/**
 * Resolves the authenticated API endpoint used for XHR/download access.
 */
export function getFilePreviewUrl(doc: PreviewUrlTarget | null | undefined): string {
  if (!doc) return "";
  if (doc.kb_id && doc.id) {
    return `/api/kbs/${encodeURIComponent(doc.kb_id)}/documents/${encodeURIComponent(doc.id)}/file`;
  }
  if (doc.id) {
    return `/api/documents/${encodeURIComponent(doc.id)}/file`;
  }
  return doc.file_url || "";
}

/**
 * Resolves the preview-token endpoint used to authorize PDF and image embeds.
 */
export function getPreviewTokenEndpoint(doc: PreviewTokenTarget): string {
  if (doc.kb_id) {
    return `/api/kbs/${encodeURIComponent(doc.kb_id)}/documents/${encodeURIComponent(doc.id)}/preview-token`;
  }
  return `/api/documents/${encodeURIComponent(doc.id)}/preview-token`;
}

/**
 * Preserves relative `/api/...` paths as same-origin URLs so iframe PDF previews
 * route through the active frontend origin rather than hitting cross-origin
 * X-Frame-Options restrictions.
 */
export function resolveSignedPreviewUrl(rawUrl: string): string {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return "";
  if (
    trimmed.startsWith("/") ||
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("blob:")
  ) {
    return trimmed;
  }
  return `/${trimmed}`;
}

/**
 * Classifies how a stored document should be rendered using extension and MIME fallback.
 */
export function classifyPreviewKind({
  filename,
  mime_type: mimeType,
}: PreviewClassificationInput): PreviewKind {
  const name = String(filename || "").trim();
  const normalizedMime = String(mimeType || "")
    .split(";")[0]
    .trim()
    .toLowerCase();

  if (/\.(jpeg|jpg|png|webp)$/i.test(name) || IMAGE_MIME_TYPES.has(normalizedMime)) {
    return "image";
  }
  if (/\.docx$/i.test(name) || normalizedMime === DOCX_MIME_TYPE) {
    return "docx";
  }
  if (/\.(txt|md|csv|json|html)$/i.test(name) || TEXT_MIME_TYPES.has(normalizedMime)) {
    return "text";
  }
  if (/\.pdf$/i.test(name) || normalizedMime === "application/pdf") {
    return "pdf";
  }
  return "unsupported";
}
