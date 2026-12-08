# VectraForge Repository Agent Rules

## 1. Automatic Implementation Tracker Updates (MANDATORY)

Whenever you make **any** code, database migration, configuration, deployment, or blueprint change in this repository, you **MUST** update [`docs/rag-platform-plan/IMPLEMENTATION_TRACKER.md`](./docs/rag-platform-plan/IMPLEMENTATION_TRACKER.md) before finishing your turn:

1. Mark completed tasks (`- [x] **P# -##**`) or note partial progress inline if a task spans multiple turns.
2. Recalculate the `Tasks Done`, `Progress`, and `Status` columns in **Section 1 (Phase Progress Overview)** and update `Last Updated` and `Current Active Phase`.
3. Prepend a new row to **Section 3 (Automated Change Log)** with the date (`YYYY-MM-DD`), Phase/Task IDs, concise summary, files touched, and exact verification run (tests, type-check, curl, `supabase db reset`, etc.).

Never leave `IMPLEMENTATION_TRACKER.md` out of sync with the codebase.

---

## 2. Architecture & Anti-Decay Standards

Follow the global **`rag-architecture-principles`** skill on all backend and RAG work:
- **DIP & Hexagonal Ports/Adapters:** Orchestration layers depend only on abstract ports (`services/ports/`), never concrete SDKs (`psycopg2`, `pgvector`, OpenAI, PyMuPDF).
- **Strategy, Factory/Registry & Pipeline Patterns:** Register new parsers, chunkers, rerankers, LLM providers, and pipeline stages via registries/factories without modifying core routers or streaming loops.
- **Strict Data Contracts & Contract Tests:** Pass typed Pydantic v2 models (`schemas/contracts.py`) and TypeScript interfaces (`frontend/types/rag-contracts.ts`) across boundaries, and run shared adapter contract tests (`tests/contracts/`).
- **12-Factor Config:** Zero hardcoded URLs, binary paths, or credentials.

---

## 3. Locked v1 Platform Decisions

- **Local Supabase Ports:** Always use offset ports **`54421`** (API/Storage) and **`54422`** (PostgreSQL 17) matching `supabase/config.toml`.
- **Single-Node v1 Runtime:** Pin Python API to `uvicorn --workers 1` with the bounded in-process asyncio ingestion worker (`ENABLE_INGESTION_WORKER=true`, `INGESTION_MAX_CONCURRENT=2`, PG `ingestion_jobs` with `FOR UPDATE SKIP LOCKED`). Keep `BaseRateLimitStore` and `BaseStreamJobStore` Redis-ready for v2.
- **Embeddings Hardware:** Support `EMBEDDING_DEVICE` env override (`cpu` default, `auto`, `cuda`).
- **Document Formats:** Support `.pdf`, `.docx`, `.txt`, `.md`, `.csv`, `.xlsx`, `.pptx`, `.html`, `.json`, `.png`, `.jpg`, `.jpeg`. Legacy binary `.doc` is explicitly unsupported in v1.
- **Security Invariants:** `documents` Storage bucket must stay **private** (`public: false`); never re-introduce `supabaseAdmin` RLS bypass fallbacks; protect all Python routes (except `/health`) with `X-Internal-Service-Key`; bind AES-256-GCM key encryption AAD to `workspace_id`; enforce SSRF checks on custom URLs.

---

## 4. Project Skills (MANDATORY)

Project skills live in `.agents/skills/`. Read and follow them for the matching work:

- **`clean-code-standards`:** all code, comments, config, and docs. No emoji anywhere, no banner separator lines (`=====`, `-----`, `#####`), natural naming, small focused functions.
- **`rag-design-principles`:** DIP, OCP, SoC, SRP, 12-Factor, Ports and Adapters, Strategy, Registry, Pipeline, event-driven ingestion, data contracts, contract tests, and declarative pipeline config.
- **`verification-and-testing`:** every session must run the multi-step verification matrix and the final gate before declaring a task finished, and report the exact commands run and their results.
- **`security-practices-and-audit`:** OWASP-aligned secure coding rules, the per-change quick audit, and the full audit procedure.
- **`performance-optimization-audit`:** measured, layer-by-layer optimization audit (code, memory, database queries, latency, service connections, frontend, containers) against industry standards. Use when asked to optimize, profile, or tune any part of the system.
