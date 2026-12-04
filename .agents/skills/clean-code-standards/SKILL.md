---
name: clean-code-standards
description: >-
  Clean code and writing-style standards for the VectraForge codebase. Use this
  skill whenever writing, editing, refactoring, or reviewing any code, comment,
  docstring, config, SQL migration, shell script, or Markdown file in this
  repository. Enforces no emoji, no banner-style separator lines, natural
  naming, small focused functions, and consistent formatting across Python,
  Node.js, and TypeScript.
---

# Clean Code Standards

These rules apply to every file in the repository (Python, JavaScript, TypeScript, SQL, shell, YAML, TOML, Markdown). The goal is code that reads naturally and stays easy to change.

## 1. Hard Rules (never break)

1. **No emoji or pictographic symbols** anywhere in the codebase: source, comments, docstrings, log messages, error strings, test names, UI copy, commit-style notes, Markdown docs. Use plain words instead ("warning:", "done", "failed").
2. **No banner or separator lines.** Do not write lines made of repeated characters such as `=====`, `-----`, `#####`, `*****`, `~~~~~`, or `/////` to divide sections of code, comments, logs, or scripts.
   - Wrong: `# ==================== Helpers ====================`
   - Right: `# Helpers` (or nothing, if the module structure already makes it obvious)
   - To separate sections, use blank lines, small modules, or a short plain comment.
   - Exceptions: Markdown horizontal rules (`---`) between major document sections and table header rows (`| :--- |`) are allowed. YAML front matter delimiters are required syntax.
3. **No dead code.** Delete commented-out code, unused imports, unused variables, and unreachable branches. Version control keeps history.
4. **No hardcoded URLs, ports, binary paths, or credentials.** Read them from configuration (see the `security-practices-and-audit` skill and the 12-factor rule in `rag-design-principles`).

## 2. Naming

- Names describe intent, not implementation: `retrieve_candidate_chunks`, not `do_search2`.
- Functions are verbs, classes are nouns, booleans read as questions (`is_ready`, `has_permission`).
- Avoid abbreviations unless they are universal in the domain (`kb`, `id`, `url`, `llm`).
- Match the language convention: `snake_case` in Python, `camelCase` in JS/TS values, `PascalCase` for classes, components, and types, `UPPER_SNAKE_CASE` for constants and environment variables.
- One concept, one word. Do not mix `workspace`, `tenant`, and `org` for the same thing; use `workspace`.

## 3. Functions and Modules

- A function does one thing and fits on one screen (aim for 40 lines or fewer, 3 parameters or fewer). Past that, group parameters into a typed model or split the function.
- Prefer early returns and guard clauses over deep nesting (max 3 levels).
- Keep route handlers thin: parse and validate input, call a service, shape the response. Business logic lives in services, never in handlers.
- Prefer pure functions and explicit inputs over module-level mutable state or hidden globals.
- No import-time side effects: no network calls, DDL, model loading, or file writes when a module is imported.
- A module has one reason to change. When a file grows past roughly 400 lines or mixes concerns, split it.

## 4. Comments and Docstrings

- Code should explain what; comments explain why (constraints, trade-offs, non-obvious decisions).
- Do not restate the code in a comment (`# increment i`).
- Public functions, classes, and ports get a short docstring or JSDoc stating purpose, inputs, outputs, and raised errors.
- Write comments as normal sentences. No decorative framing, no ASCII art, no emoji.
- Use `TODO(name): reason` only with a concrete reason; do not leave bare `TODO`.

## 5. Error Handling and Logging

- Fail loudly at boundaries, handle errors where you can act on them. Never swallow exceptions with a bare `except:` or an empty `catch {}`.
- Raise or throw specific error types with actionable messages. Do not leak internals (stack traces, SQL, secrets) to API clients.
- Use the project logger, not `print` or `console.log`, in committed code. Log messages are plain text, structured where possible, with no secrets or full user content.

## 6. Types and Data Contracts

- Python: full type hints, Pydantic v2 models from `service-rag-python/schemas/contracts.py` at module boundaries.
- TypeScript: no `any`; use interfaces from `frontend/types/rag-contracts.ts`. JS in `backend-node` documents shapes with JSDoc typedefs.
- Validate all external input (HTTP bodies, query params, file uploads, env vars) at the boundary.

## 7. Formatting and Tooling

- Python: lint with `ruff` (config in `service-rag-python/ruff.toml`), 4-space indent, double quotes, imports grouped stdlib / third party / local.
- Frontend: `npm run lint` and `npm run type-check` must pass in `frontend/`.
- Node: ES modules, 2-space indent, semicolons, single quotes (match surrounding files).
- Markdown: ATX headings (`#`), fenced code blocks with a language tag, one blank line between blocks, trailing newline at end of file.
- Follow the existing style of the file you are editing; do not reformat unrelated lines in a change.

## 8. Self-Check Before Finishing

Run these from the repository root and fix every hit in files you touched:

```bash
# emoji or pictographic symbols in source and docs
grep -rnP "[\x{1F300}-\x{1FAFF}\x{2600}-\x{27BF}\x{2B50}\x{2B55}\x{FE0F}]" \
  --include=*.py --include=*.js --include=*.mjs --include=*.ts --include=*.tsx \
  --include=*.md --include=*.sql --include=*.sh --include=*.json --include=*.toml \
  --exclude-dir=node_modules --exclude-dir=.venv --exclude-dir=.next --exclude-dir=.git .

# banner-style separator lines inside code and comments (5 or more repeated chars)
grep -rnE "^\s*(#|//|--|\*|/\*)\s*([=*~#_-])\2{4,}" \
  --include=*.py --include=*.js --include=*.mjs --include=*.ts --include=*.tsx \
  --include=*.sql --include=*.sh \
  --exclude-dir=node_modules --exclude-dir=.venv --exclude-dir=.next --exclude-dir=.git .
```

Both commands must print nothing for the files you changed. Pre-existing hits in files you did not touch can be reported but should not be mixed into an unrelated change.
