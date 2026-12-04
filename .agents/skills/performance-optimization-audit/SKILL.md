---
name: performance-optimization-audit
description: >-
  End-to-end performance and optimization audit workflow for VectraForge. Use
  this skill when asked to optimize, profile, tune, speed up, reduce memory or
  cost, review latency, review database queries, or audit how the frontend,
  Node gateway, Python RAG service, Supabase/PostgreSQL/pgvector, and Docker
  deployment work together. Walks every layer (code, memory, database, network
  and module connections, caching, concurrency, build and deploy) against
  industry standards, ranks findings by measured impact, and produces an
  evidence-backed report before any change is made.
---

# Performance Optimization Audit

The goal is to find real, measured improvements across the whole system and rank them, not to guess at micro-optimizations. Follow the phases in order. Never change code on a hunch: every finding needs evidence (a measurement, a query plan, a profile, or a documented standard that the code clearly violates).

This skill complements the others: `rag-design-principles` (architecture), `security-practices-and-audit` (security), `verification-and-testing` (final gate), and `clean-code-standards` (style). An optimization must not break any of them.

Detailed per-layer checklists live in [references/layer-checklists.md](references/layer-checklists.md). Report and measurement templates live in [references/report-template.md](references/report-template.md). Read the checklist for each layer you audit.

## Ground Rules

1. **Measure first, change second.** Take a baseline before any edit and re-measure after. An optimization without a before and after number is not done.
2. **Audit is read-only by default.** Phases 1 to 5 produce a report. Only apply fixes (Phase 6) for findings the user approves, or when the user explicitly asked you to optimize and apply.
3. **Optimize the bottleneck.** Profile to find where time and memory actually go (Amdahl's law). Ignore code that is not on a hot path or a large-data path.
4. **Correctness and security win ties.** Never trade away tenant isolation, RLS, auth checks, SSRF checks, encryption, or contract validation for speed.
5. **Respect the locked v1 decisions** in the root `AGENTS.md`: single-node runtime, `uvicorn --workers 1`, bounded ingestion worker (`INGESTION_MAX_CONCURRENT=2`), local Supabase ports `54421` and `54422`, private `documents` bucket, `X-Internal-Service-Key` on Python routes. Propose changes to these as separate, clearly labeled recommendations, never as silent edits.
6. **Prefer simple fixes** (index, batch, cache, limit, stream) before architectural changes. Keep Redis-ready seams (`BaseRateLimitStore`, `BaseStreamJobStore`) instead of adding Redis in v1.
7. **No emoji and no banner separator lines** in code, comments, or reports (see `clean-code-standards`).

## Phase 0: Scope and Goals

1. Confirm scope with the user if unclear: whole system, one layer, or one user flow (for example chat streaming, document ingestion, retrieval).
2. Fix the target metrics before measuring. Default targets unless the user gives others:

| Metric | Default target |
| :--- | :--- |
| API p95 latency, non-LLM endpoints | under 300 ms |
| Retrieval (embed + vector/hybrid search) p95 | under 500 ms |
| Chat time to first token (excluding provider latency) | under 1.5 s |
| Error rate under load | under 1 percent |
| Frontend LCP / INP / CLS (Core Web Vitals, 75th percentile) | 2.5 s / 200 ms / 0.1 |
| Python service steady-state memory | no unbounded growth over a 30 minute soak |

3. Record the environment (CPU count, RAM, whether GPU, `EMBEDDING_DEVICE`, dataset size, number of chunks) because results depend on it.

## Phase 1: Map the System

Build a short map before diving in. Read, do not guess:

1. Request path: browser -> Caddy -> frontend / Node gateway (`backend-node/`) -> Python RAG API (`service-rag-python/`) -> Supabase PostgreSQL + pgvector and Storage -> LLM and embedding providers.
2. Hot paths to trace end to end: chat and streaming (`routers/chat.py`, `routers/streams.py`, `services/stream_jobs.py`), retrieval (`routers/retrieve.py`, `services/adapters/pgvector_store.py`, rerankers), ingestion (`routers/ingest.py`, `services/ingestion_worker.py`, parsers, chunkers, embedders), auth and rate limiting (`backend-node/src/middleware`, `services/rateLimitStore.js`).
3. List every module-to-module and service-to-service connection: HTTP clients, connection pools, timeouts, retries, and what is sync versus async.
4. Note the resource budget: container limits in `docker-compose.prod.yml`, `DB_POOL_MIN` / `DB_POOL_MAX`, worker counts, embedding model size.

## Phase 2: Baseline Measurement

Collect numbers before judging. Use the tool that exists; if a tool is missing, say so in the report and use the fallback.

| Layer | Primary tool | Fallback |
| :--- | :--- | :--- |
| HTTP load and latency | `k6` (installed). Adapt `scripts/k6-stress-test.js`; its workload names are legacy and must be matched to current VectraForge routes first | `scripts/node-stress-test.mjs` |
| Python CPU | `py-spy top` / `py-spy record` (install on demand) | stdlib `cProfile` and `pstats` |
| Python memory | stdlib `tracemalloc`, `resource.getrusage`, `memray` if installed | RSS sampling with `ps -o rss` |
| Node CPU and heap | `node --cpu-prof`, `node --heap-prof`, `node --inspect` | `process.memoryUsage()` sampling |
| Event loop | `perf_hooks.monitorEventLoopDelay` | log slow handler timings |
| PostgreSQL | `pg_stat_statements`, `EXPLAIN (ANALYZE, BUFFERS)`, `pg_stat_user_tables`, `pg_stat_user_indexes`, `pg_locks` | `psql \timing` |
| Frontend | `npm run build` output (route sizes), Lighthouse, Chrome DevTools Performance panel via the browser subagent | bundle analyzer if added |
| Containers | `docker stats`, `docker image ls`, `docker history <image>` | `scripts/system_monitor.sh` |

Always use the connection string from config (`POSTGRES_DB_URL`), never a hardcoded one. Local Supabase PostgreSQL is on port `54422`.

Capture at least: p50 / p95 / p99 latency per hot endpoint, throughput, error rate, CPU and RSS per service, DB pool usage, slow query list (top 10 by total time and by mean time), and image sizes. Run each load test three times and use the median; discard the first warm-up run (model load, cold caches).

## Phase 3: Layer-by-Layer Audit

Work through every layer using [references/layer-checklists.md](references/layer-checklists.md). The layers, in order:

1. Database and queries (PostgreSQL, pgvector, RLS cost, migrations)
2. Python RAG service: code, async correctness, memory, model management
3. Node gateway: event loop, streaming, uploads, rate limiting
4. Frontend (Next.js and React): bundle, rendering, data fetching
5. Inter-service connections: pools, timeouts, retries, keep-alive, payload size
6. Caching and data flow
7. Concurrency, queues, and backpressure
8. Build, container, and deployment
9. Observability and capacity (so regressions are caught later)
10. Dependency and supply-chain weight

For each layer, record: what was checked, the evidence, and whether it is a finding, a pass, or not applicable. A layer with no findings still gets a one-line "checked, no action" entry so coverage is visible.

### Industry standards to cite

Tie findings to a recognized standard so the reasoning is auditable:

- Google SRE four golden signals (latency, traffic, errors, saturation), RED (rate, errors, duration) for services, USE (utilization, saturation, errors) for resources.
- Core Web Vitals (LCP, INP, CLS) and web.dev performance guidance for the frontend.
- The Twelve-Factor App (config, disposability, concurrency, logs as streams).
- PostgreSQL documentation on indexes, `EXPLAIN`, autovacuum, and connection management; pgvector documentation on HNSW and IVFFlat index tuning (`m`, `ef_construction`, `hnsw.ef_search`, `ivfflat.probes`).
- Node.js guides on not blocking the event loop and on streams backpressure.
- FastAPI and Starlette guidance: no blocking calls in `async def`, use `run_in_threadpool` or `asyncio.to_thread` for sync work.
- Docker best practices: multi-stage builds, slim bases, non-root user, layer ordering, `.dockerignore`, healthchecks, resource limits.
- OWASP API Security Top 10 item on unrestricted resource consumption (API4) for limits, pagination, and upload caps.

## Phase 4: Triage and Prioritize

Score every finding, then sort.

- **Impact** (1 to 5): effect on the target metrics, measured or estimated from the baseline.
- **Effort** (1 to 5): size of the change and test surface.
- **Risk** (low, medium, high): chance of behavior, security, or data change.
- **Confidence** (measured, derived, standard-only): how strong the evidence is.

Priority = impact divided by effort, lowered by high risk. Group into:

1. Quick wins (high impact, low effort, low risk): do first.
2. Planned work (high impact, higher effort): needs a design note.
3. Defer or reject (low impact or high risk): record the reason so it is not re-proposed.

Reject any "optimization" whose gain is within measurement noise.

## Phase 5: Report

Write the report using [references/report-template.md](references/report-template.md). Save it as an artifact, or under `docs/performance/` only if the user asks for it in the repo. The report must contain: scope and environment, baseline numbers, findings table sorted by priority, evidence for each, a recommended fix with expected gain, and a list of layers checked with no action. Do not paste long raw output; link or summarize.

Stop after the report and let the user choose which findings to apply, unless they already asked you to apply fixes.

## Phase 6: Apply Approved Fixes

For each approved finding, one at a time:

1. Write or update a test that protects current behavior (and a benchmark or query plan check where useful). Run it green first.
2. Make the smallest change that fixes the finding.
3. Re-measure with the same method and environment as the baseline. Keep the change only if the improvement is real and repeatable. If not, revert it and record the result.
4. Keep each optimization in its own focused change so it can be reverted independently.
5. For migrations (indexes, vacuum settings, function changes), add a new numbered file under `supabase/migrations/`, never edit an applied one. Use `CREATE INDEX CONCURRENTLY` only when the migration runner permits it, otherwise note the lock cost in the report. Run `npx supabase db reset` on ports `54421` and `54422`.
6. Update config through environment variables and the matching `env.example`, never hardcode.

## Phase 7: Verify and Hand Off

1. Run the `verification-and-testing` skill: the matrix rows for every area touched, the behavioral smoke test, and the final gate.
2. Run the `security-practices-and-audit` quick audit on the diff. Confirm no isolation, auth, or SSRF check was weakened.
3. Run the `clean-code-standards` self-check greps on touched files.
4. Update `docs/rag-platform-plan/IMPLEMENTATION_TRACKER.md` per the root `AGENTS.md` rule, with the before and after numbers in the change log row.
5. End with the final report: findings applied, measured before and after for each, findings deferred, and anything not verified and why.

## Common Anti-Patterns to Look For First

These are the most frequent high-impact issues in a FastAPI plus Node plus Postgres RAG stack. Check them early.

- Blocking sync calls (`psycopg2`, file IO, CPU-bound parsing, embedding) running directly on the asyncio event loop or the Node event loop.
- N+1 queries and per-row round trips where one batched statement works (use `executemany`, `execute_values`, or a single `INSERT ... SELECT`).
- Missing or unused indexes on foreign keys, `workspace_id`, and filter columns; sequential scans on large tables; vector search without an ANN index, or with an index whose operator class does not match the query operator.
- RLS policies that call per-row subqueries or non-`STABLE` functions; wrap `auth.uid()` in `(select auth.uid())` so it is evaluated once per statement.
- `SELECT *` and large text or embedding columns fetched when not needed; unbounded result sets without `LIMIT` or pagination.
- Embedding model or tokenizer loaded per request or at import time instead of once at startup and shared; repeated model loads in tests.
- Unbounded in-memory structures: whole files read into memory instead of streamed, unbounded caches, per-stream state never cleaned, rate-limit maps that never evict.
- New HTTP client or DB connection created per request instead of a shared pool with keep-alive, timeouts, and bounded retries.
- Streaming responses that buffer the entire body, or ignore client disconnects and keep generating tokens.
- Retrieval over-fetching (`top_k` far above what the context budget can use) and rerankers run over too many candidates.
- Frontend: large client bundles, heavy libraries imported on first paint, client components where server components work, no memoization on large lists, waterfall data fetching, unoptimized images.
- Container images that include build tools, dev dependencies, or the whole repo; missing `.dockerignore`; GPU `torch` installed when `EMBEDDING_DEVICE=cpu`.
- No timeout, no max body size, no pagination cap: also a resource-exhaustion risk (OWASP API4).
