"use client";

import { useMemo, useState } from "react";
import { Check, ChevronDown, ChevronUp, Copy, Loader2, Play } from "lucide-react";
import { DataTableShell } from "@/components/layout/page-shell";
import {
  buildDocEndpointSnippet,
  resolveDocPath,
  type ApiEndpointDoc,
  type DocHttpMethod,
  type DocSnippetLanguage,
} from "@/lib/developer-api-docs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

const METHOD_BADGE_VARIANT: Record<
  DocHttpMethod,
  "info" | "success" | "warning" | "destructive"
> = {
  GET: "info",
  POST: "success",
  PATCH: "warning",
  DELETE: "destructive",
};

interface TryResult {
  status: number;
  latencyMs: number;
  rateLimit: string | null;
  bodyText: string;
}

interface EndpointReferenceCardProps {
  doc: ApiEndpointDoc;
  baseUrl: string;
  kbId: string;
  apiKeyPlaceholder: string;
  testApiKey: string;
  language: DocSnippetLanguage;
}

export function EndpointReferenceCard({
  doc,
  baseUrl,
  kbId,
  apiKeyPlaceholder,
  testApiKey,
  language,
}: EndpointReferenceCardProps) {
  const [copiedReq, setCopiedReq] = useState(false);
  const [tryOpen, setTryOpen] = useState(false);

  const defaultUrl = `${baseUrl.replace(/\/+$/, "")}${resolveDocPath(doc.path, kbId)}`;
  const [customUrl, setCustomUrl] = useState<string | null>(null);
  const [customBody, setCustomBody] = useState<string | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [sending, setSending] = useState(false);
  const [tryError, setTryError] = useState<string | null>(null);
  const [tryResult, setTryResult] = useState<TryResult | null>(null);

  const isMultipart = doc.params.some((p) => p.location === "multipart");
  const effectiveUrl = customUrl ?? defaultUrl;
  const effectiveBody = customBody ?? doc.requestExample ?? "";

  const snippet = useMemo(
    () =>
      buildDocEndpointSnippet(doc, language, {
        baseUrl,
        kbId,
        apiKey: apiKeyPlaceholder,
      }),
    [doc, language, baseUrl, kbId, apiKeyPlaceholder]
  );

  const handleCopySnippet = async () => {
    try {
      await navigator.clipboard.writeText(snippet);
      setCopiedReq(true);
      setTimeout(() => setCopiedReq(false), 2000);
    } catch {
      // Ignore clipboard write errors
    }
  };

  const handleSendTest = async () => {
    setTryError(null);
    const trimmedKey = testApiKey.trim();
    if (!trimmedKey) {
      setTryError("Paste an active rag_sk_live_ API key in the Live Tester bar above first.");
      return;
    }

    const headers: Record<string, string> = {
      Authorization: `Bearer ${trimmedKey}`,
    };
    let bodyPayload: BodyInit | undefined;

    if (isMultipart) {
      if (!selectedFile) {
        setTryError("Select a document file to upload.");
        return;
      }
      const form = new FormData();
      form.append("file", selectedFile, selectedFile.name);
      bodyPayload = form;
    } else if (doc.method !== "GET" && doc.method !== "DELETE" && effectiveBody.trim()) {
      headers["Content-Type"] = "application/json";
      bodyPayload = effectiveBody;
    }

    setSending(true);
    const started = performance.now();
    try {
      const response = await fetch(effectiveUrl, {
        method: doc.method,
        headers,
        body: bodyPayload,
      });
      const rawText = await response.text();
      const elapsed = Math.round(performance.now() - started);

      let formattedText = rawText;
      const contentType = response.headers.get("content-type") || "";
      if (contentType.includes("application/json")) {
        try {
          formattedText = JSON.stringify(JSON.parse(rawText), null, 2);
        } catch {
          formattedText = rawText;
        }
      }

      const limit = response.headers.get("x-ratelimit-limit");
      const remaining = response.headers.get("x-ratelimit-remaining");
      const retryAfter = response.headers.get("retry-after");
      const rateLimitParts = [];
      if (limit && remaining) rateLimitParts.push(`${remaining}/${limit} remaining`);
      if (retryAfter) rateLimitParts.push(`Retry-After: ${retryAfter}s`);

      setTryResult({
        status: response.status,
        latencyMs: elapsed,
        rateLimit: rateLimitParts.length > 0 ? rateLimitParts.join(" · ") : null,
        bodyText: formattedText.slice(0, 12000),
      });
    } catch (err) {
      setTryError(err instanceof Error ? err.message : "Network request failed.");
    } finally {
      setSending(false);
    }
  };

  return (
    <DataTableShell
      id={doc.id}
      header={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Badge variant={METHOD_BADGE_VARIANT[doc.method]} className="font-mono text-[10px]">
              {doc.method}
            </Badge>
            <code className="truncate font-mono text-xs font-semibold text-foreground">
              {doc.path}
            </code>
          </div>
          <div className="flex items-center gap-2">
            <Badge variant="outline" className="font-mono text-[10px]">
              scope: {doc.scope}
            </Badge>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => setTryOpen((prev) => !prev)}
            >
              <Play aria-hidden="true" />
              Try It
              {tryOpen ? (
                <ChevronUp className="size-3" aria-hidden="true" />
              ) : (
                <ChevronDown className="size-3" aria-hidden="true" />
              )}
            </Button>
          </div>
        </div>
      }
    >
      <div className="divide-y divide-border">
        <div className="space-y-2 px-4 py-3">
          <h3 className="text-sm font-semibold text-foreground">{doc.title}</h3>
          <p className="text-xs leading-relaxed text-muted-foreground">{doc.description}</p>
          {doc.kbRestrictedNote && (
            <p className="text-[11px] text-muted-foreground">
              <strong className="text-foreground">KB Allowlist:</strong> {doc.kbRestrictedNote}
            </p>
          )}
        </div>

        {tryOpen && (
          <div className="space-y-3 bg-muted/20 px-4 py-3">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
              <div className="min-w-0 flex-1 space-y-1">
                <Label htmlFor={`try-url-${doc.id}`} className="text-[11px] font-medium">
                  Request URL
                </Label>
                <Input
                  id={`try-url-${doc.id}`}
                  value={effectiveUrl}
                  onChange={(e) => setCustomUrl(e.target.value)}
                  className="bg-card font-mono text-xs"
                />
              </div>
              <Button
                type="button"
                size="sm"
                disabled={sending}
                onClick={() => void handleSendTest()}
              >
                {sending ? (
                  <Loader2 className="animate-spin" aria-hidden="true" />
                ) : (
                  <Play aria-hidden="true" />
                )}
                Send {doc.method}
              </Button>
            </div>

            {isMultipart ? (
              <div className="space-y-1">
                <Label htmlFor={`try-file-${doc.id}`} className="text-[11px] font-medium">
                  Document File (multipart field: file)
                </Label>
                <Input
                  id={`try-file-${doc.id}`}
                  type="file"
                  onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
                  className="bg-card text-xs"
                />
              </div>
            ) : doc.method !== "GET" && doc.method !== "DELETE" ? (
              <div className="space-y-1">
                <Label htmlFor={`try-body-${doc.id}`} className="text-[11px] font-medium">
                  JSON Request Body
                </Label>
                <Textarea
                  id={`try-body-${doc.id}`}
                  rows={5}
                  value={effectiveBody}
                  onChange={(e) => setCustomBody(e.target.value)}
                  className="bg-card font-mono text-xs"
                />
              </div>
            ) : null}

            {tryError && (
              <p
                role="alert"
                className="rounded-md border border-destructive/30 bg-destructive-soft px-3 py-2 text-xs text-destructive"
              >
                {tryError}
              </p>
            )}

            {tryResult && (
              <div className="space-y-1.5 rounded-lg border border-border bg-card">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-1.5 text-[11px]">
                  <div className="flex items-center gap-2">
                    <Badge
                      variant={
                        tryResult.status >= 200 && tryResult.status < 300
                          ? "success"
                          : "destructive"
                      }
                      className="font-mono text-[10px]"
                    >
                      HTTP {tryResult.status}
                    </Badge>
                    <span className="text-muted-foreground tabular-nums">
                      {tryResult.latencyMs} ms
                    </span>
                  </div>
                  {tryResult.rateLimit && (
                    <span className="font-mono text-[10px] text-muted-foreground">
                      Rate Limit: {tryResult.rateLimit}
                    </span>
                  )}
                </div>
                <pre className="max-h-72 overflow-auto p-3 font-mono text-[11px] leading-relaxed text-foreground">
                  <code>{tryResult.bodyText || "(empty response body)"}</code>
                </pre>
              </div>
            )}
          </div>
        )}

        {doc.params.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[540px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-border bg-muted/25 text-[11px] text-muted-foreground">
                  <th className="px-4 py-2 font-medium">Parameter</th>
                  <th className="px-4 py-2 font-medium">In</th>
                  <th className="px-4 py-2 font-medium">Type</th>
                  <th className="px-4 py-2 font-medium">Description</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {doc.params.map((param) => (
                  <tr key={param.name}>
                    <td className="px-4 py-2 align-top whitespace-nowrap">
                      <code className="font-mono text-[11px] font-medium text-foreground">
                        {param.name}
                      </code>
                      {param.required && (
                        <span className="ml-1.5 text-[10px] font-medium text-destructive">
                          required
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2 align-top text-muted-foreground">{param.location}</td>
                    <td className="px-4 py-2 align-top font-mono text-[11px] text-muted-foreground">
                      {param.type}
                    </td>
                    <td className="px-4 py-2 align-top text-muted-foreground">
                      {param.description}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="grid grid-cols-1 divide-y divide-border lg:grid-cols-2 lg:divide-x lg:divide-y-0">
          <div className="min-w-0">
            <div className="flex items-center justify-between border-b border-border bg-muted/20 px-4 py-1.5">
              <span className="text-[11px] font-medium text-muted-foreground">
                Request Example ({language})
              </span>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => void handleCopySnippet()}
              >
                {copiedReq ? (
                  <>
                    <Check className="text-green" aria-hidden="true" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy aria-hidden="true" />
                    Copy
                  </>
                )}
              </Button>
            </div>
            <pre className="overflow-x-auto bg-muted/35 p-4 font-mono text-[11px] leading-relaxed text-foreground">
              <code>{snippet}</code>
            </pre>
          </div>

          <div className="min-w-0">
            <div className="flex items-center justify-between border-b border-border bg-muted/20 px-4 py-2">
              <span className="text-[11px] font-medium text-muted-foreground">
                Response ({doc.responseStatus})
              </span>
              <Badge variant="outline" className="font-mono text-[10px]">
                application/json
              </Badge>
            </div>
            <pre className="overflow-x-auto bg-muted/20 p-4 font-mono text-[11px] leading-relaxed text-foreground">
              <code>{doc.responseExample}</code>
            </pre>
          </div>
        </div>
      </div>
    </DataTableShell>
  );
}
