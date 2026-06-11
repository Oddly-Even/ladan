---
name: wcag-a11y
description: Use when building or reviewing anything under src/app/[locale]/** or src/components/** — new pages, dialogs, tables, forms, charts, or any interactive UI — and when running an accessibility sweep. Encodes WCAG 2.2 AA as concrete rules for this stack (Base UI + Tailwind + next-intl) with repo-specific gotchas and grep patterns. A11y regressions on operator-facing surfaces are a review blocker: Swedish public-sector deployments fall under EN 301 549 / DOS-lagen, which requires WCAG AA.
---

# WCAG 2.2 AA for the Ladan operator UI

Target: **WCAG 2.2 level AA** on every operator surface (`src/app/[locale]/**`, `src/components/**`). Machine routes (`src/app/mcp/**`, `src/app/api/**`, `/api-docs`) are out of scope. Swedish municipalities are bound by DOS-lagen (EN 301 549), so AA is a deployment requirement, not a nice-to-have.

## Trust the primitives, audit the compositions

`src/components/ui/**` wraps **Base UI** (not Radix). Dialogs, dropdowns, selects, switches, tooltips, and popovers get focus trapping, `aria-expanded`, typeahead, and Escape handling from the library — do not re-verify library internals. Issues concentrate in:

- custom compositions (`data-table.tsx`, `selectable-list.tsx`, `inline-editable-title.tsx`, `copy-row.tsx`, app-level `_components/**`)
- page code that wires primitives together (click-to-open rows, icon buttons, hand-rolled status indicators)
- anything with `onClick` on a non-interactive element

## The rules (with repo gotchas)

### 1. Every control has an accessible name — 4.1.2, 2.5.3

- Icon-only buttons (`size="icon"`, `size="icon-sm"`) MUST have `aria-label={t(...)}`. The label is a user-facing string: both catalogs, du-form.
- Inputs pair `<Label htmlFor>` with `id`. `placeholder` is NEVER the only label; `aria-label` is the fallback for compact search fields.
- Id-valued or translated `<Select>`: pass the render function — `<SelectValue>{(v) => label(v)}</SelectValue>` — or the trigger announces a raw UUID/enum (this is the same rule as the i18n-strings skill, and it is an a11y bug too).
- Lucide icons next to text are decorative: they may stay bare only inside an element that already has a text label; in icon-only contexts add `aria-hidden` on the icon AND `aria-label` on the control.

### 2. Keyboard reaches everything — 2.1.1, 2.4.7

- `onClick` on `div`/`span`/`TableRow`/`Card` is invisible to the keyboard. Either move the handler onto a real `<button>`/`<Link>` inside, or add `role="button"` + `tabIndex={0}` + Enter/Space key handling — prefer the real element.
- Whole-row "open the dialog" patterns: the row must also contain a focusable trigger (the row's menu or pencil button counts) so keyboard users have a path.
- Never remove focus rings. The Tailwind `focus-visible:` ring utilities on the primitives are the contract; custom interactive elements must add them.
- No keyboard traps; Escape closes overlays (Base UI handles its own).

### 3. Structure and landmarks — 1.3.1, 2.4.1, 2.4.6

- Exactly one `h1` per page (`PageHeader` renders it — check, don't assume). Section headings step down without skipping levels.
- Data tables use the `Table*` primitives; a header cell with no visible text needs `<span className="sr-only">` content, not an empty `<TableHead />`.
- The app shell provides `main`/`nav` landmarks once — pages don't add their own `<main>`.

### 4. Color and contrast — 1.4.3, 1.4.11, 1.4.1

- Text ≥ 4.5:1 against its background; large text and UI parts (borders of inputs, focus rings, chart strokes) ≥ 3:1. The risk zone in this app: `text-muted-foreground` on tinted backgrounds (`bg-warning-muted/30` cards) and the `text-[10px]/[11px]` uppercase micro-labels.
- Color is never the only carrier: a status dot or colored bar needs adjacent text (or `sr-only` text). Progress bars that turn red must also say why ("Blocked" badge, percent text).

### 5. Forms and errors — 3.3.1, 3.3.2, 4.1.2

- Validation errors are text near the field, associated via `aria-describedby` + `aria-invalid` (the `form.tsx` field wrapper does this — use it instead of ad-hoc `<p className="text-destructive">`).
- Toasts (sonner) announce via its built-in live region — fine for confirmations, NOT sufficient as the only record of a form error; keep the inline message.
- Native `confirm()` dialogs are accessible by definition — acceptable, not a finding.

### 6. Dynamic content — 4.1.3

- Polled/streamed status that a user is waiting on (transcription progress, crawl status, playground output) should sit in an `aria-live="polite"` region or be announced via toast. Decorative live numbers (dashboard sparklines) do not need announcements.

### 7. Page-level — 2.4.2, 3.1.1

- Every page exports `generateMetadata` with a translated title.
- `<html lang>` must follow the active locale (set once in `src/app/[locale]/layout.tsx`).

### 8. WCAG 2.2 additions

- **2.5.8 Target size (minimum)**: interactive targets ≥ 24×24 px unless inline in text. `size="icon-sm"` is the floor — nothing smaller.
- **2.4.11 Focus not obscured**: sticky headers/toolbars must not cover the focused element.
- **3.3.8 Accessible authentication**: the login form must not block paste in the password field.

## Sweep greps (start here, then read the hits)

```sh
# icon-only buttons without a name
grep -rn 'size="icon' src/app src/components | grep -v aria-label
# click handlers on non-interactive elements
grep -rnE '<(div|span|TableRow|Card|li)[^>]*onClick' src/app src/components
# raw img / missing alt
grep -rn '<img' src/app src/components | grep -v alt=
# placeholder-as-label candidates
grep -rn 'placeholder=' src/app | grep -v aria-label
# bare SelectValue on id/enum-valued selects
grep -rn '<SelectValue />' src/app src/components
# focus ring removal
grep -rn 'outline-none\|focus:outline-none' src/app src/components | grep -v focus-visible
```

## Reporting format

One finding per line item: `file:line` — WCAG criterion — severity — one-sentence fix.

Severity: **blocker** (a flow is unusable by keyboard/SR), **serious** (control unusable or unnamed, contrast far below), **moderate** (degraded but passable), **minor** (polish). Don't pad reports: a Base UI primitive doing its job is not a finding, and neither is a pattern this skill explicitly accepts.
