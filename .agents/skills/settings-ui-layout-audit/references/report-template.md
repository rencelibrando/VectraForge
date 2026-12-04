# Settings UI Layout Audit Report Template

Copy this structure for the Phase 3 report. Keep it concise, evidence-backed, and free of emoji or banner separator lines.

## Scope and Theme-Lock Baseline

- **Date / Commit:** `<YYYY-MM-DD>` / `<git rev-parse --short HEAD>`
- **Files Audited:** list exact Settings routes, tab components, and `components/ui/*` primitives inspected.
- **Theme-Lock Check:** confirm `frontend/app/globals.css` (`:root` light palette and `.dark` zinc black-and-white palette) was inspected and remains unchanged.

## Findings

Sorted by severity (`Critical`, `Major`, `Minor`). Cite exact `file:line` locations and the standard violated.

| ID | Severity | Standard | Location (`file:line`) | Issue | Semantic-Token-Safe Fix |
| :--- | :--- | :--- | :--- | :--- | :--- |
| UI-01 | Critical | Theme Lock / Vercel Web Interface / UI/UX Layout | `path/to/file.tsx:123` | Short factual description | Concrete layout, ARIA, or composition fix using existing tokens |

### Detail Notes (for Critical and Major items)

- **UI-01 (`file:line`):**
  - **Impact:** what breaks for keyboard, mobile, screen-reader, or desktop users.
  - **Fix:** exact component/layout change without altering `:root` or `.dark` color tokens.

## Coverage Ledger

List every checklist category from [references/audit-checklist.md](audit-checklist.md) and its status (`N findings`, `checked, no action`, or `skipped` with reason):

1. Theme-Lock and Semantic Token Parity: `<status>`
2. Industry UI/UX Layout and Information Architecture: `<status>`
3. Responsive Breakpoints and Overflow Safety: `<status>`
4. Bundled Vercel Web Interface Guidelines: `<status>`
5. Bundled Vercel React Composition Patterns: `<status>`

## Verification Status

- **Static code and CSS inspection:** `<verified files>`
- **Frontend lint and type-check (`npm run lint`, `npm run type-check`):** `<not run (read-only audit) | passed | failed>`
- **Live browser verification (light mode, dark mode, `320px` mobile, `1440px` desktop, keyboard navigation):** `<not verified yet (static audit only) | verified>`
