# Layer Checklists

Use one section per layer during Phase 3. For each item, mark pass, finding, or not applicable, and attach evidence. Items marked (measure) need a number, not just a code read.

## 1. Database and Queries (PostgreSQL 17, pgvector, Supabase)

Schema and indexes
- Every foreign key column and every column used in `WHERE`, `JOIN`, `ORDER BY` of a hot query has a suitable index. Check with `pg_stat_user_indexes` for unused indexes (`idx_scan = 0`) that only cost write speed.
- Composite index column order matches the query (equality columns first, then range or sort). Consider partial indexes (for example `WHERE status = 'pending'` on `ingestion_jobs`) and covering indexes (`INCLUDE`).
- Multi-tenant tables lead their indexes with `workspace_id` where queries filter by workspace.
- Vector columns: an ANN index exists (HNSW preferred for recall and query speed, IVFFlat for faster build and lower memory); the operator class (`vector_cosine_ops`, `vector_l2_ops`, `vector_ip_ops`) matches the operator used in queries; the embedding dimension matches the model. Tune `m` and `ef_construction` at build, and `hnsw.ef_search` or `ivfflat.probes` at query time, against a recall and latency measurement. (measure)
- Hybrid search (`004_hybrid_search_rpc.sql`): full-text column has a GIN index on a stored `tsvector`, not a per-row `to_tsvector()` expression without an index. Check how the vector and text results are fused and how many candidates each side fetches.
- Right data types (`uuid`, `timestamptz`, `integer` vs `bigint`, `jsonb` vs `json`); large JSONB or text columns are not fetched needlessly (TOAST cost).

Queries
- Run `EXPLAIN (ANALYZE, BUFFERS)` on each hot query. Look for sequential scans on big tables, large row estimate mismatches (stale statistics, run `ANALYZE`), sorts spilling to disk, nested loops over big sets, and high `shared read` versus `shared hit`. (measure)
- Top queries from `pg_stat_statements` by `total_exec_time`, `mean_exec_time`, and `calls`; check for N+1 patterns (very high `calls` with tiny time). (measure)
- Batch writes: chunk and embedding inserts use one multi-row statement or `execute_values`, inside one transaction, not row by row.
- Pagination uses keyset (seek) pagination for large lists instead of large `OFFSET`.
- No `SELECT *` on wide tables; no unbounded result sets; `LIMIT` on every list and search query.
- Aggregations for analytics dashboards are not recomputed from raw rows per request; consider summary tables or materialized views with refresh policy.
- Functions and RPCs are marked `STABLE` or `IMMUTABLE` when valid, and avoid per-row function calls in hot filters.

RLS and security cost
- Policies use `(select auth.uid())` instead of bare `auth.uid()` so the planner evaluates it once. Policy predicates use indexed columns. Avoid policies that join through several tables per row; consider a helper function marked `STABLE` and `SECURITY DEFINER` with a fixed `search_path`.
- Never remove or bypass RLS for speed. Verify policy changes with the Node tests `phase1-workspaces-and-rls` and `phase2-kbs-models-documents`.

Operations
- Autovacuum keeps up on high-churn tables (`ingestion_jobs`, chat messages, usage logs). Check `n_dead_tup`, `last_autovacuum`, table and index bloat. Set per-table autovacuum thresholds where needed.
- Connection management: total of `DB_POOL_MAX` across processes stays well below PostgreSQL `max_connections`; use the Supabase pooler (Supavisor, transaction mode) for many short-lived clients and be aware transaction mode breaks session features such as prepared statements and advisory locks.
- Idle-in-transaction sessions and long transactions are bounded (`idle_in_transaction_session_timeout`, `statement_timeout` for the app role).
- Queue pattern: `FOR UPDATE SKIP LOCKED` job claim uses an index on the status and run-time columns; completed jobs are pruned or partitioned.
- Data retention: old chat history, logs, and job rows have a retention plan.

## 2. Python RAG Service (FastAPI, `service-rag-python/`)

Async correctness
- No blocking call inside `async def`: `psycopg2` calls go through `run_db` (`asyncio.to_thread`), file reads, PDF/OCR parsing, embedding `encode()`, and reranking are offloaded to a thread or process pool. Search for `requests`, `time.sleep`, sync file IO, and CPU loops in `async def`.
- The default thread pool is bounded or sized on purpose; `asyncio.to_thread` shares it, so a flood of blocking jobs can starve other work. Consider a dedicated bounded executor for embedding and parsing.
- CPU-bound work (OCR, large PDF parsing, tokenizing) does not run on the event loop; consider a process pool only if the profile shows the GIL is the limit (PyMuPDF and torch release the GIL for much of their work).
- Outbound HTTP uses one shared `httpx.AsyncClient` with `Limits`, explicit connect/read/write/pool timeouts, and bounded retries with jitter. No client created per request.
- Streaming (`routers/streams.py`, `services/stream_jobs.py`): tokens are yielded as produced, client disconnects cancel upstream generation, per-stream state is removed when the stream ends or errors, and stored job state has a TTL.

Memory management
- The embedding model, tokenizer, reranker, and NLI model load once (lifespan startup or lazy singleton with a lock), not per request, and not at import time (a clean-code rule). Check the number of loaded models versus container RAM; multiple local models multiply memory. (measure)
- Model cache directory is a persistent volume (`hf_cache`) so cold starts do not re-download.
- Inference runs under `torch.inference_mode()` or `torch.no_grad()`; batch size is bounded; large inputs are chunked; on CPU, `torch.set_num_threads` is set to match the container CPU quota to avoid oversubscription.
- Files and uploads are streamed or processed in bounded chunks; documents are not fully materialized as several copies (bytes, then str, then list of strings). Free large intermediates early; avoid holding parsed page images.
- Caches (`lru_cache`, dicts) have a `maxsize` or TTL and a key that cannot grow without bound per tenant. Per-request objects do not leak into module globals.
- Detect leaks with a soak test: repeat a hot flow for 30 minutes and track RSS and `tracemalloc` top allocations; growth that does not plateau is a finding. (measure)
- Large result payloads: `top_k` and chunk text sizes are capped; responses are not larger than the client uses.

Code efficiency
- Hot loops use comprehensions, built-ins, and `str.join`; avoid repeated regex compiles (compile once at module level), repeated `json.loads/dumps` of big objects, and repeated deep copies.
- Pydantic v2 models: use `model_validate` and `model_dump` efficiently; avoid re-validating already validated data in tight loops; use `TypeAdapter` cached at module level.
- Token counting (`tiktoken`) encoder is created once and reused.
- Algorithmic complexity: no accidental O(n^2) over chunks or candidates (nested loops, `list.index`, repeated `in list`); use sets and dicts for lookup.
- Context budgeting (`services/context_budgeter.py`) and prompt assembly avoid repeated tokenization of the same text.
- Retrieval pipeline stages: fetch only as many candidates as the reranker and context budget need; skip reranking and NLI when the query or settings do not require them; run independent stages (for example vector and keyword search) concurrently with `asyncio.gather`.

Runtime configuration
- Locked v1: `uvicorn --workers 1` plus bounded in-process ingestion worker. Within that, check event loop lag under load. Recommend, as a labeled future item, moving ingestion to a separate worker process or container when ingestion load harms chat latency.
- `uvloop` and `httptools` are used by uvicorn when installed (`uvicorn[standard]`); confirm.
- Response compression only where payloads are large and not already streamed.

## 3. Node Gateway (Express 5, `backend-node/`)

- No sync filesystem or crypto calls (`fs.readFileSync`, `crypto.pbkdf2Sync`, `JSON.parse` of huge bodies) in request handlers. Measure event loop delay under load with `monitorEventLoopDelay`; p99 above roughly 50 ms is a finding. (measure)
- Proxying to the Python service uses a shared keep-alive agent (axios with `http.Agent({ keepAlive: true, maxSockets })`) and timeouts. Streaming responses are piped (`stream.pipeline`) with backpressure handled and aborted on client disconnect (`AbortController`), not buffered.
- Uploads (`multer`): files stream to storage or disk, not memory (`memoryStorage` with big files is a finding); `limits` set for file size and count (`MAX_UPLOAD_FILES_PER_REQUEST`); temporary files in `uploads/` are always cleaned on success and on error.
- `pg` pool: `max`, `idleTimeoutMillis`, `connectionTimeoutMillis` set deliberately; clients released in `finally`; no per-request `new Pool` or `new Client`.
- Rate limiting (`rateLimitStore.js`): in-memory sliding window evicts expired keys, and its memory is bounded by key count; keep the Redis-ready interface.
- Auth middleware does not hit the database on every request when a short-lived verified cache is safe; API-key lookup uses an indexed hash column.
- Middleware order: cheap rejections (size limit, rate limit, auth failure) run before expensive work (body parsing of large payloads, DB queries).
- JSON body limit is set; compression middleware is used only where Caddy is not already compressing, never both.
- Graceful shutdown: close server, drain streams, end pools on `SIGTERM` (12-factor disposability).
- Memory: heap growth over a soak test; look for listeners added per request without removal, unbounded maps, and retained request objects. (measure)

## 4. Frontend (Next.js and React, `frontend/`)

- Run `npm run build` and read the route size table. Flag routes with large first-load JS (guideline: keep first-load JS per route under about 200 kB gzip) and shared chunks that are growing.
- Prefer React Server Components for data display; keep `"use client"` to leaf components that need interactivity. Move heavy client-only libraries (charts, markdown renderers, editors) behind `next/dynamic` with `ssr: false` where appropriate.
- Data fetching: no request waterfalls (parallelize with `Promise.all`), no duplicate fetches of the same data across components (dedupe via a cache layer or shared hook), no fetch on every keystroke without debounce, use pagination or virtualization for long lists (chat history, documents, chunks).
- Rendering: avoid re-render storms (context values created inline, unstable props); memoize expensive derived data with `useMemo` only where profiling shows it matters; avoid state that duplicates server data.
- Streaming chat UI: update state in batches (for example with `requestAnimationFrame` or a throttled buffer) instead of a re-render per token; large markdown re-parse per token is a common hotspot. (measure with React Profiler)
- Images and fonts: `next/image` with sizes, `next/font`, modern formats; no layout shift (CLS).
- Imports: use named imports from tree-shakeable packages; avoid importing whole icon or chart libraries; check for duplicate dependency versions in the bundle.
- Caching headers on static assets; correct `revalidate` or `cache` options on server fetches; avoid `force-dynamic` unless required.
- Core Web Vitals: LCP, INP, and CLS measured in Lighthouse and DevTools against the Phase 0 targets. (measure)
- Realtime or polling: polling intervals are justified, paused when the tab is hidden, and use backoff.

## 5. Inter-Service Connections and Module Boundaries

- Every outbound call has: a shared client or pool, a timeout (connect and total), a bounded retry with exponential backoff and jitter for idempotent calls only, and a circuit-breaking or fail-fast behavior for repeated provider failure.
- Timeout budget is consistent along the chain: browser or Caddy timeout is greater than Node timeout, which is greater than Python timeout, which is greater than provider timeout. Otherwise upstream layers abandon work that downstream layers keep doing.
- Keep-alive and connection reuse between Node and Python, and between Python and providers. Count open sockets under load.
- Payload size: no large base64 blobs in JSON between services; send IDs and fetch from Storage, or stream. Response bodies are paginated and trimmed to fields the caller uses.
- Chattiness: one user action should not trigger many sequential internal calls. Look for repeated permission or workspace lookups per request and batch or cache them for the request lifetime.
- Module coupling: orchestration depends on ports (`services/ports/`); verify that swapping an adapter does not change call counts or add hidden synchronous work. Contract tests in `tests/contracts/` are the guard.
- Service-to-service auth (`X-Internal-Service-Key`) comparison is constant-time and cheap.
- Embedding and LLM provider calls: batch embeddings per provider limits, honor `Retry-After`, cap concurrency per provider and per workspace to avoid 429 storms (existing Gemini retry backoff is the reference pattern).

## 6. Caching and Data Flow

- Identify read-heavy, rarely-changing data (embedding model catalog, workspace settings, decrypted provider config, KB metadata) and decide cache scope: per-request, per-process with TTL, or later Redis. In-process caches must be bounded and invalidated on write.
- Never cache across tenants without the tenant id in the key. Never cache decrypted secrets longer than needed, and never log them.
- Query-embedding cache: identical queries within a short TTL can reuse the vector (bounded LRU keyed by workspace, model, and normalized text).
- Idempotency and dedupe on ingestion: skip re-embedding unchanged documents (content hash) and unchanged chunks.
- HTTP caching: `ETag` or `Cache-Control` on static or slowly changing GET responses; avoid caching authenticated responses in shared caches.
- Invalidation strategy is written down for every cache added, otherwise do not add it.

## 7. Concurrency, Queues, and Backpressure

- Every queue, semaphore, and pool has a bound, and a defined behavior when full (reject with `429` or `503`, or wait with timeout), not unbounded growth.
- Ingestion worker concurrency (`INGESTION_MAX_CONCURRENT`) is sized against CPU, RAM (model plus document), and DB pool; measure chat latency while ingestion runs. (measure)
- Per-workspace fairness: one workspace uploading many files must not starve others (per-workspace concurrency cap or round-robin claim).
- Job claims use `SKIP LOCKED`; stuck-job recovery (lease timeout, retry count, dead-letter state) exists and is bounded.
- Cancellation propagates: client disconnect or job cancel stops downstream work.
- Rate limits and quotas protect expensive endpoints (chat, ingest, retrieve) per API key and per workspace.

## 8. Build, Container, and Deployment

- Dockerfiles: multi-stage builds, pinned slim or alpine base where compatible (note: `torch` and `sentence-transformers` need glibc; prefer `python:*-slim`, not alpine), dependency install layers before source copy for cache hits, `--no-cache-dir` for pip, CPU-only torch wheel when `EMBEDDING_DEVICE=cpu` (large size win), non-root user, `HEALTHCHECK`, `.dockerignore` excluding `node_modules`, `.venv`, `.next`, `.git`, tests data, and uploads. (measure image size with `docker image ls`)
- Node image: `npm ci --omit=dev` for the runtime stage; frontend uses Next.js `output: "standalone"` to shrink the runtime image.
- Resource limits and reservations (`deploy.resources` or `mem_limit`, `cpus`) set per service in `docker-compose.prod.yml` so one service cannot starve the others; PostgreSQL and Python get the most memory.
- Startup: model warmup at boot so the first request is not slow; readiness checks wait for the model and DB pool; `depends_on` with health conditions (already used).
- Caddy: HTTP/2 and HTTP/3, compression (`encode zstd gzip`) for text responses, long-lived cache headers for hashed static assets, streaming endpoints not buffered (`flush_interval -1` for SSE routes), sensible timeouts.
- Log volume: log level is not DEBUG in production; logs are structured and rate-bounded; no per-token logging.
- Build time: dependency caching, `npm ci`, avoiding rebuilding unchanged layers.

## 9. Observability and Capacity

- The four golden signals are available per service: latency (histograms, not only averages), traffic, errors, saturation (CPU, memory, event loop lag, pool wait, queue depth).
- Request timing is logged with a request id that flows Caddy -> Node -> Python so a slow request can be traced across layers; stage timings (embed, search, rerank, prompt build, first token, total) are recorded for chat.
- Slow-query logging (`log_min_duration_statement`) and `pg_stat_statements` enabled.
- Health endpoints are cheap and do not run heavy checks per call.
- Capacity note: from load tests, record the knee point (VUs or requests per second where p95 latency rises sharply), the first saturated resource, and the headroom. Put the result in the report so future changes can be compared.
- Add or extend a repeatable benchmark (k6 scenario, pytest benchmark script, or query plan check) for each fixed hot path so regressions are caught.

## 10. Dependencies and Supply Chain Weight

- List heavy dependencies and check each is needed at runtime: `torch`, `sentence-transformers`, `pytesseract`, `pymupdf`, `pytest` (should not be in the runtime image requirements; move test dependencies to a dev requirements file).
- Pin or bound versions so builds are reproducible and an upgrade cannot silently regress performance; note available upgrades that carry known performance gains (run `npm outdated`, `pip list --outdated`) and weigh them against risk.
- Remove unused packages (`npm ls`, import graph check), duplicates, and polyfills not needed by the target browsers.
- Native or optional accelerators (`uvloop`, `orjson`, ONNX Runtime or quantized models for CPU embedding) are candidates only when profiling shows the relevant stage dominates; record as planned work, not a quick win.
