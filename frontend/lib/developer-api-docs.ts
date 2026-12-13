export type DocHttpMethod = "GET" | "POST" | "PATCH" | "DELETE";

export type DocDomainId =
  | "overview"
  | "rag"
  | "knowledge_bases"
  | "documents"
  | "metrics"
  | "ops"
  | "webhooks"
  | "models";

export interface DocParamSpec {
  name: string;
  location: "path" | "query" | "body" | "multipart";
  type: string;
  required: boolean;
  description: string;
}

export interface ApiEndpointDoc {
  id: string;
  domain: DocDomainId;
  title: string;
  method: DocHttpMethod;
  path: string;
  scope: string;
  kbRestrictedNote?: string;
  description: string;
  params: DocParamSpec[];
  requestExample?: string;
  responseStatus: number;
  responseExample: string;
}

export interface DocDomainMeta {
  id: DocDomainId;
  title: string;
  summary: string;
}

export const DOC_DOMAINS: ReadonlyArray<DocDomainMeta> = [
  {
    id: "overview",
    title: "Authentication & REST Conventions",
    summary: "Bearer token format, rate-limit headers, error envelope, scopes, and platform coverage.",
  },
  {
    id: "rag",
    title: "Retrieval & RAG Chat",
    summary: "Single-KB and federated multi-KB hybrid retrieval, SSE streaming, metadata DSL, and ACLs.",
  },
  {
    id: "knowledge_bases",
    title: "Knowledge Bases",
    summary: "Create, inspect, configure, zero-downtime re-index, and delete Knowledge Bases.",
  },
  {
    id: "documents",
    title: "Documents & Chunks",
    summary: "Upload multi-format files, poll ingestion jobs, inspect chunks, patch metadata, and bulk ops.",
  },
  {
    id: "metrics",
    title: "Metrics & Usage Telemetry",
    summary: "Key self-introspection, p50/p95 latencies, stage breakdowns, token usage, and ingestion health.",
  },
  {
    id: "ops",
    title: "Pipeline Jobs, Cache & Traces",
    summary: "Monitor/cancel/retry background jobs, flush semantic cache, and inspect query traces.",
  },
  {
    id: "webhooks",
    title: "Webhooks & Alert Rules",
    summary: "Manage outbound SSRF-protected webhooks, HMAC verification, delivery retries, and alert rules.",
  },
  {
    id: "models",
    title: "Embedding Models",
    summary: "Discover enabled local, cloud, and custom embedding models with dimensions and readiness.",
  },
];

export const HTTP_ERROR_CODES: ReadonlyArray<{
  status: string;
  code: string;
  description: string;
}> = [
  {
    status: "400",
    code: "VALIDATION_ERROR / INVALID_*",
    description: "Malformed JSON, invalid UUID, unsupported file type (.doc), or invalid filter DSL.",
  },
  {
    status: "401",
    code: "MISSING_API_KEY / INVALID_API_KEY / API_KEY_REVOKED / API_KEY_EXPIRED",
    description: "Missing, malformed, unknown, revoked, or expired rag_sk_live_ bearer token.",
  },
  {
    status: "403",
    code: "INSUFFICIENT_API_KEY_SCOPE / KB_ACCESS_DENIED",
    description: "Key lacks the required permission scope or targets a KB outside allowed_kb_ids.",
  },
  {
    status: "404",
    code: "NOT_FOUND / KB_NOT_FOUND / JOB_NOT_FOUND / TRACE_NOT_FOUND",
    description: "Requested resource does not exist in the key's authorized workspace.",
  },
  {
    status: "409",
    code: "KB_REINDEXING / REINDEX_ALREADY_IN_PROGRESS / JOB_ALREADY_TERMINAL",
    description: "State conflict, such as mutating documents or chunk settings while a KB is re-indexing.",
  },
  {
    status: "413",
    code: "LIMIT_FILE_SIZE",
    description: "Uploaded file exceeds the 50 MB per-file maximum size limit.",
  },
  {
    status: "429",
    code: "RATE_LIMIT_EXCEEDED",
    description: "Per-key sliding-window RPM limit exceeded; inspect Retry-After and X-RateLimit-Reset.",
  },
  {
    status: "503",
    code: "RAG_SERVICE_UNAVAILABLE",
    description: "Upstream Python RAG inference or embedding engine is temporarily unreachable.",
  },
];

export const PLATFORM_CAPABILITY_MATRIX: ReadonlyArray<{
  area: string;
  viaDeveloperApi: string;
  scopeRequired: string;
  consoleOnly: string;
}> = [
  {
    area: "RAG Retrieval & Chat",
    viaDeveloperApi: "POST /v1/kbs/:kbId/retrieve, POST /v1/retrieve, POST /v1/kbs/:kbId/chat, POST /v1/chat",
    scopeRequired: "retrieve, chat",
    consoleOnly: "Interactive Playground UI session sharing and side-by-side Sources drawer.",
  },
  {
    area: "Knowledge Bases",
    viaDeveloperApi: "GET/POST /v1/kbs, GET/PATCH/DELETE /v1/kbs/:kbId, POST /v1/kbs/:kbId/reindex",
    scopeRequired: "kbs:read, kbs:write",
    consoleOnly: "KB Config Version history diff/rollback and Pipeline Blueprints (/api/blueprints).",
  },
  {
    area: "Documents & Chunks",
    viaDeveloperApi: "Upload, list, poll status, inspect chunks, patch metadata/ACL, bulk ops, delete",
    scopeRequired: "documents:read, documents:write",
    consoleOnly: "Single-chunk text override/disable, signed file preview iframe, workspace Taxonomy registry.",
  },
  {
    area: "Metrics & Telemetry",
    viaDeveloperApi: "GET /v1/usage, GET /v1/analytics/overview, GET /v1/metrics (latency, tokens, health, grounding)",
    scopeRequired: "any active key (/v1/usage) or analytics:read",
    consoleOnly: "Visual Recharts dashboards and cross-channel workspace UI filters.",
  },
  {
    area: "Jobs, Cache & Traces",
    viaDeveloperApi: "GET /v1/jobs*, cancel/retry jobs, GET /v1/cache/summary, flush cache, GET /v1/traces*",
    scopeRequired: "ops:read, ops:write",
    consoleOnly: "Playground trace replay deep-link.",
  },
  {
    area: "Webhooks & Alert Rules",
    viaDeveloperApi: "Full CRUD + test + delivery retry on /v1/webhooks* and /v1/alerts*",
    scopeRequired: "ops:read, ops:write",
    consoleOnly: "None -- full parity via /v1.",
  },
  {
    area: "Models, Keys & Governance",
    viaDeveloperApi: "GET /v1/models/embeddings",
    scopeRequired: "any active key",
    consoleOnly: "LLM BYOM credentials (/api/llm-connections), API key minting/rotation (/api/api-keys), Workspace RBAC, Audit Log export, Evaluations, Platform Owner Runtime & Backups.",
  },
];

export const SSE_EVENTS_SPEC: ReadonlyArray<{
  eventType: string;
  payload: string;
  notes: string;
}> = [
  {
    eventType: "job",
    payload: '{ "type": "job", "job_id": "7f9a..." }',
    notes: "Always emitted first so clients can track or cancel the active stream.",
  },
  {
    eventType: "status",
    payload: '{ "type": "status", "stage": "retrieving", "message": "Searching chunks..." }',
    notes: "Progress updates across embedding, retrieving, reranking, streaming, evaluating_nli.",
  },
  {
    eventType: "citations",
    payload: '{ "type": "citations", "data": [{ "chunk_id": "...", "filename": "...", "similarity": 0.84 }] }',
    notes: "Emitted before answer tokens when include_citations is true.",
  },
  {
    eventType: "text",
    payload: '{ "type": "text", "text": "According to the handbook..." }',
    notes: "Incremental UTF-8 assistant answer delta chunks.",
  },
  {
    eventType: "rag_analytics",
    payload: '{ "type": "rag_analytics", "data": { "latency_ms": 812, "input_tokens": 1240, "output_tokens": 210 } }',
    notes: "Token counts, stage_timings_ms, ttft_ms, cache_hit, and optional NLI grounding score.",
  },
  {
    eventType: "error",
    payload: '{ "type": "error", "code": "PROVIDER_RATE_LIMITED", "message": "..." }',
    notes: "Emitted only if an upstream failure occurs mid-stream.",
  },
  {
    eventType: "end",
    payload: '{ "type": "end", "status": "completed" }',
    notes: "Terminal event (`completed`, `cancelled`, or `error`). Always emitted last.",
  },
];

export const METADATA_DSL_OPERATORS: ReadonlyArray<{
  operator: string;
  example: string;
  behavior: string;
}> = [
  { operator: "shorthand equality", example: '{ "department": "HR" }', behavior: "Matches exact string/number/boolean equality." },
  { operator: "$eq / $ne", example: '{ "region": { "$ne": "archived" } }', behavior: "Explicit equal or not-equal comparison." },
  { operator: "$in / $nin", example: '{ "tier": { "$in": ["pro", "enterprise"] } }', behavior: "Matches any / none of the supplied array values." },
  { operator: "$gte / $lte", example: '{ "effective_year": { "$gte": 2025 } }', behavior: "Numeric or ISO date string range comparison." },
  { operator: "$contains", example: '{ "tags": { "$contains": "policy" } }', behavior: "Case-insensitive substring or array containment match." },
  { operator: "$and / $or / $not", example: '{ "$or": [{ "dept": "HR" }, { "public": true }] }', behavior: "Boolean logical composition (max nesting depth 4, max 25 predicates)." },
];

export const WEBHOOK_VERIFICATION_EXAMPLES = {
  typescript: [
    `import crypto from "node:crypto";`,
    ``,
    `export function verifyVectraForgeWebhook(`,
    `  secret: string,`,
    `  rawBody: string,`,
    `  timestampHeader: string,`,
    `  signatureHeader: string`,
    `): boolean {`,
    `  const expected = "sha256=" + crypto`,
    `    .createHmac("sha256", secret)`,
    `    .update(\`\${timestampHeader}.\${rawBody}\`, "utf8")`,
    `    .digest("hex");`,
    `  const a = Buffer.from(expected, "utf8");`,
    `  const b = Buffer.from(signatureHeader.trim(), "utf8");`,
    `  return a.length === b.length && crypto.timingSafeEqual(a, b);`,
    `}`,
  ].join("\n"),
  python: [
    `import hashlib`,
    `import hmac`,
    ``,
    `def verify_vectraforge_webhook(secret: str, raw_body: bytes, timestamp_header: str, signature_header: str) -> bool:`,
    `    signed_payload = f"{timestamp_header}.".encode("utf-8") + raw_body`,
    `    digest = hmac.new(secret.encode("utf-8"), signed_payload, hashlib.sha256).hexdigest()`,
    `    expected = f"sha256={digest}"`,
    `    return hmac.compare_digest(expected, signature_header.strip())`,
  ].join("\n"),
} as const;

export const RATE_LIMIT_RETRY_EXAMPLES = {
  typescript: [
    `async function fetchWithRateLimitRetry(url: string, init: RequestInit, maxAttempts = 3) {`,
    `  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {`,
    `    const res = await fetch(url, init);`,
    `    if (res.status !== 429 || attempt === maxAttempts) return res;`,
    `    const retryAfterSec = Number(res.headers.get("Retry-After") || "1");`,
    `    await new Promise((r) => setTimeout(r, Math.max(1, retryAfterSec) * 1000));`,
    `  }`,
    `  throw new Error("Exhausted retry attempts");`,
    `}`,
  ].join("\n"),
  python: [
    `import time`,
    `import httpx`,
    ``,
    `def request_with_retry(method: str, url: str, headers: dict, **kwargs) -> httpx.Response:`,
    `    for attempt in range(3):`,
    `        resp = httpx.request(method, url, headers=headers, **kwargs)`,
    `        if resp.status_code != 429 or attempt == 2:`,
    `            return resp`,
    `        retry_after = max(1, int(resp.headers.get("Retry-After", "1")))`,
    `        time.sleep(retry_after)`,
    `    return resp`,
  ].join("\n"),
} as const;

export type DocSnippetLanguage = "curl" | "typescript" | "python";

export function resolveDocPath(path: string, kbId: string): string {
  return path
    .replace(":kbId", kbId || "<YOUR_KB_ID>")
    .replace(":documentId", "<DOCUMENT_ID>")
    .replace(":jobId", "<JOB_ID>")
    .replace(":traceId", "<TRACE_ID>")
    .replace(":webhookId", "<WEBHOOK_ID>")
    .replace(":deliveryId", "<DELIVERY_ID>")
    .replace(":ruleId", "<RULE_ID>");
}

export function buildDocEndpointSnippet(
  doc: ApiEndpointDoc,
  language: DocSnippetLanguage,
  options: { baseUrl: string; kbId: string; apiKey: string }
): string {
  const base = options.baseUrl.replace(/\/+$/, "");
  const resolvedPath = resolveDocPath(doc.path, options.kbId);
  const fullUrl = `${base}${resolvedPath}`;
  const isMultipart = doc.params.some((p) => p.location === "multipart");
  const hasJsonBody = Boolean(doc.requestExample) && !isMultipart;

  if (language === "curl") {
    if (isMultipart) {
      return [
        `curl -X ${doc.method} '${fullUrl}' \\`,
        `  -H 'Authorization: Bearer ${options.apiKey}' \\`,
        `  -F 'file=@./document.pdf' \\`,
        `  -F 'metadata={"department":"HR"}'`,
      ].join("\n");
    }
    if (hasJsonBody) {
      return [
        `curl -X ${doc.method} '${fullUrl}' \\`,
        `  -H 'Authorization: Bearer ${options.apiKey}' \\`,
        `  -H 'Content-Type: application/json' \\`,
        `  -d '${doc.requestExample}'`,
      ].join("\n");
    }
    return [
      `curl -X ${doc.method} '${fullUrl}' \\`,
      `  -H 'Authorization: Bearer ${options.apiKey}'`,
    ].join("\n");
  }

  if (language === "typescript") {
    if (isMultipart) {
      return [
        `import { openAsBlob } from "node:fs";`,
        `const form = new FormData();`,
        `form.append("file", await openAsBlob("./document.pdf"), "document.pdf");`,
        `const res = await fetch("${fullUrl}", {`,
        `  method: "${doc.method}",`,
        `  headers: { Authorization: "Bearer ${options.apiKey}" },`,
        `  body: form,`,
        `});`,
        `console.log(await res.json());`,
      ].join("\n");
    }
    if (hasJsonBody) {
      return [
        `const res = await fetch("${fullUrl}", {`,
        `  method: "${doc.method}",`,
        `  headers: {`,
        `    Authorization: "Bearer ${options.apiKey}",`,
        `    "Content-Type": "application/json",`,
        `  },`,
        `  body: JSON.stringify(${doc.requestExample}),`,
        `});`,
        `console.log(await res.json());`,
      ].join("\n");
    }
    return [
      `const res = await fetch("${fullUrl}", {`,
      `  method: "${doc.method}",`,
      `  headers: { Authorization: "Bearer ${options.apiKey}" },`,
      `});`,
      `console.log(await res.json());`,
    ].join("\n");
  }

  if (isMultipart) {
    return [
      `import httpx`,
      `with open("document.pdf", "rb") as fh:`,
      `    res = httpx.post(`,
      `        "${fullUrl}",`,
      `        headers={"Authorization": "Bearer ${options.apiKey}"},`,
      `        files={"file": ("document.pdf", fh, "application/pdf")},`,
      `    )`,
      `print(res.json())`,
    ].join("\n");
  }
  if (hasJsonBody) {
    return [
      `import httpx`,
      `res = httpx.request(`,
      `    "${doc.method}",`,
      `    "${fullUrl}",`,
      `    headers={"Authorization": "Bearer ${options.apiKey}"},`,
      `    json=${doc.requestExample?.replace(/\btrue\b/g, "True").replace(/\bfalse\b/g, "False").replace(/\bnull\b/g, "None")},`,
      `)`,
      `print(res.json())`,
    ].join("\n");
  }
  return [
    `import httpx`,
    `res = httpx.request(`,
    `    "${doc.method}",`,
    `    "${fullUrl}",`,
    `    headers={"Authorization": "Bearer ${options.apiKey}"},`,
    `)`,
    `print(res.json())`,
  ].join("\n");
}

export function buildMarkdownApiReference(
  baseUrl: string,
  kbId: string,
  endpoints: ReadonlyArray<ApiEndpointDoc>,
  scopes: ReadonlyArray<{ id: string; description: string }>
): string {
  const lines: string[] = [
    "# VectraForge Developer API Reference (/v1)",
    "",
    `- **Base URL:** \`${baseUrl.replace(/\/+$/, "")}/v1\``,
    `- **Authentication:** \`Authorization: Bearer rag_sk_live_<64_hex>\``,
    `- **Rate Limit Headers:** \`X-RateLimit-Limit\`, \`X-RateLimit-Remaining\`, \`X-RateLimit-Reset\`, \`Retry-After\``,
    "",
    "## Permission Scopes",
    "",
    "| Scope | Description |",
    "| :--- | :--- |",
    ...scopes.map((s) => `| \`${s.id}\` | ${s.description} |`),
    "",
    "## Endpoints",
    "",
  ];

  for (const domain of DOC_DOMAINS) {
    if (domain.id === "overview") continue;
    const docs = endpoints.filter((d) => d.domain === domain.id);
    if (docs.length === 0) continue;
    lines.push(`### ${domain.title}`, "", domain.summary, "");
    for (const doc of docs) {
      lines.push(
        `#### \`${doc.method} ${resolveDocPath(doc.path, kbId)}\` — ${doc.title}`,
        "",
        `- **Scope:** \`${doc.scope}\``,
        `- **Description:** ${doc.description}`,
        ""
      );
      if (doc.requestExample) {
        lines.push("```json", doc.requestExample, "```", "");
      }
    }
  }

  return lines.join("\n");
}
