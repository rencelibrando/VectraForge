"use client";

import { useMemo, useState } from "react";
import {
  BookOpen,
  Check,
  Code2,
  FileCode2,
  KeyRound,
  Layers,
  Lock,
  Search,
  ShieldCheck,
} from "lucide-react";
import {
  DataTableShell,
  FilterToolbar,
  MetricStrip,
  MetricStripItem,
  StatusBanner,
} from "@/components/layout/page-shell";
import { EndpointReferenceCard } from "@/components/api-keys/endpoint-reference-card";
import {
  API_KEY_SCOPE_DEFINITIONS,
  formatApiKeySnippetPlaceholder,
} from "@/lib/api-key-scopes";
import {
  DOC_DOMAINS,
  HTTP_ERROR_CODES,
  METADATA_DSL_OPERATORS,
  PLATFORM_CAPABILITY_MATRIX,
  RATE_LIMIT_RETRY_EXAMPLES,
  SSE_EVENTS_SPEC,
  WEBHOOK_VERIFICATION_EXAMPLES,
  buildMarkdownApiReference,
  type DocDomainId,
  type DocHttpMethod,
  type DocSnippetLanguage,
} from "@/lib/developer-api-docs";
import { API_ENDPOINT_DOCS } from "@/lib/developer-api-docs-catalog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SegmentedControlField } from "@/components/ui/segmented-control";
import { SelectField } from "@/components/ui/select";
import type { KnowledgeBase } from "@/types/rag-contracts";

interface ApiDocsTabProps {
  externalApiBase: string;
  knowledgeBases: KnowledgeBase[];
  selectedKeyPrefix?: string | null;
}

const LANGUAGE_OPTIONS = [
  { value: "curl" as const, label: "cURL" },
  { value: "typescript" as const, label: "TypeScript" },
  { value: "python" as const, label: "Python" },
];

const METHOD_TEXT_TONE: Record<DocHttpMethod, string> = {
  GET: "text-blue-text",
  POST: "text-green",
  PATCH: "text-gold",
  DELETE: "text-destructive",
};

export function ApiDocsTab({
  externalApiBase,
  knowledgeBases,
  selectedKeyPrefix,
}: ApiDocsTabProps) {
  const [activeDomain, setActiveDomain] = useState<DocDomainId | "all">("all");
  const [search, setSearch] = useState("");
  const [language, setLanguage] = useState<DocSnippetLanguage>("curl");
  const [selectedKbId, setSelectedKbId] = useState("");
  const [testApiKey, setTestApiKey] = useState("");
  const [copiedMarkdown, setCopiedMarkdown] = useState(false);

  const effectiveKbId = useMemo(() => {
    if (selectedKbId && knowledgeBases.some((kb) => kb.id === selectedKbId)) {
      return selectedKbId;
    }
    return knowledgeBases[0]?.id || "<YOUR_KB_ID>";
  }, [selectedKbId, knowledgeBases]);

  const apiKeyPlaceholder = formatApiKeySnippetPlaceholder(selectedKeyPrefix);

  const filteredEndpoints = useMemo(() => {
    const q = search.trim().toLowerCase();
    return API_ENDPOINT_DOCS.filter((doc) => {
      if (activeDomain !== "all" && doc.domain !== activeDomain) return false;
      if (!q) return true;
      return (
        doc.title.toLowerCase().includes(q) ||
        doc.path.toLowerCase().includes(q) ||
        doc.scope.toLowerCase().includes(q) ||
        doc.description.toLowerCase().includes(q)
      );
    });
  }, [activeDomain, search]);

  const groupedEndpoints = useMemo(() => {
    return DOC_DOMAINS.filter((d) => d.id !== "overview")
      .map((domain) => ({
        domain,
        endpoints: filteredEndpoints.filter((doc) => doc.domain === domain.id),
      }))
      .filter((group) => group.endpoints.length > 0);
  }, [filteredEndpoints]);

  const hasSearch = Boolean(search.trim());
  const showOverview =
    activeDomain === "overview" || (activeDomain === "all" && !hasSearch);
  const showRagContractExtras =
    (activeDomain === "all" || activeDomain === "rag") && !hasSearch;
  const showWebhookVerificationGuide =
    (activeDomain === "all" || activeDomain === "webhooks") && !hasSearch;

  const handleCopyMarkdown = async () => {
    try {
      const md = buildMarkdownApiReference(
        externalApiBase,
        effectiveKbId,
        API_ENDPOINT_DOCS,
        API_KEY_SCOPE_DEFINITIONS
      );
      await navigator.clipboard.writeText(md);
      setCopiedMarkdown(true);
      setTimeout(() => setCopiedMarkdown(false), 2500);
    } catch {
      // Ignore clipboard write errors
    }
  };

  const jumpToId = (elementId: string) => {
    const target = document.getElementById(elementId);
    if (target) {
      target.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  };

  return (
    <div className="space-y-6">
      <MetricStrip columns={3}>
        <MetricStripItem
          label="Bearer Token Format"
          value="rag_sk_live_<64_hex>"
          valueClassName="text-sm font-mono"
          subtext="256-bit CSPRNG · SHA-256 hashed at rest"
          icon={<ShieldCheck className="size-3.5" aria-hidden="true" />}
        />
        <MetricStripItem
          label="REST Transport & Versioning"
          value={`${externalApiBase}/v1`}
          valueClassName="text-sm font-mono"
          subtext="Stateless Authorization: Bearer · JSON + SSE"
          icon={<Code2 className="size-3.5" aria-hidden="true" />}
        />
        <MetricStripItem
          label="Complete /v1 Surface"
          value={`${API_ENDPOINT_DOCS.length} Endpoints`}
          subtext="RAG, KBs, Docs, Chunks, Metrics, Ops & Webhooks"
          icon={
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => void handleCopyMarkdown()}
              className="h-6 px-1.5 text-[11px]"
            >
              {copiedMarkdown ? (
                <>
                  <Check className="text-green" aria-hidden="true" />
                  Copied MD
                </>
              ) : (
                <>
                  <FileCode2 aria-hidden="true" />
                  Copy Markdown
                </>
              )}
            </Button>
          }
        />
      </MetricStrip>

      <div className="flex flex-col gap-3 rounded-lg border border-border bg-card px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 space-y-0.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <KeyRound className="size-3.5 text-primary" aria-hidden="true" />
            <span>Interactive Live API Tester (Session-Only)</span>
          </div>
          <p className="text-[11px] text-muted-foreground">
            Optional: paste an active <code className="font-mono">rag_sk_live_</code> key in
            memory to enable the <strong>Try It</strong> button on every endpoint card. Never saved
            to disk or localStorage.
          </p>
        </div>
        <div className="flex w-full shrink-0 items-center gap-2 sm:w-80">
          <Input
            type="password"
            autoComplete="off"
            value={testApiKey}
            onChange={(e) => setTestApiKey(e.target.value)}
            aria-label="Session-only Bearer API key for live testing"
            placeholder="rag_sk_live_… (optional)"
            className="bg-background font-mono text-xs"
          />
          {testApiKey && (
            <Button type="button" variant="ghost" size="xs" onClick={() => setTestApiKey("")}>
              Clear
            </Button>
          )}
        </div>
      </div>

      <FilterToolbar>
        <div className="relative w-full max-w-sm flex-1">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search API documentation"
            placeholder="Search endpoints, paths, or scopes (e.g. metrics, reindex, traces)…"
            className="bg-card pl-8"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-2">
            <Label htmlFor="docs-kb-select" className="shrink-0 text-xs text-muted-foreground">
              Target KB
            </Label>
            <div className="w-48">
              <SelectField
                id="docs-kb-select"
                size="sm"
                value={effectiveKbId}
                onValueChange={setSelectedKbId}
                options={
                  knowledgeBases.length === 0
                    ? [{ value: "<YOUR_KB_ID>", label: "No KB created yet" }]
                    : knowledgeBases.map((kb) => ({
                        value: kb.id,
                        label: `${kb.name} (${kb.embedding_dim}d)`,
                      }))
                }
              />
            </div>
          </div>

          <SegmentedControlField
            ariaLabel="Documentation code snippet language"
            size="sm"
            value={language}
            onValueChange={setLanguage}
            options={LANGUAGE_OPTIONS}
          />
        </div>
      </FilterToolbar>

      <div className="flex flex-wrap gap-1.5 lg:hidden">
        <Button
          type="button"
          size="xs"
          variant={activeDomain === "all" ? "default" : "outline"}
          onClick={() => setActiveDomain("all")}
        >
          All Sections
        </Button>
        {DOC_DOMAINS.map((domain) => (
          <Button
            key={domain.id}
            type="button"
            size="xs"
            variant={activeDomain === domain.id ? "default" : "outline"}
            onClick={() => setActiveDomain(domain.id)}
          >
            {domain.title}
          </Button>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-start">
        <aside
          aria-label="API Documentation Navigation"
          className="hidden rounded-lg border border-border bg-card p-3 lg:sticky lg:top-4 lg:col-span-3 lg:block lg:max-h-[calc(100dvh-7rem)] lg:overflow-y-auto"
        >
          <div className="mb-2 flex items-center justify-between px-2">
            <span className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
              Reference Index
            </span>
            {activeDomain !== "all" && (
              <button
                type="button"
                onClick={() => setActiveDomain("all")}
                className="cursor-pointer text-[11px] font-medium text-primary hover:underline"
              >
                Show all
              </button>
            )}
          </div>

          <div className="space-y-3">
            <button
              type="button"
              onClick={() => {
                setActiveDomain("overview");
                jumpToId("docs-overview-section");
              }}
              className={`flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-left text-xs transition-colors ${
                activeDomain === "overview"
                  ? "bg-muted font-semibold text-foreground"
                  : "text-muted-foreground hover:bg-muted/50 hover:text-foreground"
              }`}
            >
              <span>Auth &amp; REST Conventions</span>
            </button>

            {DOC_DOMAINS.filter((d) => d.id !== "overview").map((domain) => {
              const domainDocs = API_ENDPOINT_DOCS.filter((e) => e.domain === domain.id);
              const isSelected = activeDomain === domain.id;
              return (
                <div key={domain.id} className="space-y-1">
                  <button
                    type="button"
                    onClick={() => {
                      setActiveDomain(domain.id);
                      jumpToId(`docs-domain-${domain.id}`);
                    }}
                    className={`flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-left text-xs transition-colors ${
                      isSelected
                        ? "bg-muted font-semibold text-foreground"
                        : "font-medium text-foreground/90 hover:bg-muted/50"
                    }`}
                  >
                    <span className="truncate">{domain.title}</span>
                    <span className="ml-1.5 text-[10px] text-muted-foreground tabular-nums">
                      {domainDocs.length}
                    </span>
                  </button>

                  <div className="space-y-0.5 pl-2">
                    {domainDocs.map((doc) => (
                      <button
                        key={doc.id}
                        type="button"
                        onClick={() => {
                          if (activeDomain !== "all" && activeDomain !== domain.id) {
                            setActiveDomain("all");
                          }
                          setTimeout(() => jumpToId(doc.id), 0);
                        }}
                        className="flex w-full cursor-pointer items-center gap-1.5 rounded px-1.5 py-1 text-left text-[11px] text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
                      >
                        <span
                          className={`w-10 shrink-0 font-mono text-[9px] font-semibold ${METHOD_TEXT_TONE[doc.method]}`}
                        >
                          {doc.method}
                        </span>
                        <span className="truncate">{doc.title}</span>
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </aside>

        <div className="min-w-0 space-y-6 lg:col-span-9">
          {showOverview && (
            <section id="docs-overview-section" className="space-y-5">
              <StatusBanner variant="info" title="REST Principles & API Key Design">
                Developer keys use the <code className="font-mono">rag_sk_live_</code> prefix
                followed by 64 lowercase hex characters (256 bits of CSPRNG entropy) and are
                transmitted statelessly via{" "}
                <code className="font-mono">Authorization: Bearer &lt;token&gt;</code> headers —
                never in URL query parameters. Every <code className="font-mono">/v1</code> response
                sets <code className="font-mono">Cache-Control: no-store</code> and sliding-window
                rate-limit headers (<code className="font-mono">X-RateLimit-Limit</code>,{" "}
                <code className="font-mono">X-RateLimit-Remaining</code>,{" "}
                <code className="font-mono">X-RateLimit-Reset</code>, and{" "}
                <code className="font-mono">Retry-After</code> on HTTP 429).
              </StatusBanner>

              <DataTableShell
                header={
                  <div className="flex items-center gap-2">
                    <Layers className="size-3.5 text-primary" aria-hidden="true" />
                    <span className="text-xs font-semibold text-foreground">
                      Platform Capabilities: Manageable via /v1 API vs. Console-Only
                    </span>
                  </div>
                }
              >
                <table className="w-full min-w-[720px] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-border bg-muted/30 text-[11px] text-muted-foreground">
                      <th className="px-4 py-2.5 font-medium">Platform Area</th>
                      <th className="px-4 py-2.5 font-medium">Available via /v1 Developer API</th>
                      <th className="px-4 py-2.5 font-medium">Required Scope</th>
                      <th className="px-4 py-2.5 font-medium">Console-Only (Admin/Owner JWT)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {PLATFORM_CAPABILITY_MATRIX.map((row) => (
                      <tr key={row.area}>
                        <td className="px-4 py-2.5 align-top font-medium text-foreground">
                          {row.area}
                        </td>
                        <td className="px-4 py-2.5 align-top text-muted-foreground">
                          {row.viaDeveloperApi}
                        </td>
                        <td className="px-4 py-2.5 align-top font-mono text-[11px] text-foreground">
                          {row.scopeRequired}
                        </td>
                        <td className="px-4 py-2.5 align-top text-muted-foreground">
                          {row.consoleOnly}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </DataTableShell>

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
                <DataTableShell
                  header={
                    <div className="flex items-center gap-2">
                      <Lock className="size-3.5 text-primary" aria-hidden="true" />
                      <span className="text-xs font-semibold text-foreground">
                        Permission Scopes ({API_KEY_SCOPE_DEFINITIONS.length})
                      </span>
                    </div>
                  }
                >
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-border bg-muted/30 text-[11px] text-muted-foreground">
                        <th className="px-4 py-2 font-medium">Scope</th>
                        <th className="px-4 py-2 font-medium">Permitted Operations</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {API_KEY_SCOPE_DEFINITIONS.map((item) => (
                        <tr key={item.id}>
                          <td className="px-4 py-2.5 align-top whitespace-nowrap">
                            <Badge variant="outline" className="font-mono text-[10px]">
                              {item.label}
                            </Badge>
                          </td>
                          <td className="px-4 py-2.5 align-top text-muted-foreground">
                            {item.description}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </DataTableShell>

                <DataTableShell
                  header={
                    <span className="text-xs font-semibold text-foreground">
                      HTTP Status &amp; Error Codes
                    </span>
                  }
                >
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-border bg-muted/30 text-[11px] text-muted-foreground">
                        <th className="px-4 py-2 font-medium">Status</th>
                        <th className="px-4 py-2 font-medium">Code</th>
                        <th className="px-4 py-2 font-medium">Meaning</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {HTTP_ERROR_CODES.map((errRow) => (
                        <tr key={errRow.status}>
                          <td className="px-4 py-2.5 align-top font-mono font-semibold text-foreground">
                            {errRow.status}
                          </td>
                          <td className="px-4 py-2.5 align-top font-mono text-[11px] text-foreground">
                            {errRow.code}
                          </td>
                          <td className="px-4 py-2.5 align-top text-muted-foreground">
                            {errRow.description}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </DataTableShell>
              </div>

              <DataTableShell
                header={
                  <span className="text-xs font-semibold text-foreground">
                    Rate-Limit Retry Helper (HTTP 429 Retry-After)
                  </span>
                }
              >
                <pre className="overflow-x-auto bg-muted/35 p-4 font-mono text-[11px] leading-relaxed text-foreground">
                  <code>
                    {language === "python"
                      ? RATE_LIMIT_RETRY_EXAMPLES.python
                      : RATE_LIMIT_RETRY_EXAMPLES.typescript}
                  </code>
                </pre>
              </DataTableShell>
            </section>
          )}

          {showRagContractExtras && (
            <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
              <DataTableShell
                header={
                  <span className="text-xs font-semibold text-foreground">
                    Resumable SSE Event Contract (/v1/kbs/:kbId/chat)
                  </span>
                }
              >
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-border bg-muted/30 text-[11px] text-muted-foreground">
                      <th className="px-4 py-2 font-medium">Event</th>
                      <th className="px-4 py-2 font-medium">Notes</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {SSE_EVENTS_SPEC.map((ev) => (
                      <tr key={ev.eventType}>
                        <td className="px-4 py-2.5 align-top whitespace-nowrap">
                          <Badge variant="outline" className="font-mono text-[10px]">
                            {ev.eventType}
                          </Badge>
                        </td>
                        <td className="px-4 py-2.5 align-top space-y-1">
                          <p className="text-muted-foreground">{ev.notes}</p>
                          <code className="block overflow-x-auto rounded bg-muted/40 px-2 py-1 font-mono text-[10px] text-foreground">
                            {ev.payload}
                          </code>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </DataTableShell>

              <DataTableShell
                header={
                  <span className="text-xs font-semibold text-foreground">
                    Metadata Filter DSL Operators
                  </span>
                }
              >
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-border bg-muted/30 text-[11px] text-muted-foreground">
                      <th className="px-4 py-2 font-medium">Operator</th>
                      <th className="px-4 py-2 font-medium">Example &amp; Behavior</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {METADATA_DSL_OPERATORS.map((op) => (
                      <tr key={op.operator}>
                        <td className="px-4 py-2.5 align-top font-mono text-[11px] font-semibold text-foreground whitespace-nowrap">
                          {op.operator}
                        </td>
                        <td className="px-4 py-2.5 align-top space-y-1">
                          <code className="block overflow-x-auto rounded bg-muted/40 px-2 py-1 font-mono text-[10px] text-foreground">
                            {op.example}
                          </code>
                          <p className="text-muted-foreground">{op.behavior}</p>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </DataTableShell>
            </div>
          )}

          {showWebhookVerificationGuide && (
            <DataTableShell
              header={
                <span className="text-xs font-semibold text-foreground">
                  Webhook Signature Verification (X-VectraForge-Signature + X-VectraForge-Timestamp)
                </span>
              }
            >
              <div className="divide-y divide-border">
                <p className="px-4 py-2.5 text-xs text-muted-foreground">
                  Every outbound webhook delivery signs{" "}
                  <code className="font-mono text-foreground">
                    {"${X-VectraForge-Timestamp}.${rawBody}"}
                  </code>{" "}
                  with HMAC-SHA256 using your <code className="font-mono">whsec_</code> secret and
                  sends the hex digest in <code className="font-mono">X-VectraForge-Signature</code>{" "}
                  (<code className="font-mono">sha256=...</code>).
                </p>
                <pre className="overflow-x-auto bg-muted/35 p-4 font-mono text-[11px] leading-relaxed text-foreground">
                  <code>
                    {language === "python"
                      ? WEBHOOK_VERIFICATION_EXAMPLES.python
                      : WEBHOOK_VERIFICATION_EXAMPLES.typescript}
                  </code>
                </pre>
              </div>
            </DataTableShell>
          )}

          {activeDomain !== "overview" && (
            <div className="space-y-6">
              {groupedEndpoints.length === 0 ? (
                <DataTableShell
                  empty
                  emptyState={
                    <div className="mx-auto flex max-w-md flex-col items-center gap-1.5">
                      <BookOpen className="size-5 text-muted-foreground" aria-hidden="true" />
                      <p className="text-sm font-semibold text-foreground">
                        No matching API endpoints
                      </p>
                      <p className="text-xs text-muted-foreground">
                        Try clearing the search query or switching back to All Sections.
                      </p>
                    </div>
                  }
                >
                  <div />
                </DataTableShell>
              ) : (
                groupedEndpoints.map(({ domain, endpoints }) => (
                  <section
                    key={domain.id}
                    id={`docs-domain-${domain.id}`}
                    className="space-y-3"
                  >
                    <div className="border-b border-border pb-2">
                      <h2 className="text-sm font-semibold text-foreground">{domain.title}</h2>
                      <p className="text-xs text-muted-foreground">{domain.summary}</p>
                    </div>
                    <div className="space-y-4">
                      {endpoints.map((doc) => (
                        <EndpointReferenceCard
                          key={doc.id}
                          doc={doc}
                          baseUrl={externalApiBase}
                          kbId={effectiveKbId}
                          apiKeyPlaceholder={apiKeyPlaceholder}
                          testApiKey={testApiKey}
                          language={language}
                        />
                      ))}
                    </div>
                  </section>
                ))
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
