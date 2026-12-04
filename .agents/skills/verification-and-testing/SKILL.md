---
name: verification-and-testing
description: >-
  Multi-step verification and testing workflow that every agent session must
  complete before declaring a task finished in VectraForge. Use this skill at
  the start of any task that changes code, migrations, config, or UI, and again
  before finishing. Maps each kind of change (Python RAG service, Node gateway,
  Next.js frontend, Supabase migrations, contracts, config) to the exact tests
  and checks to run, and defines the final verification report.
---

# Verification and Testing Workflow

No task is finished until the code is shown to work. Follow the five stages below in every session. Never claim success from reading code alone; run the checks and report real results.

## Stage 1: Establish a Baseline (before editing)

1. Identify which areas the task touches (see the matrix in Stage 3).
2. Run the relevant existing tests first so you know what was already failing. Record pre-existing failures; do not hide them and do not fix unrelated ones without saying so.
3. Read the existing tests for the area so new tests follow the same style.

## Stage 2: Test-Backed Implementation (while editing)

1. For every new behavior or bug fix, add or update a test in the same change. For a bug fix, write the failing test first, confirm it fails, then fix.
2. New adapters (parsers, chunkers, embedders, vector stores, rerankers, LLM providers) must be added to the matching suite in `service-rag-python/tests/contracts/`.
3. Cover the happy path, at least one boundary or edge case, and at least one failure path (bad input, missing auth, missing config, upstream error).
4. Tests must be deterministic: no real network calls, no real provider keys, no dependence on wall-clock time or ordering. Use fakes at the port boundary.
5. Test names describe behavior (`rejects_request_without_service_key`), with no emoji or banner comments.

## Stage 3: Run the Verification Matrix (after editing)

Run every row that applies to files you changed. Run from the repository root unless noted.

| Area changed | Commands |
| :--- | :--- |
| Python service (`service-rag-python/`) | `cd service-rag-python && .venv/bin/python -m pytest -q` then `ruff check .` (`ruff` is not in the venv by default; use a system or `pip install ruff` copy if available, otherwise report it as skipped) |
| Python contracts or adapters | `cd service-rag-python && .venv/bin/python -m pytest tests/contracts -q` |
| Node gateway (`backend-node/`) | `cd backend-node && node --test test/*.test.js test/*.test.mjs` and `node --check index.js` |
| Frontend (`frontend/`) | `cd frontend && npm run type-check && npm run lint && node --test tests/*.test.mjs` |
| Contract change (Pydantic or TS interfaces) | Run the Python contract tests, the frontend `type-check`, and any Node tests that use the shape |
| Supabase migration or RLS | `npx supabase db reset` (local ports `54421` and `54422`), then re-run Node tests `phase1-workspaces-and-rls` and `phase2-kbs-models-documents` |
| Auth, crypto, key handling | Python `test_crypto_interop.py`, `test_phase0_security_and_contracts.py`, Node `phase0-security.test.js` |
| Ingestion pipeline | Python `test_ingestion_worker.py`, `test_document_extraction_gate.py`, and the parser and chunker contract suites |
| Env or config change | Update the matching `env.example`, then boot the affected service and hit its health endpoint |
| Documentation or skill only | Run the self-check greps in the `clean-code-standards` skill |

If a command does not exist or the environment lacks a dependency, say so explicitly in the report. Do not substitute silence for a skipped check.

### Known baseline (recorded 2026-12-03)

Compare your results against this baseline so pre-existing failures are not mistaken for regressions. Update this section when you fix them.

- Node `backend-node/test`: 19 passed, 0 failed. Frontend `tests/`: 10 passed, 0 failed.
- Python: three test files fail at collection because they import removed modules (`core.article_parser`, `eval_ragas`): `test_citation_alignment.py`, `test_eval_ragas_metrics.py`, `test_memory_and_citation_integrity.py`. With those ignored, 88 pass and 12 fail in legacy tests (for example `test_document_extraction_gate.py`, `test_nli_hybrid_gemma_analysis.py`, `test_translator.py`).
- Banner-style separator comments exist in older files. Clean them only in files you are already editing.

## Stage 4: Behavioral Smoke Test

Unit tests passing is necessary but not sufficient for user-facing or integration changes. Also do one real end-to-end exercise of the changed path:

1. Start only the services needed (Python `:8000`, Node `:4000`, frontend `:3000`, Supabase `:54421`/`:54422`).
2. Exercise the feature with a real request (`curl` for APIs, the browser subagent for UI flows).
3. Confirm the negative case too: an unauthenticated call returns `401` or `403`, a cross-workspace access is denied, invalid input returns a clear `4xx`.
4. Check service logs for new errors or stack traces.
5. Stop any background processes you started.

## Stage 5: Final Gate (before finishing the turn)

All of the following must be true:

1. Every applicable command in Stage 3 was run after your last edit, and passes (or failures are pre-existing, documented, and unrelated).
2. The `clean-code-standards` self-check greps print nothing for files you touched.
3. The `security-practices-and-audit` quick audit shows no new findings for the change.
4. `docs/rag-platform-plan/IMPLEMENTATION_TRACKER.md` is updated per the root `AGENTS.md` rule (task checkboxes, Section 1 counts and status, Section 3 changelog row with the exact verification run).
5. `git status` contains only intended files; no stray scratch files, logs, `.env` secrets, or build output.

## Final Report Format

End the session with a short plain-text report:

- What changed (files and behavior).
- Verification run: each command and its result (for example `pytest: 112 passed`).
- Anything not verified and why.
- Known pre-existing failures, if any.

If any gate fails, fix and re-run the whole affected matrix row rather than only the failing test. If it cannot be fixed within the task, report it as unfinished instead of declaring completion.

## Failure Handling

- Flaky test: run it three times to confirm, then fix the cause (shared state, ordering, timing). Do not add blind retries or skip markers.
- Never weaken, delete, or skip a test to make it pass unless the tested behavior was intentionally removed, and say so in the report.
- Never mock the thing under test. Mock only external boundaries.
