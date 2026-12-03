# VectraForge

**VectraForge** is a multi-tenant B2B Retrieval-Augmented Generation (RAG) and Knowledge Base platform built with **Next.js 16**, **Express 5**, **FastAPI**, and **PostgreSQL 17 / `pgvector` (Supabase)**.

It provides isolated workspaces with role-based access control (RBAC), multi-dimension vector indexing (`384`–`3072` dimensions), an extensible Hexagonal ingestion & retrieval architecture, durable PostgreSQL-backed background processing, and a workspace telemetry dashboard.

---

## Core Engineering Principles

- **Hexagonal Ports & Adapters:** High-level ingestion and retrieval logic depends only on abstract interfaces (`BaseVectorStore`, `BaseEmbedder`, `BaseDocumentParser`, `BaseChunker`, `BaseReranker`, `BaseLLMProvider`) in `service-rag-python/services/ports/`, with concrete plugins in `service-rag-python/services/adapters/`.
- **Strict Data Contracts:** Boundary payloads are validated with Pydantic v2 (`service-rag-python/schemas/contracts.py`) and mirrored in TypeScript (`frontend/types/rag-contracts.ts`).
- **Security by Default:**
  - Row-Level Security (RLS) across all 13 public tables plus composite foreign keys `(kb_id, workspace_id)` and `(document_id, kb_id, workspace_id)`.
  - `REVOKE SELECT (encrypted_api_key)` on `llm_connections` for `authenticated` and `anon` PostgREST roles.
  - Cross-language AES-256-GCM credential encryption bound to `workspace_id` AAD (`v1:` envelope format) across Node and Python.
  - Internal service authentication (`X-Internal-Service-Key`) protecting all Python RAG endpoints except `/health`.
  - Strictly private `documents` Supabase Storage bucket (`public: false`) with Bearer JWT or 60-second HMAC-signed preview tokens.
  - Hardened outbound SSRF guard (`services/ssrf.py`) with DNS resolution, IPv6-mapped IPv4 unwrapping, and metadata/private IP blocking.

---

## Implemented Capabilities

### 1. Multi-Tenant Workspaces, Auth & RBAC
- Email/password authentication, OTP verification, password reset, and profile/avatar management via Supabase Auth.
- Automatic default workspace provisioning on user signup (`handle_new_user_bootstrap` DB trigger).
- Multi-workspace switching (`x-workspace-id` header + `WorkspaceProvider`) and team RBAC (`owner`, `admin`, `editor`, `viewer`) enforced in both PostgreSQL RLS and Express middleware (`requireWorkspaceRole`), with DB triggers preventing removal/demotion of the last workspace owner.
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
- `EmbeddingRouter` enforces `EMBEDDING_DEVICE` (`cpu` default, `auto`, `cuda`), per-model async loading locks, bounded LRU local model eviction, `ALLOW_TRUST_REMOTE_CODE_MODELS` safety gating, Matryoshka dimension slicing, provider-specific sub-batching with `Retry-After` backoff, and header-only Gemini `x-goog-api-key` auth.

### 4. Event-Driven Ingestion, Parsers & Chunkers
- **9 Structured `BaseDocumentParser` Adapters (`ParserRegistry`):**
  - `.pdf` (PyMuPDF + bounded Tesseract OCR fallback), `.docx` (document-order XML traversal preserving inline Markdown tables), `.txt` / `.md`, `.csv`, `.xlsx` (read-only per-sheet tables), `.pptx` (slides + speaker notes), `.html`, `.json`, and `.png` / `.jpg` / `.jpeg` (image OCR).
  - Legacy binary `.doc` is explicitly rejected (`400 UNSUPPORTED_DOC_FORMAT`) with guidance to convert to `.docx` or `.pdf`.
- **4 `tiktoken` (`cl100k_base`) Chunking Strategies (`ChunkerRegistry`):** `recursive` (default), `heading`, `sentence`, and `fixed_words`, preserving `page_number`, `section_heading`, `sheet_name`, `slide_number`, `row_range`, and custom document tags.
- **Durable Bounded Asyncio Worker (`IngestionWorker`):**
  - Polls `public.ingestion_jobs` via `FOR UPDATE SKIP LOCKED` (`INGESTION_MAX_CONCURRENT=2`), renews 5-minute leases every 60s, recovers expired leases after crashes, and retries transient failures up to 3 attempts.
  - Enforces hard ingestion guardrails (`MAX_CHUNKS_PER_DOCUMENT=2000`, `MAX_OCR_PAGES=50`, `MAX_EXTRACTED_CHARS=5,000,000`) and surfaces warnings in `kb_documents.metadata.warnings`.
- **Disk-Streamed Gateway Upload:** Uses disk-backed `multer` + streaming SHA-256 deduplication (`?replace=true` support) + `fs.openAsBlob` + `finally` temp cleanup.

### 5. Business Console & Workspace Analytics Dashboard
- **Workspace Command Center (`/dashboard`):** Global `Cmd+K` / `/` search across KBs, documents, and sessions; 3-step onboarding Quickstart; 5 workspace-scoped KPI cards; 4 quick-action cards; 4 Recharts telemetry panels (`7D`/`30D`/`All`, KB & traffic source filters) backed by `GET /api/analytics/overview`; and Recent Knowledge Bases & Ingestion/Session feeds.
- **Knowledge Bases (`/knowledge-bases` & `/knowledge-bases/[kbId]`):** Searchable KB cards, Create KB modal with interactive `EmbeddingModelPicker` and `max_tokens` warnings, drag-and-drop multi-file uploader with live progress polling, authenticated `DocumentPreview`, paginated Chunk Inspector, Retrieval/Generation settings, and zero-downtime Re-Index wizard.
- **Workspace & Account Settings (`/settings`):** Profile & password security plus Workspace Profile, AI Defaults, and Team Member RBAC management.
