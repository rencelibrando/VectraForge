export interface LandingNavItem {
  readonly label: string;
  readonly href: string;
}

export interface LandingMetric {
  readonly value: string;
  readonly label: string;
  readonly detail: string;
}

export interface LandingLifecycleStage {
  readonly step: string;
  readonly title: string;
  readonly summary: string;
  readonly highlights: readonly string[];
}

export type LandingCapabilityIconKey =
  | "embeddings"
  | "llm"
  | "guardrails"
  | "evaluations"
  | "operations"
  | "api";

export interface LandingCapability {
  readonly id: string;
  readonly iconKey: LandingCapabilityIconKey;
  readonly title: string;
  readonly description: string;
  readonly tags: readonly string[];
}

export type LandingCodeLanguage = "curl" | "typescript" | "python";

export interface LandingCodeSnippet {
  readonly id: LandingCodeLanguage;
  readonly label: string;
  readonly endpoint: string;
  readonly code: string;
}

export interface LandingTraceStage {
  readonly value: string;
  readonly label: string;
  readonly start: number;
  readonly duration: number;
}

export interface LandingSecurityItem {
  readonly id: string;
  readonly category: string;
  readonly title: string;
  readonly description: string;
  readonly specs: readonly string[];
}

export const LANDING_NAV_ITEMS: readonly LandingNavItem[] = [
  { label: "Pipeline", href: "#pipeline" },
  { label: "Capabilities", href: "#capabilities" },
  { label: "Developer API", href: "#developer-api" },
  { label: "Security", href: "#security" },
];

export const LANDING_METRICS: readonly LandingMetric[] = [
  {
    value: "11",
    label: "Document Formats",
    detail: "PDF, DOCX, XLSX, PPTX, MD, CSV, HTML, JSON, TXT, PNG, and JPG with pluggable PaddleOCR.",
  },
  {
    value: "27",
    label: "Embedding Models",
    detail: "384 to 3,072 dimensions across local Hugging Face weights, cloud APIs, and remote GPU offload.",
  },
  {
    value: "10",
    label: "Chunking Strategies",
    detail: "Token-budgeted recursive, hierarchical, parent-child, sentence-window, semantic, and proposition splits.",
  },
  {
    value: "41",
    label: "Scoped /v1 Endpoints",
    detail: "Streaming SSE and JSON RAG, federated retrieval, KB lifecycle, jobs, traces, webhooks, and metrics.",
  },
];

export const LANDING_LIFECYCLE_STAGES: readonly LandingLifecycleStage[] = [
  {
    step: "01",
    title: "Ingest & Clean",
    summary:
      "Stream files into private storage with SHA-256 deduplication, table-aware parsing, and optional pre-index PII scrubbing.",
    highlights: [
      "Pluggable PaddleOCR PP-OCRv5",
      "PDF table extraction & blank-page skip",
      "Lossless gzip segment persistence",
    ],
  },
  {
    step: "02",
    title: "Chunk & Index",
    summary:
      "Split structured segments with 10 context-preserving strategies and reuse unchanged chunk vectors across re-indexes.",
    highlights: [
      "Content-hash embedding reuse",
      "6 partial HNSW pgvector indexes",
      "Zero-downtime index_version swaps",
    ],
  },
  {
    step: "03",
    title: "Retrieve & Generate",
    summary:
      "Combine cosine similarity with full-text RRF, metadata filter DSL, cross-encoder reranking, and universal LLM failover.",
    highlights: [
      "Tenant-scoped semantic cache",
      "Federated search across up to 8 KBs",
      "Strict abstention & NLI grounding",
    ],
  },
  {
    step: "04",
    title: "Observe & Evaluate",
    summary:
      "Inspect per-stage latency waterfalls, benchmark prompt or chunker changes in Eval Studio, and monitor corpus freshness.",
    highlights: [
      "Recall@K, MRR, NDCG & Faithfulness",
      "Versioned Blueprints & rollback",
      "SSRF-safe HMAC-SHA256 webhooks",
    ],
  },
];

export const LANDING_CAPABILITIES: readonly LandingCapability[] = [
  {
    id: "embeddings-compute",
    iconKey: "embeddings",
    title: "Multi-Model Embeddings & Remote GPU Offload",
    description:
      "Select local Hugging Face models, OpenAI, Gemini, Cohere, Voyage, Jina, Mistral, or offload local catalog weights to TEI, RunPod, Modal, Cloudflare Workers AI, or your own GPU worker.",
    tags: ["384-3072d HNSW", "Matryoshka", "Local Cache UI"],
  },
  {
    id: "universal-llm",
    iconKey: "llm",
    title: "Universal LLM & Custom BYOM Routing",
    description:
      "Connect OpenAI, Anthropic, Google Gemini, Groq, OpenRouter, Ollama, LM Studio, vLLM, or custom HTTP endpoints with live model auto-discovery and automatic fallback failover.",
    tags: ["Auto-Discovery", "Custom HTTP AST", "Adaptive Queue"],
  },
  {
    id: "guardrails-studio",
    iconKey: "guardrails",
    title: "Prompt Studio & Multi-Layer Guardrails",
    description:
      "Configure per-KB system prompts, industry templates, similarity abstention thresholds, blocked topics, XML injection defense, PII redaction, and optional NLI grounding checks.",
    tags: ["Context-Only Mode", "PII Scrubbing", "NLI Grounding"],
  },
  {
    id: "eval-traces",
    iconKey: "evaluations",
    title: "Eval Studio & Per-Stage Query Traces",
    description:
      "Run repeatable retrieval and LLM-as-a-Judge benchmarks against golden Q&A datasets with ephemeral A/B overrides, inspect latency waterfalls, and replay traces in Playground.",
    tags: ["A/B Run Diff", "Latency Waterfall", "Playground Replay"],
  },
  {
    id: "team-ops",
    iconKey: "operations",
    title: "Workspace Team Operations Console",
    description:
      "Manage background ingestion queues with cooperative cancellation, flush semantic caches, triage expiring documents with ACL registries, and apply versioned KB blueprints.",
    tags: ["Job Queue", "Freshness Hub", "Config Rollback"],
  },
  {
    id: "developer-api",
    iconKey: "api",
    title: "Scoped /v1 Developer API & Webhooks",
    description:
      "Issue SHA-256 hashed API keys with 9 granular scopes, KB allowlists, secret rotation, and sliding-window rate limits alongside an interactive 41-endpoint documentation portal.",
    tags: ["rag_sk_live Keys", "SSE & JSON", "HMAC Webhooks"],
  },
];

export const LANDING_CODE_SNIPPETS: readonly LandingCodeSnippet[] = [
  {
    id: "curl",
    label: "cURL",
    endpoint: "POST /v1/kbs/{kb_id}/chat",
    code: `curl -N https://api.vectraforge.example/v1/kbs/kb_security_docs/chat \\
  -H "Authorization: Bearer rag_sk_live_your_workspace_key" \\
  -H "Content-Type: application/json" \\
  -d '{
    "query": "What is our key rotation cadence for production connectors?",
    "stream": true,
    "top_k": 6,
    "metadata_filter": {
      "$and": [
        { "department": { "$eq": "security" } },
        { "status": { "$in": ["approved", "active"] } }
      ]
    }
  }'`,
  },
  {
    id: "typescript",
    label: "TypeScript",
    endpoint: "POST /v1/kbs/{kb_id}/chat",
    code: `const response = await fetch(
  "https://api.vectraforge.example/v1/kbs/kb_security_docs/chat",
  {
    method: "POST",
    headers: {
      Authorization: \`Bearer \${process.env.VECTRAFORGE_API_KEY}\`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      query: "What is our key rotation cadence for production connectors?",
      stream: false,
      top_k: 6,
      metadata_filter: {
        department: { $eq: "security" },
      },
    }),
  }
);

const { answer, citations, analytics } = await response.json();`,
  },
  {
    id: "python",
    label: "Python",
    endpoint: "POST /v1/kbs/{kb_id}/chat",
    code: `import os
import httpx

with httpx.Client(timeout=30.0) as client:
    res = client.post(
        "https://api.vectraforge.example/v1/kbs/kb_security_docs/chat",
        headers={"Authorization": f"Bearer {os.environ['VECTRAFORGE_API_KEY']}"},
        json={
            "query": "What is our key rotation cadence for production connectors?",
            "stream": False,
            "top_k": 6,
            "metadata_filter": {"department": {"$eq": "security"}},
        },
    )
    payload = res.json()`,
  },
];

export const LANDING_TRACE_STAGES: readonly LandingTraceStage[] = [
  { value: "query_rewrite", label: "Query Rewrite", start: 0, duration: 38 },
  { value: "query_embed", label: "Query Embed", start: 38, duration: 42 },
  { value: "hybrid_search", label: "Hybrid RRF", start: 80, duration: 29 },
  { value: "rerank", label: "Reranker", start: 109, duration: 64 },
  { value: "llm_stream", label: "LLM First Token", start: 173, duration: 185 },
  { value: "nli_grounding", label: "NLI Grounding", start: 358, duration: 54 },
];

export const LANDING_TRACE_TOTAL_MS = 412;

export const LANDING_SECURITY_ITEMS: readonly LandingSecurityItem[] = [
  {
    id: "tenant-isolation",
    category: "Isolation & Access",
    title: "PostgreSQL RLS & 4-Role Workspace RBAC",
    description:
      "Every knowledge base, document, chunk, session, and semantic cache row is isolated by workspace via PostgreSQL Row-Level Security, composite foreign keys, and role checks across owner, admin, editor, and viewer permissions.",
    specs: ["Composite workspace FKs", "Last-owner guard trigger", "Workspace presence isolation"],
  },
  {
    id: "secret-encryption",
    category: "Credentials & Storage",
    title: "AES-256-GCM AAD Encryption & Private Document Storage",
    description:
      "Provider API keys, webhook signing secrets, and cloud backup credentials are encrypted with cross-language AES-256-GCM bound to workspace or target AAD, with encrypted columns revoked from PostgREST roles and documents stored in private buckets.",
    specs: ["v1 AES-256-GCM envelope", "REVOKE SELECT on secrets", "60s HMAC preview tokens"],
  },
  {
    id: "ssrf-audit",
    category: "Network & Governance",
    title: "DNS-Pinned SSRF Protection & Immutable Audit Logs",
    description:
      "Outbound LLM, embedding, webhook, and backup calls enforce DNS-pinned SSRF checks with IPv6-mapped IPv4 unwrapping and redirect blocking. All workspace mutations log to append-only audit tables with formula-safe CSV and JSON export.",
    specs: ["Redirect blocking", "Recursive secret redaction", "Append-only audit trigger"],
  },
  {
    id: "deployment-backups",
    category: "Operations & Resilience",
    title: "Self-Hosted Docker, Hybrid Cloud & Multi-Cloud Backups",
    description:
      "Run the full Next.js, Express, FastAPI, and PostgreSQL pgvector stack locally or on your own VPS, offload heavy embedding models to cloud GPUs, and schedule pg_dump plus Storage backups to R2, S3, GCS, Backblaze B2, or custom S3.",
    specs: ["Zero-shell pg_dump", "Retention pruning", "Live runtime tuning"],
  },
];
