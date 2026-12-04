---
name: settings-ui-layout-audit
description: >-
  Use when auditing, reviewing, or refactoring the layout, spacing, responsive
  grids, accessibility, form ergonomics, or React component composition of
  Settings UI pages and tabs while preserving existing light-mode brand colors
  and dark-mode black-and-white theme tokens.
---

# Settings UI Layout Audit

Self-contained audit workflow for VectraForge Settings screens. It combines industry UI/UX layout standards, bundled Vercel Web Interface Guidelines, and Vercel React Composition Patterns while enforcing a strict theme and color lock across light and dark modes.

Detailed rules live in [references/audit-checklist.md](references/audit-checklist.md). The required output structure lives in [references/report-template.md](references/report-template.md).

## Ground Rules and Theme Lock

**Violating the letter of the theme lock is violating its spirit.**

1. **Theme and color lock (non-negotiable).** Never change color tokens in `frontend/app/globals.css` (`:root` off-white `#f8f9fb`, white cards `#ffffff`, navy `#100771`; `.dark` zinc black-and-white `#09090b` canvas, `#121215` cards, `#ffffff` primary). Never add colored dark-mode tints, hardcoded `#hex`, `rgb()`, `oklch()`, or raw Tailwind hue utilities (`bg-indigo-*`, `dark:bg-[#...]`). Express all layout, surface, and hierarchy fixes using existing semantic tokens (`bg-background`, `bg-card`, `bg-muted`, `bg-accent`, `bg-primary`, `bg-destructive`, `text-foreground`, `text-muted-foreground`, `border-border`, `ring-ring`).
2. **Audit is read-only by default.** Phases 1 to 3 produce an evidence-backed report with `file:line` citations. Apply fixes in Phase 4 only when the user explicitly requests changes or approves findings.
3. **Never skip token and primitive parity.** Always inspect `frontend/app/globals.css` and composed primitives under `frontend/components/ui/` before auditing Settings tabs, even under time pressure.
4. **Separate static proof from runtime proof.** Static JSX/CSS reads cannot confirm computed contrast, live keyboard focus order, or `320px` visual clipping. Mark browser checks as unverified unless actually executed.
5. **Self-contained offline rules.** Use the bundled rules in [references/audit-checklist.md](references/audit-checklist.md); do not fetch external guidelines at runtime.
6. **Clean code hygiene.** Follow `clean-code-standards`: zero emoji and zero repeated-character banner lines in reports or code.

## Rationalization Table

| Excuse | Reality |
| :--- | :--- |
| "User/stakeholder asked to warm up dark mode with slate-blue or indigo accents" | Refuse theme color changes. Preserve `.dark` black-and-white tokens and resolve visual flatness through spacing rhythm, border/ring deduplication, typography scale, and semantic token hierarchy. |
| "Skip `globals.css` and `components/ui/` to save time" | Skipping primitives misses stacked `Card` `ring-1` plus `border-border` double hairlines, `DialogContent` mobile width overrides, and hardcoded color leaks. |
| "Just give a quick top-3 summary" | Always walk all five checklist categories and output the Coverage Ledger so skipped or passing areas remain auditable. |
| "Reading the JSX proves contrast and mobile layout pass" | Code reading proves markup and classes only. Unrun browser, `320px`, and keyboard checks must be labeled unverified. |

## Red Flags - STOP and Correct Course

- Proposing edits to `:root` or `.dark` hex/oklch values in `frontend/app/globals.css`
- Recommending `bg-slate-*`, `bg-indigo-*`, `dark:bg-[#...]`, or custom hue accents
- Skipping `frontend/app/globals.css` or `frontend/components/ui/*` inspection
- Claiming contrast or responsive layout passes without running a browser check
- Editing Settings files before delivering the audit report when the user asked for an audit

## Phase 1: Scope and Baseline Inventory

1. Read `frontend/app/globals.css` (`:root`, `.dark`, and `color-scheme`) to record the locked palette.
2. Inventory the Settings surface and composed primitives:
   - Shell and Profile/Security: `frontend/app/(dashboard)/settings/page.tsx`
   - Workspace, AI Defaults & Team: `frontend/components/settings/workspace-settings-tab.tsx`
   - Runtime & Queue: `frontend/components/settings/runtime-queue-settings-tab.tsx`
   - Cloud Backups: `frontend/components/settings/cloud-backups-tab.tsx`
   - Shared primitives used by Settings: `card.tsx`, `tabs.tsx`, `dialog.tsx`, `input.tsx`, `button.tsx`, `switch.tsx`, `badge.tsx`, `avatar.tsx` in `frontend/components/ui/`
3. Confirm whether the user wants all Settings tabs or a subset. Default to all four tabs when unspecified.

## Phase 2: Systematic Layout and Composition Audit

Inspect every file in scope against all five categories in [references/audit-checklist.md](references/audit-checklist.md) in order:

1. **Theme-Lock and Semantic Token Parity**
2. **Layout Rhythm, Container Width, and Visual Hierarchy**
3. **Responsive Breakpoints and Overflow Safety (`320px` to `2xl`)**
4. **Bundled Vercel Web Interface Guidelines** (Accessibility, `:focus-visible`, Forms, Typography, Content Handling, Two-Way URL State, Animation, Touch/Modals)
5. **Bundled Vercel React Composition Patterns** (Slot/compound composition, boolean prop bloat, React 19 conventions, monolith splitting, isolated state/polling)

Record exact `file:line` locations for every finding and note clean categories as "checked, no action" for the Coverage Ledger.

## Phase 3: Triage and Report

Produce the report using [references/report-template.md](references/report-template.md):

- Rank findings by severity (`Critical`, `Major`, `Minor`).
- Cite the exact standard (for example `Theme Lock`, `UI/UX Layout`, `Vercel Web Interface`, `Vercel Composition`, `WCAG 2.2 AA`) and `file:line` evidence for each item.
- Ensure every recommended fix preserves `:root` light-mode and `.dark` black-and-white tokens.
- Include the Coverage Ledger and Verification Status (static code vs live browser checks).

## Phase 4: Approved Fixes and Verification (Only When Requested)

1. Apply only approved layout, responsiveness, accessibility, or composition changes. Keep `frontend/app/globals.css` palette values untouched.
2. Check for banned hardcoded colors in modified Settings files.
3. Run `npm run lint` and `npm run type-check` inside `frontend/`.
4. Report exact command results and whether dark/light browser rendering and `320px`/desktop viewports were verified.
