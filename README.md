# VectraForge

**VectraForge** is a multi-tenant B2B Retrieval-Augmented Generation (RAG) and Knowledge Base platform built with **Next.js 16**, **Express 5**, **FastAPI**, and **PostgreSQL 17 / `pgvector` (Supabase)**.

It provides isolated workspaces with role-based access control (RBAC), multi-dimension vector indexing (`384`–`3072` dimensions), an extensible Hexagonal ingestion, OCR, reranking, and LLM architecture, durable PostgreSQL-backed background processing, a scoped `/v1` Developer API, live Platform Owner runtime tuning, and multi-cloud database/storage backups.

---

## Core Engineering Principles

- **Hexagonal Ports & Adapters:** Orchestration layers depend only on abstract interfaces (`BaseVectorStore`, `BaseEmbedder`, `BaseDocumentParser`, `BaseOcrEngine`, `BaseChunker`, `BaseReranker`, `BaseLLMProvider` in `service-rag-python/services/ports/`, and `BaseBackupStorageProvider` in `backend-node/src/services/backups/providers/`), with concrete adapters registered via factories/registries.
- **Strict Data Contracts:** Boundary payloads are validated with Pydantic v2 (`service-rag-python/schemas/contracts.py`) and mirrored in TypeScript (`frontend/types/rag-contracts.ts`).
- **Security by Default:**
  - Row-Level Security (RLS) across tenant tables plus composite foreign keys `(kb_id, workspace_id)` and `(document_id, kb_id, workspace_id)`, and `REVOKE ALL` from `anon`/`authenticated` on platform control-plane tables (`platform_runtime_settings`, `platform_audit_logs`, `backup_targets`, `backup_runs`).
  - `REVOKE SELECT (encrypted_api_key)` on `llm_connections` for `authenticated` and `anon` PostgREST roles.
  - Cross-language AES-256-GCM credential encryption bound to `workspace_id` or `backup:<target_id>` AAD (`v1:` envelope format) across Node and Python.
  - Internal service authentication (`X-Internal-Service-Key`) protecting all Python RAG endpoints except `/health`.
  - Strictly private `documents` Supabase Storage bucket (`public: false`) with Bearer JWT or 60-second HMAC-signed preview tokens.
  - Hardened outbound SSRF guards (`service-rag-python/services/ssrf.py` and `backend-node/src/services/backups/ssrfGuard.js`) with DNS resolution, IPv6-mapped IPv4 unwrapping, redirect blocking, and private/metadata IP blocking.

---

## Implemented Capabilities

### 1. Multi-Tenant Workspaces, Auth & RBAC
- Email/password authentication, OTP verification, password reset, and profile/avatar management via Supabase Auth.
- Automatic default workspace provisioning on user signup (`handle_new_user_bootstrap` DB trigger).
- Multi-workspace switching (`x-workspace-id` header + `WorkspaceProvider`) and team RBAC (`owner`, `admin`, `editor`, `viewer`) enforced in both PostgreSQL RLS and Express middleware (`requireWorkspaceRole`), with DB triggers preventing removal/demotion of the last workspace owner.
- Platform Owner RBAC (`PLATFORM_OWNER_EMAILS` / `PLATFORM_OWNER_USER_IDS` via `requirePlatformOwner`) separating host-wide runtime/backup operations from multi-tenant workspace owners.
- Safe account deletion that blocks deleting the sole owner of a multi-member workspace and purges private Storage blobs before DB cascades.

### 2. Multi-Dimension `pgvector` Storage & Hybrid Search
- Untyped `VECTOR` column paired with `embedding_dim` and **6 dimension-bucketed partial HNSW expression indexes** (`384`, `512`, `768`, `1024`, `1536`, and `halfvec(3072)` for 3,072-d models).
- `match_kb_chunks(...)` RPC using `pgvector >= 0.8` `hnsw.iterative_scan = relaxed_order` and literal dimension interpolation so PostgreSQL selects the exact partial HNSW index per tenant query.
- Reciprocal Rank Fusion (RRF) combining cosine similarity with `simple`-dictionary GIN full-text search (`fts`) and JSONB `@>` metadata filtering.
- `active_index_version` tracking on `knowledge_bases` for zero-downtime re-indexing and atomic version swaps.

### 3. Embedding Models Catalog & `EmbeddingRouter`
- **27 seeded embedding models** (`supabase/migrations/003_seed_embedding_models.sql`) across:
  - **Local (`huggingface_local`):** `BAAI/bge-m3`, `intfloat/multilingual-e5-{small,base,large-instruct}`, `BAAI/bge-{small,base,large}-en-v1.5`, `nomic-ai/nomic-embed-text-v1.5`, `Snowflake/snowflake-arctic-embed-m-v2.0`, `Alibaba-NLP/gte-multilingual-base`, `sentence-transformers/all-MiniLM-L6-v2`, `paraphrase-multilingual-MiniLM-L12-v2`.
  - **Cloud APIs:** OpenAI (`text-embedding-3-small/large`), Google Gemini (`gemini-embedding-001`, `text-embedding-004`), Cohere (`embed-v4.0`, `embed-multilingual-v3.0`, `embed-english-v3.0`), Voyage AI (`voyage-3-large`, `voyage-3.5`, `voyage-finance-2`, `voyage-law-2`, `voyage-code-3`), Jina (`jina-embeddings-v3`), and Mistral (`mistral-embed`).
  - **Custom BYOM (`custom/openai-compatible`):** Self-hosted Ollama, LM Studio, vLLM, or custom `/v1/embeddings` endpoints.
- `EmbeddingRouter` enforces `EMBEDDING_DEVICE` (`cpu` default, `auto`, `cuda`), per-model async loading locks, bounded LRU local model eviction, `ALLOW_TRUST_REMOTE_CODE_MODELS` safety gating, `HF_HUB_OFFLINE` / `TRANSFORMERS_OFFLINE` (`local_files_only`) enforcement, Matryoshka dimension slicing, provider-specific sub-batching with `Retry-After` backoff, and header-only Gemini `x-goog-api-key` auth.

### 4. Event-Driven Ingestion, Pluggable PaddleOCR, Parsers & Chunkers
- **Pluggable OCR Engine (`BaseOcrEngine` & `OcrEngineRegistry`):**
  - `paddleocr_onnx` (default): PaddleOCR `PP-OCRv5` ONNX weights via `rapidocr` 3.x + `onnxruntime` for fast, lightweight local and CPU production inference.
  - `paddleocr` (optional native production backend): PaddleOCR 3.x `.predict()` API via `requirements-ocr-paddle.txt` / Docker `--build-arg OCR_BACKEND=paddle` with pre-baked `/opt/ocr_models` and `OCR_ENABLE_MKLDNN=false` memory safety.
  - `none`: explicit no-OCR mode.
  - Includes geometric reading-order sorting (`reading_order.py`), split confidence thresholds (`OCR_BOX_MIN_CONFIDENCE=0.30` noise drop vs. `OCR_MIN_CONFIDENCE=0.65` page warning), cooperative `OCR_DOCUMENT_TIMEOUT_SECONDS`, `threading.Semaphore(OCR_MAX_CONCURRENT)`, and `local_cpu_inference_gate` low-priority CPU scheduling.
- **9 Structured `BaseDocumentParser` Adapters (`ParserRegistry`):**
  - `.pdf` (PyMuPDF + `OCR_RENDER_DPI=200` / `OCR_MAX_IMAGE_DIMENSION=2400` capped `BaseOcrEngine` fallback), `.docx` (document-order XML traversal preserving inline Markdown tables), `.txt` / `.md`, `.csv`, `.xlsx` (read-only per-sheet tables), `.pptx` (slides + speaker notes), `.html`, `.json`, and `.png` / `.jpg` / `.jpeg` (image OCR).
  - Legacy binary `.doc` is explicitly rejected (`400 UNSUPPORTED_DOC_FORMAT`) with guidance to convert to `.docx` or `.pdf`.
- **4 `tiktoken` (`cl100k_base`) Chunking Strategies (`ChunkerRegistry`):** `recursive` (default), `heading`, `sentence`, and `fixed_words`, preserving `page_number`, `section_heading`, `sheet_name`, `slide_number`, `row_range`, and custom document tags.
- **Durable Bounded Asyncio Worker (`IngestionWorker`) & Re-OCR Reindex:**
  - Polls `public.ingestion_jobs` via `FOR UPDATE SKIP LOCKED` (`INGESTION_MAX_CONCURRENT=2`), renews 5-minute leases every 60s, recovers expired leases after crashes, and retries transient failures up to 3 attempts.
  - Supports zero-downtime `POST /api/kbs/:kbId/reindex` with `reparse: "none" | "ocr_only" | "all"` to re-OCR legacy documents and atomically swap `active_index_version`.
  - Enforces per-KB `ingestion_config` guardrails (`max_chunks_per_document`, `max_ocr_pages`) clamped to Platform Owner hard ceilings, plus `MAX_EXTRACTED_CHARS=5,000,000`, surfacing warnings and OCR telemetry in `kb_documents.metadata`.
- **Disk-Streamed Gateway Upload:** Uses disk-backed `multer` + streaming SHA-256 deduplication (`?replace=true` support) + `fs.openAsBlob` + `finally` temp cleanup.

### 5. Universal LLM Adapters, Composable RAG Pipeline & Adaptive Queue
- **LLM Providers (`LLMProviderFactory`):** `openai_compat` (OpenAI, Groq, Together, DeepSeek, OpenRouter, Ollama, LM Studio, vLLM), `anthropic`, `gemini`, and `custom_http` (with typed JSON AST substitution).
- **Chain-of-Responsibility `RagPipeline`:** `InputGuardrailStage` (+ optional `PiiRedactionStage`), `QueryEmbedStage`, `HybridSearchStage`, `SimilarityFilterAndAbstentionStage`, `RerankStage` (`RerankerRegistry`: `noop`, `cohere`, `jina`, `cross_encoder`), `ContextBudgetAndPromptStage` (dynamic `context_window_tokens` budgeting, industry prompt templates, XML injection defense), `LlmStreamStage` (with automatic `fallback_llm_connection_id` failover), and optional `NliGroundingStage`.
- **Adaptive Queue (`core/queue_manager.py`):** Cloud LLM calls execute concurrently while shared platform local GPU requests queue cleanly with configurable `MAX_LOCAL_GPU_CONCURRENT`, `MAX_QUEUE_SIZE`, and `QUEUE_TIMEOUT_SECONDS`.

### 6. Developer API (`/v1`), Console UI & Multi-Cloud Backups
- **Scoped External API (`/v1`):** `rag_sk_live_...` API keys with SHA-256 hashing, per-KB scoping, sliding-window RPM rate limiting (`429` + `Retry-After`), and `/v1/models/embeddings`, `/v1/kbs/:kbId/documents`, `/v1/kbs/:kbId/retrieve`, and `/v1/kbs/:kbId/chat` (SSE & JSON).
- **Workspace Command Center (`/dashboard`):** Global `Cmd+K` / `/` search across KBs, documents, and sessions; 3-step onboarding Quickstart; 5 workspace-scoped KPI cards; 4 quick-action cards; 4 Recharts telemetry panels (`7D`/`30D`/`All`, KB & traffic source filters) backed by `GET /api/analytics/overview`; and Recent Knowledge Bases & Ingestion/Session feeds.
- **Knowledge Bases (`/knowledge-bases` & `/knowledge-bases/[kbId]`):** Searchable KB cards, Create KB modal with interactive `EmbeddingModelPicker` and `max_tokens` warnings, drag-and-drop multi-file uploader with live progress polling, authenticated `DocumentPreview`, paginated Chunk Inspector, **Prompt & Persona Studio**, **Guardrails & Safety**, **Ingestion Guardrails** card, Retrieval/LLM settings, and zero-downtime Re-Index wizard with Re-Parse mode selection.
- **Playground (`/playground`), Models (`/models`), API Keys (`/api-keys`) & History (`/history`):** Resumable SSE streaming (`job` -> `end`) with Retrieval-Only vs. Full RAG mode and Sources & Grounding drawer; encrypted LLM connection management with live Test Connection; copy-once API keys with `cURL`/`TypeScript`/`Python` quickstart snippets.
- **Settings (`/settings`) — Workspace, Live Runtime Tuning & Multi-Cloud Backups:**
  - Workspace Profile, AI Defaults, and Team Member RBAC management.
  - **Runtime & Queue (Platform Owner):** Live-applied `EMBEDDING_DEVICE`, `HF_HUB_OFFLINE`, `TRANSFORMERS_OFFLINE`, `ALLOW_TRUST_REMOTE_CODE_MODELS` (with confirmation gate), `ENABLE_INGESTION_WORKER`, `INGESTION_MAX_CONCURRENT`, default chunk/OCR guardrails, and shared local GPU queue limits without service restarts.
  - **Cloud Backups (Platform Owner):** Multi-provider backup targets (`cloudflare_r2`, `aws_s3`, `gcs`, `backblaze_b2`, `custom_s3`) using AES-256-GCM AAD credentials, SSRF guards, zero-shell `spawn('pg_dump', ..., { shell: false })` (`postgresql17-client` in `backend-node/Dockerfile`), optional Storage `.tar.gz` archiving, `409` overlap locking, retention pruning, and scheduled runs.

---

## Local Development Quickstart

- **Requirements:** Python `3.11`–`3.13` (required for `onnxruntime` / `rapidocr` / optional `paddlepaddle` wheels), Node.js `22+`, Docker (for local Supabase on ports `54421` / `54422`).
- **Bootstrap & Run:**
  1. Copy `.env.example`, `backend-node/env.example`, and `service-rag-python/env.example` to their `.env` counterparts.
  2. Start local Supabase and apply migrations (`001`–`007`) via `./start.sh --supabase` or `npx --no-install supabase db reset`.
  3. Launch all services with `./start.sh` (Frontend `:3000`, Express Gateway `:4000`, Python RAG API `:8000` with `uvicorn --workers 1`).
- **Production Stack:** See `docker-compose.prod.yml`, `deploy/Caddyfile`, `service-rag-python/Dockerfile` (`--build-arg OCR_BACKEND=onnx|paddle|both`), and `backend-node/Dockerfile`.
