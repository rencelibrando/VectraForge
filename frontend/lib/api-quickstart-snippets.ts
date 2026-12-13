/**
 * Interactive Developer API (/v1) quickstart snippet generator.
 *
 * Produces ready-to-run cURL, TypeScript, and Python examples targeting the
 * configured external API base URL and selected Knowledge Base ID.
 */

export type QuickstartLanguage = "curl" | "typescript" | "python";
export type QuickstartEndpoint =
  | "chat_sse"
  | "chat_json"
  | "retrieve"
  | "upload_document"
  | "list_kbs"
  | "metrics_overview"
  | "list_traces"
  | "list_models";

export interface QuickstartSnippetOptions {
  baseUrl: string;
  kbId: string;
  apiKeyPlaceholder?: string;
}

export interface QuickstartEndpointMeta {
  id: QuickstartEndpoint;
  label: string;
  method: "GET" | "POST";
  pathTemplate: string;
  scope: string;
  description: string;
}

export const QUICKSTART_ENDPOINTS: ReadonlyArray<QuickstartEndpointMeta> = [
  {
    id: "chat_sse",
    label: "RAG Chat (SSE)",
    method: "POST",
    pathTemplate: "/v1/kbs/:kbId/chat",
    scope: "chat",
    description: "Stream grounded answers with citations and telemetry over Server-Sent Events.",
  },
  {
    id: "chat_json",
    label: "RAG Chat (JSON)",
    method: "POST",
    pathTemplate: "/v1/kbs/:kbId/chat",
    scope: "chat",
    description: "Receive a single JSON response with answer, citations, and rag_analytics.",
  },
  {
    id: "retrieve",
    label: "Retrieve",
    method: "POST",
    pathTemplate: "/v1/kbs/:kbId/retrieve",
    scope: "retrieve",
    description: "Run hybrid vector + full-text search and optional reranking without an LLM call.",
  },
  {
    id: "upload_document",
    label: "Upload Doc",
    method: "POST",
    pathTemplate: "/v1/kbs/:kbId/documents",
    scope: "documents:write",
    description: "Upload a file into private storage and enqueue durable asynchronous indexing.",
  },
  {
    id: "list_kbs",
    label: "List KBs",
    method: "GET",
    pathTemplate: "/v1/kbs",
    scope: "kbs:read",
    description: "List Knowledge Bases authorized for this API key along with document and chunk counts.",
  },
  {
    id: "metrics_overview",
    label: "Metrics",
    method: "GET",
    pathTemplate: "/v1/analytics/overview",
    scope: "analytics:read",
    description: "Fetch workspace and KB metrics: p50/p95 latency, tokens, cache hits, and ingestion health.",
  },
  {
    id: "list_traces",
    label: "Query Traces",
    method: "GET",
    pathTemplate: "/v1/traces",
    scope: "ops:read",
    description: "Inspect recent query execution traces, stage latencies, and abstention/guardrail outcomes.",
  },
  {
    id: "list_models",
    label: "Embeddings",
    method: "GET",
    pathTemplate: "/v1/models/embeddings",
    scope: "any active key",
    description: "List enabled local, cloud, and custom embedding models with readiness status.",
  },
];

const DEFAULT_KB_PLACEHOLDER = "<YOUR_KB_ID>";
const DEFAULT_API_KEY_PLACEHOLDER = "rag_sk_live_YOUR_API_KEY";

/**
 * Normalize an external API base URL (trimming trailing slashes and any trailing /v1).
 */
export function normalizeExternalApiBase(rawBase: string | undefined | null): string {
  const cleaned = String(rawBase || "").trim().replace(/\/+$/, "");
  if (!cleaned) {
    return "http://localhost:4000";
  }
  return cleaned.replace(/\/v1$/i, "");
}

function sanitizeShellValue(value: string): string {
  return value.replace(/['\\\r\n]/g, "");
}

function sanitizeStringLiteral(value: string): string {
  return value.replace(/["\\\r\n]/g, "");
}

function resolveInputs(options: QuickstartSnippetOptions): {
  base: string;
  kbId: string;
  apiKey: string;
} {
  const base = normalizeExternalApiBase(options.baseUrl);
  const kbId = String(options.kbId || "").trim() || DEFAULT_KB_PLACEHOLDER;
  const apiKey = String(options.apiKeyPlaceholder || "").trim() || DEFAULT_API_KEY_PLACEHOLDER;
  return { base, kbId, apiKey };
}

function buildCurlSnippet(endpoint: QuickstartEndpoint, opts: QuickstartSnippetOptions): string {
  const { base, kbId, apiKey } = resolveInputs(opts);
  const safeBase = sanitizeShellValue(base);
  const safeKb = sanitizeShellValue(kbId);
  const safeKey = sanitizeShellValue(apiKey);

  switch (endpoint) {
    case "chat_sse":
      return [
        `curl -N -X POST '${safeBase}/v1/kbs/${safeKb}/chat' \\`,
        `  -H 'Authorization: Bearer ${safeKey}' \\`,
        `  -H 'Content-Type: application/json' \\`,
        `  -d '{`,
        `    "query": "Summarize our remote work reimbursement policy.",`,
        `    "stream": true,`,
        `    "include_citations": true`,
        `  }'`,
      ].join("\n");

    case "chat_json":
      return [
        `curl -X POST '${safeBase}/v1/kbs/${safeKb}/chat' \\`,
        `  -H 'Authorization: Bearer ${safeKey}' \\`,
        `  -H 'Content-Type: application/json' \\`,
        `  -d '{`,
        `    "query": "Summarize our remote work reimbursement policy.",`,
        `    "stream": false,`,
        `    "include_citations": true`,
        `  }'`,
      ].join("\n");

    case "retrieve":
      return [
        `curl -X POST '${safeBase}/v1/kbs/${safeKb}/retrieve' \\`,
        `  -H 'Authorization: Bearer ${safeKey}' \\`,
        `  -H 'Content-Type: application/json' \\`,
        `  -d '{`,
        `    "query": "What is our parental leave policy?",`,
        `    "top_k": 5,`,
        `    "min_similarity": 0.25`,
        `  }'`,
      ].join("\n");

    case "upload_document":
      return [
        `curl -X POST '${safeBase}/v1/kbs/${safeKb}/documents' \\`,
        `  -H 'Authorization: Bearer ${safeKey}' \\`,
        `  -F 'file=@./employee_handbook.pdf' \\`,
        `  -F 'metadata={"department":"HR","version":"2026"}'`,
      ].join("\n");

    case "list_kbs":
      return [
        `curl -X GET '${safeBase}/v1/kbs' \\`,
        `  -H 'Authorization: Bearer ${safeKey}'`,
      ].join("\n");

    case "metrics_overview":
      return [
        `curl -X GET '${safeBase}/v1/analytics/overview?days=30&source=api' \\`,
        `  -H 'Authorization: Bearer ${safeKey}'`,
      ].join("\n");

    case "list_traces":
      return [
        `curl -X GET '${safeBase}/v1/traces?source=api&limit=25' \\`,
        `  -H 'Authorization: Bearer ${safeKey}'`,
      ].join("\n");

    case "list_models":
      return [
        `curl -X GET '${safeBase}/v1/models/embeddings' \\`,
        `  -H 'Authorization: Bearer ${safeKey}'`,
      ].join("\n");
  }
}

function buildTypeScriptSnippet(
  endpoint: QuickstartEndpoint,
  opts: QuickstartSnippetOptions
): string {
  const { base, kbId, apiKey } = resolveInputs(opts);
  const safeBase = sanitizeStringLiteral(base);
  const safeKb = sanitizeStringLiteral(kbId);
  const safeKey = sanitizeStringLiteral(apiKey);

  switch (endpoint) {
    case "chat_sse":
      return [
        `const response = await fetch("${safeBase}/v1/kbs/${safeKb}/chat", {`,
        `  method: "POST",`,
        `  headers: {`,
        `    Authorization: "Bearer ${safeKey}",`,
        `    "Content-Type": "application/json",`,
        `  },`,
        `  body: JSON.stringify({`,
        `    query: "Summarize our remote work reimbursement policy.",`,
        `    stream: true,`,
        `    include_citations: true,`,
        `  }),`,
        `});`,
        ``,
        `if (!response.ok || !response.body) {`,
        `  throw new Error(\`Request failed: \${response.status}\`);`,
        `}`,
        ``,
        `const reader = response.body.getReader();`,
        `const decoder = new TextDecoder();`,
        `while (true) {`,
        `  const { done, value } = await reader.read();`,
        `  if (done) break;`,
        `  process.stdout.write(decoder.decode(value, { stream: true }));`,
        `}`,
      ].join("\n");

    case "chat_json":
      return [
        `const response = await fetch("${safeBase}/v1/kbs/${safeKb}/chat", {`,
        `  method: "POST",`,
        `  headers: {`,
        `    Authorization: "Bearer ${safeKey}",`,
        `    "Content-Type": "application/json",`,
        `  },`,
        `  body: JSON.stringify({`,
        `    query: "Summarize our remote work reimbursement policy.",`,
        `    stream: false,`,
        `    include_citations: true,`,
        `  }),`,
        `});`,
        ``,
        `const data = await response.json();`,
        `console.log(data.answer, data.citations, data.rag_analytics);`,
      ].join("\n");

    case "retrieve":
      return [
        `const response = await fetch("${safeBase}/v1/kbs/${safeKb}/retrieve", {`,
        `  method: "POST",`,
        `  headers: {`,
        `    Authorization: "Bearer ${safeKey}",`,
        `    "Content-Type": "application/json",`,
        `  },`,
        `  body: JSON.stringify({`,
        `    query: "What is our parental leave policy?",`,
        `    top_k: 5,`,
        `    min_similarity: 0.25,`,
        `  }),`,
        `});`,
        ``,
        `const { chunks, citations, latency_ms } = await response.json();`,
        `console.log({ count: chunks.length, latency_ms, citations });`,
      ].join("\n");

    case "upload_document":
      return [
        `import { openAsBlob } from "node:fs";`,
        ``,
        `const form = new FormData();`,
        `form.append("file", await openAsBlob("./employee_handbook.pdf"), "employee_handbook.pdf");`,
        `form.append("metadata", JSON.stringify({ department: "HR", version: "2026" }));`,
        ``,
        `const response = await fetch("${safeBase}/v1/kbs/${safeKb}/documents", {`,
        `  method: "POST",`,
        `  headers: { Authorization: "Bearer ${safeKey}" },`,
        `  body: form,`,
        `});`,
        ``,
        `const result = await response.json();`,
        `console.log(result.document_id, result.status);`,
      ].join("\n");

    case "list_kbs":
      return [
        `const response = await fetch("${safeBase}/v1/kbs", {`,
        `  headers: { Authorization: "Bearer ${safeKey}" },`,
        `});`,
        ``,
        `const { knowledge_bases } = await response.json();`,
        `console.log(knowledge_bases.map((kb: { id: string; name: string }) => kb.name));`,
      ].join("\n");

    case "metrics_overview":
      return [
        `const response = await fetch("${safeBase}/v1/analytics/overview?days=30&source=api", {`,
        `  headers: { Authorization: "Bearer ${safeKey}" },`,
        `});`,
        ``,
        `const metrics = await response.json();`,
        `console.log(metrics.summary.total_queries, metrics.summary.p95_latency_ms);`,
      ].join("\n");

    case "list_traces":
      return [
        `const response = await fetch("${safeBase}/v1/traces?source=api&limit=25", {`,
        `  headers: { Authorization: "Bearer ${safeKey}" },`,
        `});`,
        ``,
        `const { traces, summary } = await response.json();`,
        `console.log(summary.p95_latency_ms, traces.length);`,
      ].join("\n");

    case "list_models":
      return [
        `const response = await fetch("${safeBase}/v1/models/embeddings", {`,
        `  headers: { Authorization: "Bearer ${safeKey}" },`,
        `});`,
        ``,
        `const { models, runtime } = await response.json();`,
        `console.log(models.length, runtime);`,
      ].join("\n");
  }
}

function buildPythonSnippet(endpoint: QuickstartEndpoint, opts: QuickstartSnippetOptions): string {
  const { base, kbId, apiKey } = resolveInputs(opts);
  const safeBase = sanitizeStringLiteral(base);
  const safeKb = sanitizeStringLiteral(kbId);
  const safeKey = sanitizeStringLiteral(apiKey);

  switch (endpoint) {
    case "chat_sse":
      return [
        `import httpx`,
        ``,
        `url = "${safeBase}/v1/kbs/${safeKb}/chat"`,
        `headers = {"Authorization": "Bearer ${safeKey}"}`,
        `payload = {`,
        `    "query": "Summarize our remote work reimbursement policy.",`,
        `    "stream": True,`,
        `    "include_citations": True,`,
        `}`,
        ``,
        `with httpx.stream("POST", url, headers=headers, json=payload, timeout=120.0) as resp:`,
        `    resp.raise_for_status()`,
        `    for line in resp.iter_lines():`,
        `        if line.startswith("data: "):`,
        `            print(line[6:])`,
      ].join("\n");

    case "chat_json":
      return [
        `import httpx`,
        ``,
        `resp = httpx.post(`,
        `    "${safeBase}/v1/kbs/${safeKb}/chat",`,
        `    headers={"Authorization": "Bearer ${safeKey}"},`,
        `    json={`,
        `        "query": "Summarize our remote work reimbursement policy.",`,
        `        "stream": False,`,
        `        "include_citations": True,`,
        `    },`,
        `    timeout=60.0,`,
        `)`,
        `resp.raise_for_status()`,
        `data = resp.json()`,
        `print(data["answer"], data["rag_analytics"])`,
      ].join("\n");

    case "retrieve":
      return [
        `import httpx`,
        ``,
        `resp = httpx.post(`,
        `    "${safeBase}/v1/kbs/${safeKb}/retrieve",`,
        `    headers={"Authorization": "Bearer ${safeKey}"},`,
        `    json={`,
        `        "query": "What is our parental leave policy?",`,
        `        "top_k": 5,`,
        `        "min_similarity": 0.25,`,
        `    },`,
        `    timeout=30.0,`,
        `)`,
        `resp.raise_for_status()`,
        `print(resp.json()["chunks"])`,
      ].join("\n");

    case "upload_document":
      return [
        `import json`,
        `import httpx`,
        ``,
        `with open("employee_handbook.pdf", "rb") as fh:`,
        `    resp = httpx.post(`,
        `        "${safeBase}/v1/kbs/${safeKb}/documents",`,
        `        headers={"Authorization": "Bearer ${safeKey}"},`,
        `        files={"file": ("employee_handbook.pdf", fh, "application/pdf")},`,
        `        data={"metadata": json.dumps({"department": "HR", "version": "2026"})},`,
        `        timeout=60.0,`,
        `    )`,
        `resp.raise_for_status()`,
        `print(resp.json())`,
      ].join("\n");

    case "list_kbs":
      return [
        `import httpx`,
        ``,
        `resp = httpx.get(`,
        `    "${safeBase}/v1/kbs",`,
        `    headers={"Authorization": "Bearer ${safeKey}"},`,
        `    timeout=15.0,`,
        `)`,
        `resp.raise_for_status()`,
        `print([kb["name"] for kb in resp.json()["knowledge_bases"]])`,
      ].join("\n");

    case "metrics_overview":
      return [
        `import httpx`,
        ``,
        `resp = httpx.get(`,
        `    "${safeBase}/v1/analytics/overview",`,
        `    params={"days": "30", "source": "api"},`,
        `    headers={"Authorization": "Bearer ${safeKey}"},`,
        `    timeout=15.0,`,
        `)`,
        `resp.raise_for_status()`,
        `print(resp.json()["summary"])`,
      ].join("\n");

    case "list_traces":
      return [
        `import httpx`,
        ``,
        `resp = httpx.get(`,
        `    "${safeBase}/v1/traces",`,
        `    params={"source": "api", "limit": 25},`,
        `    headers={"Authorization": "Bearer ${safeKey}"},`,
        `    timeout=15.0,`,
        `)`,
        `resp.raise_for_status()`,
        `print(resp.json()["summary"])`,
      ].join("\n");

    case "list_models":
      return [
        `import httpx`,
        ``,
        `resp = httpx.get(`,
        `    "${safeBase}/v1/models/embeddings",`,
        `    headers={"Authorization": "Bearer ${safeKey}"},`,
        `    timeout=15.0,`,
        `)`,
        `resp.raise_for_status()`,
        `print(len(resp.json()["models"]))`,
      ].join("\n");
  }
}

/**
 * Generate a copy-ready quickstart snippet for the given language and /v1 endpoint.
 */
export function buildQuickstartSnippet(
  language: QuickstartLanguage,
  endpoint: QuickstartEndpoint,
  options: QuickstartSnippetOptions
): string {
  if (language === "curl") {
    return buildCurlSnippet(endpoint, options);
  }
  if (language === "typescript") {
    return buildTypeScriptSnippet(endpoint, options);
  }
  return buildPythonSnippet(endpoint, options);
}
