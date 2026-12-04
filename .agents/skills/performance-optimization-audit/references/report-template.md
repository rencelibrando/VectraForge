# Performance Audit Report Template

Copy this structure for the Phase 5 report. Keep it short, factual, and free of emoji and banner lines.

## Title and Metadata

- Date, commit hash (`git rev-parse --short HEAD`), and author.
- Scope: whole system, or the layers and flows audited.
- Environment: CPU, RAM, OS, `EMBEDDING_DEVICE`, dataset size (documents, chunks), service versions.
- Targets used (from Phase 0).

## Executive Summary

Three to six lines: the biggest bottleneck found, the top quick wins, the expected combined gain, and the biggest risk.

## Baseline Measurements

| Flow or endpoint | p50 | p95 | p99 | Throughput | Error rate | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |

| Service | CPU (avg / peak) | RSS (start / end of soak) | Pool usage | Saturation signal |
| :--- | :--- | :--- | :--- | :--- |

Also include: top slow queries (query shape, calls, mean time, total time), image sizes, and frontend route sizes and Web Vitals.

## Findings

Sorted by priority. One row per finding, followed by a short detail block for each.

| ID | Layer | Finding | Impact (1-5) | Effort (1-5) | Risk | Confidence | Priority |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| PERF-01 | Database | Example: missing index on `chunks(workspace_id, kb_id)` causes sequential scan | 5 | 1 | low | measured | quick win |

Detail block per finding:

- Evidence: the measurement, query plan excerpt, profile frame, or standard cited, with file and line links.
- Cause: why it is slow or heavy.
- Recommended fix: the smallest change that solves it.
- Expected gain: estimate with reasoning (for example "seq scan 180 ms to index scan under 5 ms").
- How to verify: the exact before and after measurement command.
- Side effects: write cost, memory cost, behavior change, security implications, migrations needed.

## Layers Checked With No Action

One line per layer or checklist section with no finding, so coverage is visible.

## Deferred or Rejected Items

Idea, reason it was deferred or rejected (within noise, high risk, v1 lock, needs Redis or multi-node), and the condition under which to revisit.

## Recommended Order of Work

Numbered list grouped into quick wins, planned work, and long-term items, each pointing to finding IDs.

## After Applying Fixes (Phase 6 and 7)

| Finding | Before | After | Method | Verified by |
| :--- | :--- | :--- | :--- | :--- |

Include the verification commands run and their results, and anything not verified with the reason.

## Measurement Snippets

Adapt these to the current environment. Use the connection string from configuration, not a hardcoded value.

Top queries by total time (requires `pg_stat_statements`):

```sql
select calls, round(total_exec_time::numeric, 1) as total_ms,
       round(mean_exec_time::numeric, 2) as mean_ms, left(query, 120) as query
from pg_stat_statements
order by total_exec_time desc
limit 10;
```

Unused indexes:

```sql
select relname as table_name, indexrelname as index_name, idx_scan, pg_size_pretty(pg_relation_size(indexrelid)) as size
from pg_stat_user_indexes
where idx_scan = 0
order by pg_relation_size(indexrelid) desc;
```

Tables with sequential scan pressure and dead tuples:

```sql
select relname, seq_scan, idx_scan, n_live_tup, n_dead_tup, last_autovacuum
from pg_stat_user_tables
order by seq_scan desc
limit 15;
```

Query plan for a hot query:

```sql
explain (analyze, buffers, verbose) select 1;
```

Python CPU profile of a running service (install `py-spy` on demand):

```bash
py-spy record -o profile.svg --pid "$(pgrep -f 'uvicorn main:app' | head -1)" --duration 60
```

Python memory growth inside a test or script:

```python
import tracemalloc
tracemalloc.start(10)
snapshot_before = tracemalloc.take_snapshot()
# run the flow under test several times
snapshot_after = tracemalloc.take_snapshot()
for stat in snapshot_after.compare_to(snapshot_before, "lineno")[:10]:
    print(stat)
```

Node event loop delay and heap sampling:

```bash
node --cpu-prof --heap-prof index.js
```

```js
import { monitorEventLoopDelay } from 'node:perf_hooks';
const histogram = monitorEventLoopDelay({ resolution: 20 });
histogram.enable();
setInterval(() => console.info({ p99Ms: histogram.percentile(99) / 1e6 }), 10000).unref();
```

Load test with `k6` against a configurable base URL:

```bash
k6 run -e VUS=50 -e DURATION=2m -e BACKEND_URL="$BACKEND_URL" scripts/k6-stress-test.js
```

Container and image footprint:

```bash
docker stats --no-stream
docker image ls
docker history --no-trunc <image> | head -20
```

Frontend route sizes:

```bash
cd frontend && npm run build
```

Remove any scratch output (profiles, heap dumps, k6 results) before finishing; they must not be committed.
