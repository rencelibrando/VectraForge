---
name: security-practices-and-audit
description: >-
  Security engineering practices and audit procedure for VectraForge, aligned
  with industry standards (OWASP Top 10, OWASP ASVS, OWASP API Security Top 10,
  OWASP Top 10 for LLM Applications, NIST SSDF, CWE Top 25). Use this skill
  when writing or reviewing authentication, authorization, multi-tenant data
  access, RLS policies, file upload and parsing, secret handling, outbound HTTP,
  LLM prompt assembly, dependencies, or deployment config, and when asked to
  audit or harden the codebase.
---

# Security Practices and Audit

Apply these practices to every change and run the audit procedure when asked to review security or before a release. Standards referenced: OWASP Top 10 (2021), OWASP ASVS 4.x, OWASP API Security Top 10 (2023), OWASP Top 10 for LLM Applications, NIST SSDF (SP 800-218), CWE Top 25.

## 1. Project Security Invariants (never regress)

These come from the root `AGENTS.md` and are non-negotiable:

1. The `documents` Storage bucket stays private (`public: false`).
2. Never reintroduce `supabaseAdmin` fallbacks that bypass RLS. Use the caller's user-scoped client.
3. Every Python route except `/health` requires the `X-Internal-Service-Key` header, compared in constant time.
4. AES-256-GCM key encryption binds AAD to `workspace_id` and keeps the `v1:` key-version prefix.
5. Every user-supplied outbound URL (custom LLM or embedding endpoints) passes the SSRF checks in `service-rag-python/services/ssrf.py`.
6. Local Supabase uses ports `54421` and `54422` only.

## 2. Secure Coding Practices (by OWASP category)

### Access control (A01, API1, API3, API5)
- Deny by default. Every route declares its authentication and workspace-membership requirement explicitly.
- Authorize on the server for every object access (document, KB, session, model credential). Verify the object belongs to the caller's workspace, not just that the caller is logged in (prevents IDOR and BOLA).
- Enforce tenant isolation twice: in application code and in Postgres RLS policies. Every new table with tenant data gets RLS enabled plus policies, and a test proving cross-workspace denial.
- Return fields explicitly (response models); never serialize whole DB rows that may contain secrets.

### Cryptography and secrets (A02, A07)
- Secrets come only from environment variables or the secret store. Never commit `.env`, keys, tokens, or real credentials; only `env.example` files with placeholder values.
- Encrypt stored third-party credentials with the project crypto module (AES-256-GCM, unique random nonce per encryption, AAD bound to `workspace_id`). Do not invent new crypto.
- Compare secrets with constant-time functions (`hmac.compare_digest`, `crypto.timingSafeEqual`).
- Never log secrets, tokens, API keys, full prompts, or document contents. Redact in error messages.
- Signed preview tokens use HMAC with expiry and are single-purpose.

### Injection (A03, LLM01)
- SQL: parameterized queries only. Never build SQL with string formatting or concatenation, including for identifiers (use an allow-list).
- Never pass user input to a shell, `eval`, `exec`, `pickle.loads`, or unsafe YAML loaders.
- Prompt injection: treat retrieved document text and user input as untrusted data. Keep system instructions separate from retrieved context, delimit context clearly, never give the LLM direct access to secrets, tools, or write actions based on retrieved text, and validate any structured model output before acting on it.
- Sanitize or escape model output before rendering in the frontend (no raw `dangerouslySetInnerHTML` on model or document content).

### Insecure design and file handling (A04, A08)
- File uploads: enforce the allowed extension list from `AGENTS.md`, verify the content type by magic bytes rather than trusting the client header, enforce a size limit, generate server-side storage names, and never serve uploads from a public path.
- Parsers handle hostile files: set timeouts, page and size caps, and run extraction inside the bounded ingestion worker. Reject archive bombs and oversized images.
- Add rate limits and quotas to expensive endpoints (upload, embed, chat) through `BaseRateLimitStore`.

### Misconfiguration (A05, API8)
- CORS uses an explicit origin allow-list from config; no `*` with credentials.
- Set security headers on the gateway and frontend (`Content-Security-Policy`, `X-Content-Type-Options`, `Referrer-Policy`, `Strict-Transport-Security` in production).
- Disable debug modes and verbose stack traces outside local development. Error handlers return generic messages to clients.
- Containers run as non-root, with pinned base image versions.

### Vulnerable components and supply chain (A06, A08)
- Pin dependencies through lockfiles (`package-lock.json`, pinned `requirements.txt`). Prefer well-maintained packages; justify each new dependency.
- Avoid `trust_remote_code` for models unless gated by `ALLOW_TRUST_REMOTE_CODE_MODELS` and an allow-list.
- Do not add install scripts or fetch-and-execute patterns.

### Logging and monitoring (A09)
- Log security events (auth failures, authorization denials, rate-limit hits, SSRF blocks) with workspace and request IDs, without sensitive payloads.
- Logs never contain emoji or decorative separators (see `clean-code-standards`).

### SSRF (A10, API7)
- Resolve the hostname, then validate the resolved IP against private, loopback, link-local, and metadata ranges before connecting; re-validate on redirects or disable redirects. Allow only `http` and `https`.

### LLM-specific (OWASP LLM Top 10)
- Limit output size and context budget per request (unbounded consumption).
- Do not let the model decide authorization or tenant scope; scope retrieval by `workspace_id` in the query layer, not in the prompt.
- Do not expose system prompts, internal URLs, or other tenants' chunks in responses; citations only reference chunks returned for the caller's workspace.

## 3. Audit Procedure

Run these steps in order for a security review. Record findings in the report format below.

### Step 1: Scope and threat model
List entry points (HTTP routes, upload, SSE streams, ingestion jobs, webhooks), trust boundaries (browser to Node, Node to Python, Python to Postgres and providers), and assets (user documents, API credentials, embeddings, sessions). Use STRIDE per boundary.

### Step 2: Automated scans
Run what is available; install nothing globally without asking.

```bash
# Secrets in tracked files and history
git ls-files | grep -E "(^|/)\.env($|\.)" | grep -v example
git grep -nIE "(sk-[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{35}|BEGIN (RSA|EC|OPENSSH) PRIVATE KEY|service_role)" -- . ':!*.lock' ':!package-lock.json'

# Dependency vulnerabilities
(cd backend-node && npm audit --omit=dev)
(cd frontend && npm audit --omit=dev)
(cd service-rag-python && .venv/bin/python -m pip_audit -r requirements.txt)

# Python static security analysis (if bandit is installed)
(cd service-rag-python && .venv/bin/python -m bandit -r . -x ./.venv,./tests -q)
```

### Step 3: Targeted pattern review
Grep for risky patterns and inspect each hit in context:

```bash
# Unprotected routes and missing auth
grep -rn "router\.\(get\|post\|put\|patch\|delete\)" backend-node/src | head -100
grep -rn "@router\.\|@app\." service-rag-python --include=*.py --exclude-dir=.venv --exclude-dir=tests

# SQL built by string formatting
grep -rnE "(execute|query)\(\s*f[\"']|(execute|query)\(.*(\+|%|\.format)" service-rag-python backend-node/src --include=*.py --include=*.js --exclude-dir=.venv

# Dangerous sinks
grep -rnE "\b(eval|exec|pickle\.loads|os\.system|shell=True|child_process|dangerouslySetInnerHTML|yaml\.load\()" . \
  --include=*.py --include=*.js --include=*.ts --include=*.tsx \
  --exclude-dir=node_modules --exclude-dir=.venv --exclude-dir=.next

# RLS bypass and public bucket regressions
grep -rn "supabaseAdmin" backend-node/src
grep -rn "public: true\|public = true" backend-node/src supabase/config.toml

# Wildcard CORS and hardcoded hosts
grep -rnE "allow_origins=\[\"\*\"\]|origin: ['\"]\*['\"]|https?://[a-z0-9.-]+\.(com|io|net)" service-rag-python backend-node/src --include=*.py --include=*.js --exclude-dir=.venv
```

### Step 4: Control verification (tests)
Confirm with executable tests, not by reading:

1. Unauthenticated request to a protected Python route returns `401` or `403`; `/health` returns `200`.
2. User A cannot read, update, or delete user B's workspace objects through the API or through direct Postgres with RLS.
3. Upload of a disallowed type, a spoofed content type, and an oversized file are all rejected.
4. A custom endpoint pointing at `127.0.0.1`, `169.254.169.254`, or a private range is rejected.
5. Crypto round trip works between Node and Python, and decryption with a different `workspace_id` fails.
6. Rate limit triggers after the configured threshold.

Add any missing test as part of the audit fix.

### Step 5: Configuration and deployment review
Check `.gitignore` covers `.env` files, `supabase/config.toml` for auth settings, Dockerfiles for non-root users, `start.sh` and `scripts/` for hardcoded secrets, and that production env values differ from `env.example` defaults.

### Step 6: Report
Produce a findings table. Rate severity using CVSS-style levels, with the standard reference:

| ID | Severity | Location | Standard reference | Finding | Evidence | Recommended fix |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| SEC-001 | High | `path/file.py:42` | OWASP A01, CWE-639 | Short description | Command output or request and response | Concrete remediation |

Severity guide: Critical (remote exploit or cross-tenant data exposure), High (auth bypass, secret exposure, injection), Medium (missing hardening with limited exploitability), Low (defense in depth), Info (observation).

Fix Critical and High findings in the same session when in scope, add a regression test for each, then re-run the relevant rows of the `verification-and-testing` matrix. Never include real secret values in the report; show only the file and a redacted prefix.

## 4. Quick Audit for Every Change

Before finishing any code change, answer these briefly:

1. Does it add or change a route? Is auth, workspace authorization, input validation, and rate limiting in place?
2. Does it add a table or column? Is RLS enabled and tested?
3. Does it touch user input reaching SQL, shell, file paths, URLs, HTML, or prompts? Is it parameterized, validated, or escaped?
4. Does it add a config value or secret? Is it in `env.example` with a placeholder only?
5. Does it add a dependency? Is it pinned, maintained, and needed?
6. Does it log anything sensitive?

Any "no" or "unsure" is a finding to resolve before finishing.
