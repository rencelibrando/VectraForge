# Settings UI Layout Audit Checklist

Self-contained audit criteria combining VectraForge theme locks, industry UI/UX layout standards, Vercel Web Interface Guidelines, and Vercel React Composition Patterns.

---

## 1. Theme-Lock and Semantic Token Parity

Verify against `frontend/app/globals.css` and `frontend/components/ui/*`:

- **Palette immutability:** `:root` light-mode tokens (`#f8f9fb`, `#ffffff`, `#100771`, `#1e293b`) and `.dark` zinc black-and-white tokens (`#09090b`, `#121215`, `#ffffff` primary, `#09090b` primary-foreground) remain untouched.
- **No hardcoded colors in Settings components:** Flag `#hex`, `rgb()`, `rgba()`, `hsl()`, `oklch()`, or raw Tailwind hue utilities (`bg-indigo-*`, `bg-slate-*`, `text-emerald-*`, `bg-black/45`, `dark:bg-[#...]`) unless already mapped to semantic design tokens (`bg-background`, `bg-card`, `bg-muted`, `bg-accent`, `bg-primary`, `bg-destructive`, `text-foreground`, `text-muted-foreground`, `border-border`, `ring-ring`).
- **Dark/light contrast parity:** Elevation differences in dark mode must rely on existing layered tokens (`bg-background`, `bg-card`, `bg-muted`, `border-border`, `ring-1`) and spacing/typography rather than colored tints.
- **Native dark-mode control parity:** Verify `color-scheme: dark` is active under `.dark` so native scrollbars, dates, and form controls match dark mode without bright white popups.
- **Primitive boundary parity:** Check whether Settings cards add `border border-border rounded-2xl` on top of `Card` (`ring-1 ring-foreground/10 rounded-xl` in `card.tsx`), creating stacked borders and radius mismatches with `CardFooter`.

## 2. Industry UI/UX Layout and Information Architecture

- **Container width and readable form line length:** Form inputs and textareas should stay within comfortable scanning bounds (`max-w-2xl` to `max-w-3xl`, ~640px-768px) or use a structured two-column section-description + form-card grid on wide (`xl`/`2xl`) viewports rather than stretching single inputs to `1152px`.
- **Consistent spacing rhythm (4/8px scale):** Card headers, bodies, footers, section gaps, and Danger Zone containers should share one consistent responsive padding scale across all Settings tabs (`px-4 sm:px-6`, uniform header/content/footer padding, no double vertical padding from stacking `Card` spacing with inner `CardContent` padding).
- **Consistent control sizing and hierarchy:**
  - All single-line `Input`, `Select`, and primary action `Button` heights match across tabs (e.g., uniform `h-9` or `h-10` and uniform `rounded-xl` or `rounded-lg`).
  - Primary save actions use filled primary button hierarchy; secondary actions (`Reset`, `Cancel`) use `outline` or `ghost`; destructive actions (`Delete Account`, `Delete Workspace`) live in a clearly separated Danger Zone with high-contrast confirmation inside a modal.
  - Page-level Save/Reset actions are not buried inside the last section card's `CardFooter` when earlier cards share the same form state.
- **Visual hierarchy and scannability:**
  - One clear page `<h1>` with concise subtitle; section titles use `<h2>` or `CardTitle` consistently.
  - Related settings are grouped into cohesive cards with brief `CardDescription` helper text; dense controls use progressive disclosure (collapsibles, dialogs, or sub-tabs) rather than unbounded vertical sprawl.
- **Read-only, empty, loading, and dirty states:**
  - Non-admin / read-only users see a clear top-level notice instead of silently disabled inputs across multiple cards.
  - Empty collections (for example, zero team members or zero backup snapshots) render helpful empty states rather than empty bordered boxes.
  - Save buttons reflect dirty state or clearly communicate when no changes exist.

## 3. Responsive Breakpoints and Overflow Safety

- **Mobile (`320px` to `639px`) layout:**
  - `TabsList` does not wrap into awkward jagged multi-row pills on narrow screens; either scrolls horizontally (`overflow-x-auto flex-nowrap`) or uses clean responsive tabs with concise labels.
  - `DialogContent` retains mobile horizontal margin (`max-w-[calc(100%-2rem)]`) even when `sm:max-w-*` is passed; long dialog content scrolls in an inner body container so `DialogHeader` and `DialogFooter` remain pinned.
  - `CardHeader` rows with action buttons use `CardAction` or `flex-wrap` with `min-w-0` so titles and buttons never collide or overflow horizontally.
- **Tablet and desktop grids (`sm`, `md`, `lg`, `xl`, `2xl`):**
  - Multi-column grids avoid orphan cards (for example, a 5-item grid in `lg:grid-cols-5` or `sm:grid-cols-2`) and avoid leaving half-empty rows when sibling cards use `max-w-xl` inside a `max-w-6xl` shell.
  - Wide multi-column tables (such as Backup Runs History) degrade gracefully on mobile (stacked summary rows or compact columns) instead of relying solely on horizontal overflow.
- **No accidental horizontal scrollbars:** Root Settings container and tab panels avoid overflow (`min-w-0` on grid/flex children, `overflow-x-hidden` only after fixing overflowing children).

## 4. Bundled Vercel Web Interface Guidelines

### Accessibility and Semantic HTML

- **Icon-only buttons:** Every icon-only button (`Trash2`, `Copy`, `RefreshCw`, password visibility toggle) has a descriptive `aria-label`.
- **Form label association:** Every `<label>` / `<Label>` uses `htmlFor` matching the control's `id` (or wraps the single control cleanly without bloating accessible names with badges and multi-line descriptions).
- **Semantic elements:** Actions use `<button type="button|submit">`, navigation uses `<Link>`/`<a>`, never `<div onClick>`.
- **Keyboard reachability:** Interactive toggles (such as password show/hide buttons) must remain reachable by `Tab` (never `tabIndex={-1}`); avoid `readOnly` hacks on active password fields that confuse assistive technology and password managers.
- **Decorative icons and images:** Decorative Lucide icons inside labeled buttons carry `aria-hidden="true"`; avatar/preview `<img>` elements have meaningful `alt` (or `alt=""` if decorative) and explicit dimensions.
- **Live feedback regions:** Inline save banners, upload status, and error messages use `role="status"` + `aria-live="polite"` (or `role="alert"` for errors) and pair color with an icon/text label (never color-only status).
- **Touch target size (`WCAG 2.2 AA`):** Interactive chips, icon buttons, and prompt-variable pills meet at least `24x24px` (prefer `32-44px` on touch controls).

### Focus States

- Interactive controls expose visible `:focus-visible` rings (`focus-visible:ring-*` / `focus-visible:border-ring`).
- Never suppress outlines (`outline-none` / `outline: none`) without an explicit `:focus-visible` replacement.
- Compound controls use `:focus-within` cleanly.

### Forms and Input Ergonomics

- Inputs declare appropriate `type` (`email`, `password`, `number`, `url`), `inputMode`, and `autoComplete` (`current-password`, `new-password`, `name`, or `off` for non-auth workspace/config fields).
- Disable spellcheck on emails, slugs, endpoints, and IDs (`spellCheck={false}`).
- Never block paste (`onPaste` + `preventDefault`), and never clamp numeric `<Input>` values mid-typing inside `onChange` (which prevents clearing digits or typing multi-digit numbers); validate/clamp on `onBlur` or submit with inline error messages.
- Errors inside modals render inside the modal near the offending field or above `DialogFooter`, never hidden behind the dialog on the main page.
- Destructive actions (deleting accounts, workspaces, backup targets, or remote snapshots) require an explicit confirmation dialog or undo window, never one-click immediate deletion.
- Warn before navigating away or switching tabs when unsaved changes exist (`beforeunload` or dirty-tab guard).

### Typography and Content Handling

- Use Unicode ellipsis `…` instead of `...` in loading states and placeholders (`"Saving…"`, `"Uploading…"`, `"Loading…"`).
- Use `tabular-nums` (`font-variant-numeric: tabular-nums`) on numeric counters, quotas, timestamps, byte sizes, and table columns.
- Apply `text-wrap: balance` or `text-pretty` on headings and descriptions where helpful to avoid awkward single-word orphans.
- Flex/grid children containing dynamic text (`email`, `target.name`, `last_test_error`, workspace slugs) set `min-w-0` so `truncate` / `line-clamp-*` works without blowing out layouts; avoid hiding actionable error messages behind unexpandable `truncate`.

### Navigation, URL State, Animation, and Touch

- **Two-way URL tab sync:** Selecting a Settings tab updates `?tab=<key>` via `router.replace` / `searchParams` as well as reading `?tab=` on mount, so reload, back/forward, and shared deep links stay synchronized.
- **Animation hygiene:** Never use `transition-all` (causes layout/paint thrashing and animates unintended properties); list explicit properties (`transition-colors`, `transition-opacity`, `transition-transform`) and respect `prefers-reduced-motion`.
- **Modal scroll isolation:** Dialogs and drawers use `overscroll-behavior: contain` (`overscroll-contain`) so inner scrolling does not chain to the dashboard container behind them.
- **Touch interaction:** Apply `touch-action: manipulation` where double-tap delay hurts interactive controls.

## 5. Bundled Vercel React Composition Patterns

- **Avoid native unstyled form overrides when design-system wrappers exist:** Replace raw `<select>`, `<textarea>`, and `<input type="checkbox">` in Settings forms with composed UI primitives (`Select`, `Textarea`, `Checkbox`) that share `focus-visible`, disabled, and invalid states.
- **Use slot and compound components cleanly:** Compose `Card` -> `CardHeader` (`CardTitle`, `CardDescription`, `CardAction`) -> `CardContent` -> `CardFooter`, and `Dialog` -> `DialogHeader` -> scrollable body -> `DialogFooter`, instead of overriding `CardHeader` grids with ad-hoc `flex-row` or hand-rolling footer `div`s.
- **Eliminate boolean prop proliferation and monolith tabs:** Split oversized Settings tabs (700-1,100+ lines mixing fetchers, polling intervals, forms, tables, and multiple dialogs) into focused, explicit subcomponents (`ProfileInfoCard`, `SecurityPasswordCard`, `DangerZoneCard`, `TargetFormDialog`, `BackupRunsTable`, `RemoteSnapshotsCard`) with clear props and `children`/slot composition.
- **Isolate async state, timers, and races:**
  - Do not let background re-fetches clear visible save/reset feedback banners.
  - Isolate polling intervals (for example, backup run status polling) inside the narrowest child component so open dialogs and unrelated form inputs do not re-render every few seconds.
  - Guard target-dependent async loads (such as snapshots per backup target) with `AbortController` or request sequence checks to prevent stale responses overwriting current selection.
  - Deduplicate repeated initial-fetch and manual-refresh logic into a shared helper/hook.
- **React 19 conventions:** Prefer passing `ref` as a standard prop rather than wrapping new Settings primitives in legacy `React.forwardRef`.
