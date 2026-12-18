# VectraForge

**VectraForge** is a multi-tenant B2B Retrieval-Augmented Generation (RAG) and Knowledge Base platform built with **Next.js 16** (`@ui-sdk/react`), **Express 5**, **FastAPI**, and **PostgreSQL 17 / `pgvector` (Supabase)**.

It provides isolated workspaces with role-based access control (RBAC), multi-dimension vector indexing (`384`–`3072` dimensions), layout-aware document processing and OCR, 10 context-preserving chunking strategies, hybrid search with semantic caching and federated multi-KB retrieval, automated RAG evaluation (`Eval Studio`), workspace-wide team operations (jobs, traces, freshness, blueprints, webhooks), live provider model discovery, a 41-endpoint scoped `/v1` Developer API with an interactive documentation portal, live Platform Owner runtime tuning, and multi-cloud backups.

---

## Core Engineering Principles

- **Hexagonal Ports & Adapters:** Orchestration layers depend only on abstract interfaces in `service-rag-python/services/ports/` (`BaseVectorStore`, `BaseEmbedder`, `BaseDocumentParser`, `BaseOcrEngine`, `BaseDocumentPreprocessor`, `BaseChunkFilter`, `BaseChunker`, `BaseReranker`, `BaseSemanticCache`, `BaseLLMProvider`, `BaseModelDiscoverer`, `BaseEvalMetric`) and Node ports (`BaseBackupStorageProvider`, `BaseRateLimitStore`, `channelAdapters`), with concrete adapters registered via registries and factories.
- **Strict Data Contracts:** Boundary payloads are validated with Pydantic v2 (`service-rag-python/schemas/contracts.py`) and mirrored in TypeScript (`frontend/types/rag-contracts.ts`).
- **Security by Default:**
  - Row-Level Security (RLS) across tenant tables, composite foreign keys `(kb_id, workspace_id)` and `(document_id, kb_id, workspace_id)`, immutable append-only `workspace_audit_logs`, and `REVOKE ALL` from `anon`/`authenticated` on platform control-plane tables (`platform_runtime_settings`, `platform_audit_logs`, `backup_targets`, `backup_runs`).
  - Column-level `REVOKE SELECT (encrypted_api_key)` on `llm_connections` and `REVOKE SELECT (encrypted_signing_secret)` on `workspace_webhooks` for `authenticated` and `anon` PostgREST roles.
  - Cross-language AES-256-GCM credential encryption bound to `workspace_id`, `backup:<target_id>`, or `webhook:<workspace_id>` AAD (`v1:` envelope format) across Node and Python.
  - Internal service authentication (`X-Internal-Service-Key`) protecting all Python RAG endpoints except `/health`.
  - Strictly private `documents` Supabase Storage bucket (`public: false`) with Bearer JWT or 60-second HMAC-signed preview tokens.
  - Hardened outbound SSRF guards (`service-rag-python/services/ssrf.py` and `backend-node/src/services/backups/ssrfGuard.js`) with DNS resolution, IPv6-mapped IPv4 unwrapping, redirect blocking, and private/metadata IP blocking (with `ALLOW_PRIVATE_MODEL_URLS` opt-in for local model runtimes).

---

## Implemented Capabilities

### 1. Multi-Tenant Workspaces, Auth, RBAC & Audit Logs
- Email/password authentication, OTP verification, password reset, and profile/avatar management via Supabase Auth.
- Automatic default workspace provisioning on user signup (`handle_new_user_bootstrap` DB trigger).
- Multi-workspace switching (`x-workspace-id` header + `WorkspaceProvider`) and team RBAC (`owner`, `admin`, `editor`, `viewer`) enforced in PostgreSQL RLS and Express middleware (`requireWorkspaceRole`), with DB triggers preventing removal/demotion of the last workspace owner.
- Platform Owner RBAC (`PLATFORM_OWNER_EMAILS` / `PLATFORM_OWNER_USER_IDS` via `requirePlatformOwner`) separating host-wide runtime/backup operations from multi-tenant workspace owners.
- Safe account deletion that blocks deleting the sole owner of a multi-member workspace and purges private Storage blobs before DB cascades.
- **Workspace Presence (`GET /api/workspaces/:workspaceId/presence`):** Tenant-isolated online team indicator in the sidebar footer with active view tracking.
- **Immutable Workspace Audit Logs (`/workspace?tab=audit-logs`):** Append-only DB audit trail with recursive secret redaction, filtering, and formula-safe CSV/JSON export (`GET /api/workspaces/:workspaceId/audit-logs/export`).

### 2. Multi-Dimension `pgvector` Storage, Hybrid Search & Semantic Cache
- Untyped `VECTOR` column paired with `embedding_dim` and **6 dimension-bucketed partial HNSW expression indexes** (`384`, `512`, `768`, `1024`, `1536`, and `halfvec(3072)` for 3,072-d models).
- `match_kb_chunks(...)` RPC using `pgvector >= 0.8` `hnsw.iterative_scan = relaxed_order` and literal dimension interpolation so PostgreSQL selects the exact partial HNSW index per tenant query.
- Reciprocal Rank Fusion (RRF) combining cosine similarity with `simple`-dictionary GIN full-text search (`fts`), typed Metadata Filter DSL (`$eq`, `$ne`, `$in`, `$nin`, `$gte`, `$lte`, `$contains`, `$and`, `$or`, `$not` up to depth 4 / 25 predicates), and `acl_groups` document-level access enforcement.
- `active_index_version` tracking on `knowledge_bases` for zero-downtime re-indexing and atomic version swaps.
- **Tenant-Scoped Semantic Cache (`BaseSemanticCache` / `PgSemanticCache`):** Caches query/response embeddings keyed by workspace, KB, index version, config hash, and filter hash with automatic invalidation on document ingest, update, delete, or re-index.

### 3. Embedding Models Catalog, Local Cache Management & `EmbeddingRouter`
- **27 seeded embedding models** (`supabase/migrations/003_seed_embedding_models.sql`) across:
  - **Local (`huggingface_local`):** `BAAI/bge-m3`, `intfloat/multilingual-e5-{small,base,large-instruct}`, `BAAI/bge-{small,base,large}-en-v1.5`, `nomic-ai/nomic-embed-text-v1.5`, `Snowflake/snowflake-arctic-embed-m-v2.0`, `Alibaba-NLP/gte-multilingual-base`, `sentence-transformers/all-MiniLM-L6-v2`, `paraphrase-multilingual-MiniLM-L12-v2`.
  - **Cloud APIs:** OpenAI (`text-embedding-3-small/large`), Google Gemini (`gemini-embedding-001`, `text-embedding-004`), Cohere (`embed-v4.0`, `embed-multilingual-v3.0`, `embed-english-v3.0`), Voyage AI (`voyage-3-large`, `voyage-3.5`, `voyage-finance-2`, `voyage-law-2`, `voyage-code-3`), Jina (`jina-embeddings-v3`), and Mistral (`mistral-embed`).
  - **Custom BYOM (`custom/openai-compatible`):** Self-hosted Ollama, LM Studio, vLLM, or custom `/v1/embeddings` endpoints.
- `EmbeddingRouter` enforces `EMBEDDING_DEVICE` (`cpu` default, `auto`, `cuda`), per-model async loading locks, bounded LRU local model eviction, `ALLOW_TRUST_REMOTE_CODE_MODELS` safety gating, `HF_HUB_OFFLINE` / `TRANSFORMERS_OFFLINE` (`local_files_only`) enforcement, Matryoshka dimension slicing, provider-specific sub-batching with `Retry-After` backoff, and header-only Gemini `x-goog-api-key` auth.
- **Local Model Cache Management (`/models`):** Download catalogued Hugging Face embedding models on demand (`POST /models/download`), track live download progress (`GET /models/download/status`), and evict cached weights from disk (`DELETE /models/cache`).

### 4. Data Processing, Pluggable PaddleOCR, Layout-Aware Parsers & 10 Chunkers
- **Pluggable OCR Engine (`BaseOcrEngine` & `OcrEngineRegistry`):**
  - `paddleocr_onnx` (default): PaddleOCR `PP-OCRv5` ONNX weights via `rapidocr` 3.x + `onnxruntime` for lightweight local and CPU production inference.
  - `paddleocr` (optional native production backend): PaddleOCR 3.x `.predict()` API via `requirements-ocr-paddle.txt` / Docker `--build-arg OCR_BACKEND=paddle` with pre-baked `/opt/ocr_models` and `OCR_ENABLE_MKLDNN=false` memory safety.
  - `none`: explicit no-OCR mode.
  - Includes geometric reading-order sorting (`reading_order.py`), split confidence thresholds (`OCR_BOX_MIN_CONFIDENCE=0.30` vs. `OCR_MIN_CONFIDENCE=0.65`), cooperative `OCR_DOCUMENT_TIMEOUT_SECONDS`, `threading.Semaphore(OCR_MAX_CONCURRENT)`, and `local_cpu_inference_gate` low-priority CPU scheduling.
- **9 Layout-Aware `BaseDocumentParser` Adapters (`ParserRegistry`):**
  - `.pdf` (PyMuPDF `find_tables()` Markdown table extraction with overlap dedupe, pixel-variance blank-page skip, and per-KB `ocr_mode`: `scanned_only` | `embedded_images` | `force_all`, bounded by `OCR_RENDER_DPI=200` and `OCR_MAX_IMAGE_DIMENSION`), `.docx` (document-order XML traversal preserving inline Markdown tables), `.txt` / `.md`, `.csv`, `.xlsx` (read-only per-sheet tables), `.pptx` (slides + speaker notes), `.html`, `.json`, and `.png` / `.jpg` / `.jpeg` (image OCR).
  - Legacy binary `.doc` is explicitly rejected (`400 UNSUPPORTED_DOC_FORMAT`) with guidance to convert to `.docx` or `.pdf`.
- **`DocumentPreprocessingPipeline` (`PreprocessorRegistry`):**
  - `TextNormalizer` (NFKC Unicode, ligatures, cross-line de-hyphenation), `BoilerplateFilter` (cross-page header/footer and TOC stripping), `IngestPiiScrubber` (built-in + custom workspace regex scrubbing before persistence), `TabularSerializerPreprocessor` (`markdown_table` vs. `row_kv_records`), `MetadataEnricher` (language detection, title, outline, keyphrases), and `ChunkQualityFilter` (token/alnum quality gate + SHA-256 and 64-bit SimHash near-duplicate filtering).
- **Lossless Segment Persistence (`SupabaseSegmentStore`):** Stores gzip-compressed `ExtractedSegment[]` blobs in private Storage so zero-downtime `reparse: "none"` re-indexes preserve exact `page_number`, `section_heading`, and OCR metadata.
- **10 `tiktoken` (`cl100k_base`) Chunking Strategies (`ChunkerRegistry`):**
  - `recursive`, `heading`, `sentence`, `fixed_words`, `hierarchical_context` (breadcrumb `embed_content`), `parent_child` (unembedded parent rows linked to indexed child rows), `sentence_window` (`±N` neighbor context metadata), `semantic` (cosine boundary detection), `structure_aware` (atomic code/lists + repeated Markdown table headers), and `proposition` (opt-in atomic fact extraction), plus optional `ContextualChunkEnricher`.
- **Content-Hash Embedding Reuse & Streaming Ingestion (`IngestionWorker`):**
  - Reuses unchanged chunk vectors via `sha256(model_id | dim | embed_content)` on `?replace=true` uploads and same-model re-indexes, while embedding and upserting in bounded streaming windows (`INGESTION_UPSERT_WINDOW_SIZE=250`) with concurrent cloud batching (`EMBED_CLOUD_MAX_CONCURRENT`).
  - Polls `public.ingestion_jobs` via `FOR UPDATE SKIP LOCKED` (`INGESTION_MAX_CONCURRENT=2`), renews 5-minute leases every 60s, supports cooperative job cancellation (`cancelled`), enforces per-KB `ingestion_config` guardrails clamped to Platform Owner ceilings, and pairs with disk-streamed Gateway uploads.

### 5. Universal LLM Adapters, Auto-Discovery & Composable RAG Pipeline
- **LLM Providers (`LLMProviderFactory`):** `openai_compat` (OpenAI, Groq, Together, DeepSeek, OpenRouter, Ollama, LM Studio, vLLM), `anthropic`, `gemini`, and `custom_http` (with typed JSON AST substitution).
- **Live Provider Model Auto-Detection (`ModelDiscoveryRegistry`):** `POST /api/llm-connections/discover-models` and `POST /models/discover` automatically probe available chat, embedding, and rerank models across OpenAI-compatible providers (including Ollama `/v1/models` + `/api/tags` and LM Studio), Anthropic, Google Gemini (`x-goog-api-key`), and Cohere, auto-filling context windows inside the searchable `@ui-sdk/react` connection modal.
- **Chain-of-Responsibility `RagPipeline`:** `SessionLoadStage`, `QueryRewriteStage` (multi-turn coreference condensation + optional multi-query RRF expansion), `InputGuardrailStage` (+ `PiiRedactionStage`), `SemanticCacheLookupStage`, `QueryEmbedStage`, `HybridSearchStage`, `SimilarityFilterAndAbstentionStage`, `RerankStage` (`RerankerRegistry`: `noop`, `cohere`, `jina`, `cross_encoder`), `ContextExpandAndDiversifyStage` (parent/window/neighbor hydration + MMR diversity pruning), `ContextBudgetAndPromptStage` (dynamic `context_window_tokens` budgeting, industry prompt templates, XML injection defense), `LlmStreamStage` (with automatic `fallback_llm_connection_id` failover), `NliGroundingStage`, and `SemanticCacheStoreStage`.
- **Federated Multi-KB Retrieval & Chat (`FederatedRetrievalCoordinator`):** Concurrent fan-out across up to 8 KBs (`/retrieve/multi`, `/chat/multi`, `/v1/retrieve`, `/v1/chat`) with shared-embedder grouping, cross-KB RRF + reranking, and strict per-KB API-key allowlist checks.
- **Adaptive Queue (`core/queue_manager.py`):** Cloud LLM calls execute concurrently while shared platform local GPU requests queue with configurable `MAX_LOCAL_GPU_CONCURRENT`, `MAX_QUEUE_SIZE`, and `QUEUE_TIMEOUT_SECONDS`.

### 6. Document Lifecycle, Eval Studio & Workspace Team Operations
- **Document Lifecycle & Content Freshness Hub (`/documents` & KB Documents tab):** Post-upload tag/metadata propagation without re-embedding (`PATCH .../metadata`), `lifecycle_status` (`active`/`archived`) and `expires_at` retrieval filtering, bulk operations (`retry`, `delete`, `archive`, `activate`, `tag`), chunk disable/override (`PATCH .../chunks/:chunkId`), cross-KB freshness triage (`expiring_soon`, `expired`, `error`, `ocr_warnings`, `archived`), and workspace metadata taxonomy + `acl_groups` registry.
- **Pipelines & Jobs (`/jobs`):** Workspace-wide job queue with live sidebar count badge, filtering, inline cancel/retry, error/warning inspection, and per-KB or workspace-wide Semantic Cache flush.
- **Query Traces (`/traces`):** Per-request trace explorer with mutually exclusive outcomes (`ok`, `abstained`, `guardrail_blocked`, `error`), PII-redacted 500-char previews, stage latency waterfall (`@ui-sdk/react/waterfall`), Playground replay, and direct Save to Eval Dataset.
- **Eval Studio & Evaluations Hub (`/evaluations` & KB Eval Studio tab):** Repeatable benchmarks with deterministic retrieval metrics (`RecallAtKMetric`, `MrrMetric`, `NdcgMetric`, `CitationHitMetric`, `AbstentionAccuracyMetric`) and LLM-as-a-Judge metrics (`FaithfulnessEvalMetric`, `AnswerRelevancyMetric`, `AnswerCorrectnessMetric`), CSV/JSONL dataset import/export, ephemeral config overrides without mutating live KBs, cooperative cancellation, cross-KB scorecards, and A/B run comparison.
- **Pipeline Blueprints & KB Config Versioning (`/templates`):** Save and apply reusable processing, chunking, retrieval, prompt, and guardrail recipes across KBs, inspect automatic `kb_config_versions` snapshots, diff changes, and roll back in one click.
- **Outbound Webhooks & Alert Rules (`/alerts`):** SSRF-validated webhook targets with AES-256-GCM encrypted HMAC-SHA256 signing secrets (`X-VectraForge-Signature` and `X-VectraForge-Timestamp`), delivery logs and manual retries, plus OCP channel adapters (`webhook`, `slack`, `teams`, `discord`, `email`) for document, re-index, and evaluation regression events.

### 7. Scoped `/v1` Developer API, Interactive Docs Portal & Enterprise UI
- **Scoped External API (`/v1`):** `rag_sk_live_...` API keys with SHA-256 hashing, 9 granular scopes (`retrieve`, `chat`, `documents:read`, `documents:write`, `kbs:read`, `kbs:write`, `analytics:read`, `ops:read`, `ops:write`), `allowed_kb_ids` isolation, secret rotation (`POST /api/api-keys/:id/rotate`), 30-day usage telemetry, and sliding-window RPM rate limiting (`429` + `Retry-After` and `X-RateLimit-*` headers).
- **41-Endpoint `/v1` Surface:** Covers single-KB and federated retrieval/chat (SSE & JSON), KB CRUD and re-indexing, document upload/chunks/metadata/bulk ops, `/v1/usage` & `/v1/metrics` (`/v1/analytics/overview`), jobs/cache/traces operations, webhooks/alert rules, and embedding model discovery.
- **Interactive API Reference (`/api-keys?tab=docs`):** Searchable 41-endpoint reference catalog with parameter tables, `cURL`/`TypeScript`/`Python` snippets, Webhook HMAC and rate-limit retry guides, full Markdown reference export, and a session-only `"Try It"` live request runner.
- **Enterprise `@ui-sdk/react` Console:** Built on `@ui-sdk/react` / `@ui-sdk/core` primitives and flat structural layouts across `/dashboard` (`Cmd+K` search, Quickstart, KPIs, Recharts analytics with per-stage p50/p95 latencies), `/playground` (embedded history, multi-KB selector, Retrieval-Only vs. Full RAG, Sources & Grounding drawer), `/knowledge-bases` & `/knowledge-bases/[kbId]`, `/documents`, `/jobs`, `/templates`, `/traces`, `/evaluations`, `/alerts`, `/models`, `/api-keys`, `/workspace`, and `/settings`.
- **Platform Owner Settings (`/settings`):**
  - **Runtime & Queue:** Live-applied `EMBEDDING_DEVICE`, `HF_HUB_OFFLINE`, `TRANSFORMERS_OFFLINE`, `ALLOW_TRUST_REMOTE_CODE_MODELS` (with confirmation gate), `ENABLE_INGESTION_WORKER`, `INGESTION_MAX_CONCURRENT`, default/ceiling chunk & OCR guardrails, and shared local GPU queue limits without restarts.
  - **Cloud Backups:** Multi-provider backup targets (`cloudflare_r2`, `aws_s3`, `gcs`, `backblaze_b2`, `custom_s3`) using AES-256-GCM AAD credentials, SSRF guards, zero-shell `spawn('pg_dump', ..., { shell: false })` (`postgresql17-client`), optional Storage `.tar.gz` archiving, `409` overlap locking, retention pruning, and scheduled runs.

---

## Production Self-Hosting & Homelab Infrastructure

In production, VectraForge runs on a bare-metal **Fedora Linux 45** home server (12 CPU threads, 31 GiB RAM, SELinux `Enforcing`, SSD for the OS + persistent `btrfs` HDD for stateful volumes and backups) using prebuilt containers rather than building code on the server.

### How Deployments & Traffic Routing Work
- **Pull-Only CI/CD (`.github/workflows/deploy-homeserver.yml`):**
  - Pushes to `main` check which tier changed (`frontend`, `backend-node`, `rag-api`, or `proxy`) and publish updated `:latest` and `:sha-<7chars>` images to GitHub Container Registry (`ghcr.io`), with `deploy_only` and `image_tag` rollback options.
  - The server never clones the repo or compiles code: CI syncs only [`docker-compose.prod.yml`](./docker-compose.prod.yml), [`docker-compose.edge.yml`](./docker-compose.edge.yml), [`docker-compose.gpu.yml`](./docker-compose.gpu.yml), and [`.env.prod.example`](./.env.prod.example) over SSH (optionally via Tailscale or Cloudflare Access SSH) into `/opt/vectraforge`, pulls the images, verifies container health, and logs the deploy to `.deploy_history`.
- **Two Flexible Ingress Modes:**
  1. **Standalone Compose Profiles (`docker-compose.prod.yml`):** Run `COMPOSE_PROFILES=caddy` (direct `80`/`443` HTTPS with unbuffered SSE streaming via [`deploy/Caddyfile`](./deploy/Caddyfile)) or `COMPOSE_PROFILES=tunnel` (built-in `cloudflared` when behind ISP CGNAT).
  2. **Shared Homelab Edge Mode (`docker-compose.edge.yml`):** Used on the bare-metal server with **zero open host ports**. It connects `frontend` (`vf-frontend`) and `backend-node` (`vf-backend`) to an external Cloudflare Tunnel network (`edge-net`), and connects `backend-node` and `rag-api` (`vf-rag-api`) to the isolated Supabase network (`vf-supabase_default`).

### Production Deployment Architecture

Public traffic terminates at Cloudflare, flows through `edge-net` to the web/API tiers, and reaches the Python RAG engine and Postgres vector database strictly over private internal Docker networks:

```mermaid
flowchart LR
    Clients["Public Users (HTTPS)"] -->|"Encrypted Tunnel"| CF["Cloudflare Tunnel (edge-net)"]

    subgraph BareMetal["Fedora 45 Home Server (SELinux Enforcing)"]
        subgraph EdgeNet["Shared Ingress Network: edge-net"]
            CF
            FE["frontend (:3000 / vf-frontend)"]
            BE["backend-node (:4000 / vf-backend)"]
        end

        subgraph InternalNet["Private App Network: vectraforge-internal"]
            FE -->|"BACKEND_URL"| BE
            BE -->|"RAG_SERVICE_URL + X-Internal-Service-Key"| RAG["rag-api (:8000 / vf-rag-api)"]
        end

        subgraph SupaNet["Database Network: vf-supabase_default"]
            Envoy["Envoy API Gateway"]
            PG[("PostgreSQL 17 / pgvector + Supabase")]
            Envoy --> PG
        end

        BE --> Envoy
        RAG --> PG

        subgraph Ops["Monitoring & Backups"]
            Mon["Beszel, Uptime Kuma & Dozzle"]
            S3["MinIO / S3-Compatible Backups"]
        end
    end

    Admin["Admin / Ops SSH"] -->|"ZeroTier Private Mesh"| BareMetal
```

### Container Hardening & Reliability Controls

All runtime safeguards live in [`docker-compose.prod.yml`](./docker-compose.prod.yml) so containers stay isolated, predictable, and easy to recover:

- **Locked-Down Filesystems & Privileges:** `frontend` and `backend-node` run with `read_only: true` and `noexec,nosuid` in-memory `tmpfs` mounts for scratch files. Every container sets `security_opt: [no-new-privileges:true]`, `init: true`, graceful `stop_grace_period` timers, and capped `json-file` logs (`10m` × `3` files).
- **Ordered Startup & Predictable Compute:** `rag-api` starts first, followed by `backend-node`, then `frontend` (and optional `caddy`/`cloudflared`), gated by `service_healthy` checks. `rag-api` pins `OMP/MKL/TORCH_NUM_THREADS=4`, `INGESTION_MAX_CONCURRENT=2`, and `OCR_ENABLE_MKLDNN=false` to stay within its resource envelope.

| Service | Writeable Storage | Graceful Stop | CPU / RAM Cap (Reserved) | Healthcheck & Dependency Order |
| :--- | :--- | :--- | :--- | :--- |
| **`frontend`** | `tmpfs`: `/tmp` (`256m`), `/app/.next/cache` (`128m`, `uid=1001`) | `20s` | `1.0` CPU / `512M` (`128M` res.) | `:3000/api/health`; waits for `backend-node` |
| **`backend-node`** | `tmpfs`: `/tmp` (`512m`) | `30s` | `1.5` CPU / `512M` (`128M` res.) | `:4000/health`; waits for `rag-api` |
| **`rag-api`** | Volume: `hf_cache:/data/hf_cache` | `30s` | `4.0` CPU / `3G` (`1G` res.) | `:8000/health` (`45s` start grace); root dependency |
| **`caddy` / `cloudflared`** *(optional)* | Volumes: `caddy_data`, `caddy_config` (`caddy`) | `15s` | `caddy`: `1.0` / `256M` (`64M`); `cloudflared`: `0.5` / `128M` (`32M`) | Wait for `frontend` & `backend-node` healthy |

### Zero-Port-Forwarding Security & Cross-Stack Isolation
- **Hidden Internal Tiers:** In edge mode, `rag-api`, Envoy, and PostgreSQL never open host ports or join `edge-net`. Only `frontend` (`vf-frontend`) and `backend-node` (`vf-backend`) are reachable from the tunnel.
- **Application-Layer Safeguards:** Network isolation pairs with `X-Internal-Service-Key` (`INTERNAL_SERVICE_SECRET`) authentication on `rag-api` routes and DNS-checked outbound SSRF guards (`service-rag-python/services/ssrf.py`, `backend-node/src/services/backups/ssrfGuard.js`).

### Boot Ordering, Monitoring, Backups & Bare-Metal Choice
- **Sequential `systemd` Boot (`homelab-stacks.service`):** Waits for storage mounts, starts the self-hosted Supabase stack first using `docker compose up -d --wait`, then starts VectraForge—and tears them down in reverse order on shutdown.
- **Observability & Backups:** **Beszel** tracks host/container metrics, **Uptime Kuma** checks availability, **Dozzle** streams container logs, CI prunes old images (`until=24h`), and scheduled jobs push backups to **MinIO / S3-compatible** storage.
- **Why Bare-Metal Docker Compose (vs. a VM Hypervisor):** On a 31 GiB machine, running containers directly on Fedora eliminates hypervisor CPU/RAM overhead and keeps inter-container networking simple, while SELinux `Enforcing`, read-only containers, and segmented Docker networks maintain strong isolation.

---

## Local Development Quickstart

- **Requirements:** Python `3.11`–`3.13` (required for `onnxruntime` / `rapidocr` / optional `paddlepaddle` wheels), Node.js `22+`, Docker (for local Supabase on ports `54421` / `54422`).
- **Bootstrap & Run:**
  1. Copy `.env.example`, `backend-node/env.example`, and `service-rag-python/env.example` to their `.env` counterparts.
  2. Start local Supabase and apply migrations (`001`–`014`) via `./start.sh --supabase` or `npx --no-install supabase db reset`.
  3. Launch all services with `./start.sh` (Frontend `:3000`, Express Gateway `:4000`, Python RAG API `:8000` with `uvicorn --workers 1`, and Azure Dev Tunnel enabled by default unless `--no-tunnel` is passed). Use `./start.sh --tmux` or `./start.sh --controller` for interactive management, and `./scripts/system_monitor.sh` for live host/pipeline telemetry.
- **Production & CI:** See `docker-compose.prod.yml`, `deploy/Caddyfile`, `service-rag-python/Dockerfile` (`--build-arg OCR_BACKEND=onnx|paddle|both`), `backend-node/Dockerfile`, `frontend/Dockerfile`, and `.github/workflows/deploy-frontend.yml` (Vercel frontend deployment).
