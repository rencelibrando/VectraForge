"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertCircle, Download, FileText, Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { apiFetch, apiFetchRaw } from "@/lib/api-client";
import { sanitizePreviewHtml } from "@/lib/sanitize-html";
import { apiUrl } from "@/lib/config";
import type { KBDocument, KBDocumentStatus } from "@/types/rag-contracts";

export type DocumentStatus =
  | KBDocumentStatus
  | "uploading"
  | "completed"
  | "rejected_unrelated";

export interface UserDocument {
  id: string;
  user_id?: string;
  kb_id?: string;
  workspace_id?: string;
  filename: string;
  file_url?: string;
  status: DocumentStatus;
  progress?: number;
  created_at?: string;
  error_message?: string | null;
  extracted_text?: string;
  canvas_content?: string;
  canvas_updated_at?: string;
  canvas_html?: string;
}

export type PreviewableDocument = Pick<
  KBDocument,
  "id" | "kb_id" | "workspace_id" | "filename" | "mime_type" | "file_url"
> & { extracted_text?: string };

export function formatDocDisplayName(text?: string): string {
  if (!text) return "Untitled Document";
  return text.replace(/\.txt$/i, "");
}

export function getFilePreviewUrl(
  doc: Pick<UserDocument, "id" | "kb_id" | "file_url"> | null | undefined
): string {
  if (!doc) return "";
  if (doc.kb_id && doc.id) {
    return `/api/kbs/${encodeURIComponent(doc.kb_id)}/documents/${encodeURIComponent(doc.id)}/file`;
  }
  if (doc.id) {
    return `/api/documents/${encodeURIComponent(doc.id)}/file`;
  }
  return doc.file_url || "";
}

function getPreviewTokenEndpoint(
  doc: Pick<UserDocument, "id" | "kb_id">
): string {
  if (doc.kb_id) {
    return `/api/kbs/${encodeURIComponent(doc.kb_id)}/documents/${encodeURIComponent(doc.id)}/preview-token`;
  }
  return `/api/documents/${encodeURIComponent(doc.id)}/preview-token`;
}

async function downloadAuthenticatedFile(
  fileEndpoint: string,
  filename: string,
  workspaceId?: string
): Promise<void> {
  const separator = fileEndpoint.includes("?") ? "&" : "?";
  const resp = await apiFetchRaw(`${fileEndpoint}${separator}download=1`, {
    workspaceId: workspaceId || undefined,
  });
  const blob = await resp.blob();
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = blobUrl;
  a.download = filename || "document";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
}

export function DocxViewer({
  fileUrl,
  fileName,
  workspaceId,
}: {
  fileUrl: string;
  fileName: string;
  workspaceId?: string;
}) {
  const [html, setHtml] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let isMounted = true;
    const fetchAndRender = async () => {
      try {
        setLoading(true);
        setRenderError(null);
        // Always authenticate with Bearer JWT + x-workspace-id against private storage gateway
        const response = await apiFetchRaw(fileUrl, {
          workspaceId: workspaceId || undefined,
        });
        const arrayBuffer = await response.arrayBuffer();
        const { default: mammothLib } = await import("mammoth");
        const result = await mammothLib.convertToHtml({ arrayBuffer });
        if (isMounted) setHtml(sanitizePreviewHtml(result.value || ""));
      } catch (err) {
        if (isMounted) {
          setHtml("");
          setRenderError(
            err instanceof Error ? err.message : "Error rendering Word document preview."
          );
        }
      } finally {
        if (isMounted) setLoading(false);
      }
    };
    if (fileUrl) void fetchAndRender();
    return () => {
      isMounted = false;
    };
  }, [fileUrl, workspaceId, attempt]);

  const handleDownload = async () => {
    setDownloading(true);
    try {
      await downloadAuthenticatedFile(fileUrl, fileName, workspaceId);
    } catch (err) {
      setRenderError(err instanceof Error ? err.message : "Download failed.");
    } finally {
      setDownloading(false);
    }
  };

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center h-full w-full min-w-0 bg-card rounded-xl shadow-sm border border-border">
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
        <p className="mt-4 text-sm text-muted-foreground">Rendering Word document preview...</p>
      </div>
    );
  }

  if (renderError) {
    return (
      <div className="flex flex-col items-center justify-center h-full w-full min-w-0 bg-card rounded-xl shadow-sm border border-border p-6 text-center">
        <FileText className="w-10 h-10 mb-3 opacity-25" />
        <p className="text-sm font-semibold text-foreground">
          Preview unavailable for this Word document
        </p>
        <p className="mt-1 text-xs text-muted-foreground max-w-md break-words">
          {renderError}
        </p>
        <div className="mt-4 flex items-center gap-2 flex-wrap justify-center">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setAttempt((a) => a + 1)}
            className="h-8 text-xs gap-1.5 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Retry preview</span>
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={downloading}
            onClick={handleDownload}
            className="h-8 text-xs gap-1.5 cursor-pointer"
          >
            {downloading ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Download className="w-3.5 h-3.5" />
            )}
            <span>Download original</span>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="w-full h-full min-w-0 overflow-auto bg-white rounded-xl shadow-sm border border-border">
      <div
        className="p-4 sm:p-8 text-black prose prose-sm max-w-none break-words
          [&_table]:max-w-full [&_table]:w-full [&_table]:table-auto [&_table]:break-words
          [&_th]:break-words [&_td]:break-words [&_p]:break-words [&_li]:break-words
          [&_img]:max-w-full [&_img]:h-auto
          [&_pre]:max-w-full [&_pre]:overflow-x-auto [&_pre]:whitespace-pre-wrap"
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </div>
  );
}

function TextFileViewer({
  fileUrl,
  fileName,
  workspaceId,
  initialText,
}: {
  fileUrl: string;
  fileName: string;
  workspaceId?: string;
  initialText?: string;
}) {
  const [fetchedContent, setFetchedContent] = useState<string>("");
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const fetchKey = `${fileUrl}:${workspaceId || ""}:${attempt}`;
  const loading = !initialText && loadedKey !== fetchKey;
  const content = initialText || fetchedContent;

  useEffect(() => {
    if (initialText) return;
    let mounted = true;
    const loadText = async () => {
      try {
        const resp = await apiFetchRaw(fileUrl, {
          workspaceId: workspaceId || undefined,
        });
        const text = await resp.text();
        if (mounted) {
          if (fileName.match(/\.json$/i)) {
            try {
              setFetchedContent(JSON.stringify(JSON.parse(text), null, 2));
            } catch {
              setFetchedContent(text);
            }
          } else {
            setFetchedContent(text);
          }
          setError(null);
          setLoadedKey(fetchKey);
        }
      } catch (err) {
        if (mounted) {
          setError(err instanceof Error ? err.message : "Failed to load text preview.");
          setLoadedKey(fetchKey);
        }
      }
    };
    void loadText();
    return () => {
      mounted = false;
    };
  }, [fileUrl, fileName, workspaceId, initialText, fetchKey]);

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center h-full bg-card rounded-xl border border-border">
        <Loader2 className="w-6 h-6 animate-spin text-primary mb-2" />
        <p className="text-xs text-muted-foreground">Loading document content...</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-col items-center justify-center h-full bg-card rounded-xl border border-border p-6 text-center">
        <AlertCircle className="w-8 h-8 text-destructive/70 mb-2" />
        <p className="text-sm font-medium text-foreground">Unable to preview file</p>
        <p className="text-xs text-muted-foreground mt-1 max-w-md">{error}</p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setAttempt((a) => a + 1)}
          className="mt-3 h-8 text-xs gap-1.5 cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Retry
        </Button>
      </div>
    );
  }

  return (
    <div className="w-full h-full min-w-0 overflow-auto bg-card rounded-xl shadow-sm border border-border p-4 sm:p-6">
      <pre className="whitespace-pre-wrap break-words font-mono text-xs sm:text-[13px] leading-relaxed text-foreground">
        {content}
      </pre>
    </div>
  );
}

export function DocumentPreview({
  document: doc,
  kbId,
  workspaceId,
  className = "",
}: {
  document: UserDocument | PreviewableDocument;
  kbId?: string;
  workspaceId?: string;
  className?: string;
}) {
  const effectiveKbId = kbId || doc.kb_id;
  const effectiveWorkspaceId = workspaceId || doc.workspace_id;
  const filename = doc.filename || "";
  const fileEndpoint = getFilePreviewUrl({
    id: doc.id,
    kb_id: effectiveKbId,
    file_url: doc.file_url,
  });

  const isImage = Boolean(filename.match(/\.(jpeg|jpg|png|webp)$/i));
  const isDocx = Boolean(filename.match(/\.docx$/i));
  const isTextLike = Boolean(filename.match(/\.(txt|md|csv|json|html)$/i));
  const isPdf = Boolean(filename.match(/\.pdf$/i));
  const needsSignedUrl = isImage || isPdf;

  const [signedUrl, setSignedUrl] = useState<string | null>(null);
  const [tokenLoadedKey, setTokenLoadedKey] = useState<string | null>(null);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [tokenRetry, setTokenRetry] = useState(0);
  const [frameLoadedKey, setFrameLoadedKey] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);

  const tokenReqKey = needsSignedUrl
    ? `${doc.id}:${effectiveKbId || ""}:${effectiveWorkspaceId || ""}:${tokenRetry}`
    : null;
  const tokenLoading = Boolean(tokenReqKey && tokenLoadedKey !== tokenReqKey);

  useEffect(() => {
    if (!doc.id || !needsSignedUrl || !tokenReqKey) return;
    let cancelled = false;
    const run = async () => {
      try {
        const tokenPath = getPreviewTokenEndpoint({ id: doc.id, kb_id: effectiveKbId });
        const res = await apiFetch<{ preview_token: string; url: string }>(tokenPath, {
          method: "POST",
          workspaceId: effectiveWorkspaceId || undefined,
        });
        if (!cancelled) {
          const resolved = res.url.startsWith("http") ? res.url : apiUrl(res.url);
          setSignedUrl(resolved);
          setTokenError(null);
          setTokenLoadedKey(tokenReqKey);
        }
      } catch (err) {
        if (!cancelled) {
          setSignedUrl(null);
          setTokenError(
            err instanceof Error ? err.message : "Failed to authorize document preview."
          );
          setTokenLoadedKey(tokenReqKey);
        }
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [doc.id, effectiveKbId, effectiveWorkspaceId, needsSignedUrl, tokenReqKey]);

  const fetchSignedPreviewUrl = useCallback(() => {
    setTokenRetry((n) => n + 1);
  }, []);

  const handleDownload = async () => {
    if (!fileEndpoint) return;
    setDownloading(true);
    try {
      await downloadAuthenticatedFile(fileEndpoint, filename, effectiveWorkspaceId);
    } finally {
      setDownloading(false);
    }
  };

  if (!fileEndpoint) {
    return (
      <div className="flex flex-col items-center justify-center h-full text-muted-foreground p-4 text-center">
        <FileText className="w-10 h-10 mb-3 opacity-20" />
        <p className="text-xs sm:text-sm">Preview not available</p>
      </div>
    );
  }

  if (isDocx) {
    return (
      <div className={`w-full h-full min-w-0 ${className}`}>
        <DocxViewer
          fileUrl={fileEndpoint}
          fileName={filename}
          workspaceId={effectiveWorkspaceId}
        />
      </div>
    );
  }

  if (isTextLike) {
    return (
      <div className={`w-full h-full min-w-0 ${className}`}>
        <TextFileViewer
          fileUrl={fileEndpoint}
          fileName={filename}
          workspaceId={effectiveWorkspaceId}
          initialText={"extracted_text" in doc ? doc.extracted_text : undefined}
        />
      </div>
    );
  }

  // Spreadsheet / Presentation binary files: offer authenticated download + extracted text note
  if (!isPdf && !isImage) {
    return (
      <div
        className={`w-full h-full min-w-0 flex flex-col items-center justify-center bg-card rounded-xl border border-border p-6 text-center ${className}`}
      >
        <FileText className="w-10 h-10 mb-3 text-primary/60" />
        <p className="text-sm font-semibold text-foreground">{filename}</p>
        <p className="text-xs text-muted-foreground mt-1 max-w-md">
          Inline browser preview is not supported for this office binary format. Use the Chunk Inspector tab to browse extracted sheets or slides, or download the original file securely.
        </p>
        <Button
          type="button"
          size="sm"
          disabled={downloading}
          onClick={handleDownload}
          className="mt-4 h-8 text-xs gap-1.5 cursor-pointer"
        >
          {downloading ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Download className="w-3.5 h-3.5" />
          )}
          Download original
        </Button>
      </div>
    );
  }

  if (tokenLoading) {
    return (
      <div
        className={`w-full h-full min-w-0 flex flex-col items-center justify-center bg-card rounded-xl border border-border ${className}`}
      >
        <Loader2 className="w-6 h-6 animate-spin text-primary mb-2" />
        <p className="text-xs text-muted-foreground">Authorizing private document preview...</p>
      </div>
    );
  }

  if (tokenError || !signedUrl) {
    return (
      <div
        className={`w-full h-full min-w-0 flex flex-col items-center justify-center bg-card rounded-xl border border-border p-6 text-center ${className}`}
      >
        <AlertCircle className="w-8 h-8 text-destructive/70 mb-2" />
        <p className="text-sm font-semibold text-foreground">Preview authorization failed</p>
        <p className="text-xs text-muted-foreground mt-1 max-w-md">
          {tokenError || "Could not obtain a signed preview token."}
        </p>
        <div className="mt-4 flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void fetchSignedPreviewUrl()}
            className="h-8 text-xs gap-1.5 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Retry
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={downloading}
            onClick={handleDownload}
            className="h-8 text-xs gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Download
          </Button>
        </div>
      </div>
    );
  }

  const isFrameLoading = frameLoadedKey !== signedUrl;

  if (isImage) {
    return (
      <div
        className={`w-full h-full min-w-0 flex items-center justify-center bg-card shadow-sm border border-border rounded-xl overflow-hidden p-2 sm:p-4 relative ${className}`}
      >
        {isFrameLoading && (
          <div className="absolute inset-0 flex items-center justify-center bg-background/60">
            <Loader2 className="w-6 h-6 animate-spin text-primary" />
          </div>
        )}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={signedUrl}
          alt={formatDocDisplayName(filename)}
          onLoad={() => setFrameLoadedKey(signedUrl)}
          onError={() => setFrameLoadedKey(signedUrl)}
          className="max-w-full max-h-full object-contain"
        />
      </div>
    );
  }

  return (
    <div className={`w-full h-full min-w-0 relative ${className}`}>
      {isFrameLoading && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-card/80 rounded-xl border border-border z-10">
          <Loader2 className="w-6 h-6 animate-spin text-primary mb-2" />
          <p className="text-xs text-muted-foreground">Loading private PDF preview...</p>
        </div>
      )}
      <iframe
        key={signedUrl}
        src={`${signedUrl}#toolbar=0&navpanes=0`}
        onLoad={() => setFrameLoadedKey(signedUrl)}
        className="w-full h-full rounded-xl bg-card shadow-sm border border-border"
        title={formatDocDisplayName(filename)}
      />
    </div>
  );
}
