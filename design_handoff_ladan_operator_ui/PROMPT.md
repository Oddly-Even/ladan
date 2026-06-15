# Claude Code prompt — Ladan operator-UI design round

Paste everything below into Claude Code, run from the root of the `Oddly-Even/ladan` repo.
The HTML/CSS in this folder are **visual references**, not code to copy. Reimplement the
changes in the real Next.js app using its existing components, tokens, and i18n.

**Read `DESIGN_SPEC.md` first — it is the exact visual system** (the full token block for
`globals.css`, the radius/spacing/type scales, shadows, motion, and per-component measurements
including the pill-shaped topbar buttons). This `PROMPT.md` covers _what changes per view_;
`DESIGN_SPEC.md` covers _exactly how it looks_. Both are required — the visual upgrade is part of
the task, not optional polish.

---

You are implementing a UI design round across nine views of the Ladan operator console
(Next.js App Router, React, Tailwind + shadcn-style semantic tokens, `next-intl`, light/dark).
A designer produced an annotated reference: open `Ladan - Designrunda (App-UI).html`
(+ `ladan-review.css`) in this folder and study each "Vy 01–09" block and its numbered notes
before writing code. Recreate the **intent and layout** of those mockups in the real codebase —
do not port the HTML or its class names.

## Ground rules (non-negotiable)

1. **Tokens only — never raw colors.** Install the full token block from `DESIGN_SPEC.md §1`
   into `globals.css` (`:root` + `.dark`, OKLCH) and map it onto the shadcn token names + Tailwind
   theme (radius scale, `--brand*`, `--success*`, `--warning*`, `--fg-2`, `--faint`,
   `--border-soft/-strong`, `--canvas`, `--surface-2`). Then use only semantic classes:
   `bg-background` / `bg-popover` / `text-foreground` / `text-muted-foreground` /
   `border-border` / `text-destructive` / `bg-brand-muted` / `hover:text-brand`, `Badge`
   variants, `Button` variants. The `intric/no-raw-color` ESLint rule must stay green — no hex,
   no `bg-[#…]`, no `dark:` in app code (theme differences live in the token block only).
2. **Match the visual system exactly.** Radii (999px topbar pills, 13px cards, 9px buttons,
   6px nav items/checkboxes), padding, gaps, type sizes/weights, shadows and the
   `cubic-bezier(0.32,0.72,0,1)` motion are all specified in `DESIGN_SPEC.md` — hit them, don't
   approximate. The Falu-red accent is wayfinding only (active nav, chips, links, focus rings),
   **never a button fill**; primary buttons are near-black (and invert to near-white in dark).
3. **Keep behavior and data flow.** These are presentational/UX refactors. Don't change server
   actions, auth (`requireCan`), data loaders, or route contracts. Where a control is new
   (e.g. quick triage actions), wire it to the existing single-item command, fanned out if needed.
4. **i18n.** All copy goes through `next-intl` message keys (Swedish is the source). Reuse existing
   keys where the string already exists; add new keys under the relevant namespace
   (`ApiKeys.*`, `Insights.*`, `Evaluations.*`, `Prompts.*`, `OpenData.*`, `BulkActions.*`).
   Never hard-code Swedish in JSX.
5. **Light + dark + a11y.** Everything must work in both themes via tokens. Interactive targets
   ≥ 40px, visible focus rings, `aria-label`s on icon-only buttons, real `<button>`/`<a>`,
   tables with header semantics. Respect `prefers-reduced-motion`.
6. **Reuse before you build.** Most of this is making existing screens share components. Prefer
   extending a shared primitive over a one-off.

## Phase 0 — design tokens + shared primitives (do this first)

**0a. Tokens.** Land `DESIGN_SPEC.md §1` in `globals.css` + the Tailwind theme before any UI work,
so every later phase is built on the real palette, radii and type. Load the three fonts
(Schibsted Grotesk / IBM Plex Sans / IBM Plex Mono) via `next/font`.

**0b. Primitives.** Build/confirm these as generic, resource-agnostic components, then refactor
screens onto them (measurements in `DESIGN_SPEC.md §4`):

- **`DataTable`** — grouped rows (group header with count + hairline, sticky header row),
  sortable columns, row hover, optional selection (checkbox column + indeterminate header box),
  right-aligned numeric cells with tabular figures. Cell content is passed in per column; the
  table itself is resource-agnostic. (`src/app/[locale]/(app)/api-keys/_components/api-keys-table.tsx`
  is the richest existing instance — generalize from it.)
- **`BulkActionBar`** — already generic at
  `src/app/[locale]/(app)/_components/bulk-action-bar.tsx`. Keep its API
  (`selectedIds`, `actions: BulkAction[]`, confirm/picker/destructive). Just make sure every list
  that renders `DataTable` selection wires it (floating `bg-popover` pill, count, clear `X`,
  divider, ghost actions, destructive = `text-destructive`).
- **`PageHeader`** (`src/components/ui/page-header`) — back link, editable title slot, `media`
  (avatar/icon), and a **meta row** rendered as: mono token → `Badge variant="soft"` surfaces →
  neutral count badges → middot-separated status/cost. Reuse on every detail page.
- **`Tabs`** — the detail-page tab bar (underline-active). Already
  `api-key-detail-tabs.tsx`; promote to a shared pattern.
- **`CopyRow`** (`src/components/ui/copy-row`) — mono eyebrow label + truncating value + copy
  button. Already exists; use it for every URL/token, not just on the grant page.
- **`CodeBlock`** (`src/components/ai-elements/code-block`) — already exists; keep the copy
  affordance + `<your-bearer-token>` placeholder behavior.
- **`ToggleList` / `ToggleItem`** — a labelled toggle row: checkbox + title + description, with a
  disabled+reason state. One component for Ytor / Funktioner / privileged toggles.
- **`Callout`** — `info` and `danger` variants (lead with icon + title, body). Used to fence off
  privileged access and to explain preconditions.
- **`StatusBadge`** — one component, one scale: `positive | warning | negative | neutral`
  (+ optional dot/check). This is the single source of truth for "Aktiv", run status, insight
  severities, "1 aktiv", etc. A red dot must mean the same thing everywhere.
- **`EmptyState`** — dimmed value / small icon + one sentence on _why_ it's empty + (optional)
  next action. Replaces every bare "—" / "0".

## Phase 1 — Åtkomst list · `api-keys/_components/api-keys-table.tsx`, `api-keys-list.tsx`

Vy 01 in the reference. Changes:

- **Omfattning (scope) chips:** never truncate mid-word; show full names, cap at 2 + a calm
  `+N` overflow chip (tooltip lists the rest). Uniform chip style (mono, soft).
- **Kopplingar:** demote "Ej kopplad" to a quiet "—"; real connections render provider icon + name.
- **Status:** replace the bordered "Aktiv" pill with a quiet `StatusBadge` (green dot + label);
  reserve strong treatment for paused/revoked.
- **Numeric columns** (Senast använd, Kostnad) right-aligned, tabular, muted when never-used/zero.
- **Rows** tighter on a shared column grid; hover reveals quick actions incl. copy-token.
- **Group headers** get a mono count + hairline, sticky on scroll.
- **Selection + bulk:** row checkboxes + indeterminate header; wire `BulkActionBar` with
  Tagga / Spärra / Ta bort (Ta bort destructive). Selected rows get a faint accent tint.

## Phase 2 — Översikt dashboard · `(app)/page.tsx`

Vy 02. The bare "—" KPIs read as broken. Use `EmptyState`/zero-states:

- "Körningar OK" → dimmed `0` + caption "inga 24 h" + sub-line.
- "Senaste 24 h" → a centered empty state (icon + one sentence) instead of two stacked "—";
  keep real values (cache, senast indexerad) below.
- Consolidate Granskningslogg / Spårning / Bearbetning into one **Systemstatus** list with
  consistent `StatusBadge`s (errors clear in red, not shouting).
- Unify KPI cards: mono eyebrow label, number in display face, muted sub-line, equal height.
- Keep the amber "behöver åtgärd" banner; make its chips real shortcuts to each space.

## Phase 3 — Ny åtkomst wizard · `api-keys/new-api-key-dialog.tsx`

Vy 03. Rebalance the empty step-1 pane:

- MCP / REST become **selectable cards** (title + `/mcp/…` path + description), not bare checkboxes.
- Add a **live preview** panel that fills the right space: name, token format, surfaces, scope —
  updates as the form changes (promote the summary to where the decision is made).
- Strengthen the stepper: connecting line + done/current(accent ring)/upcoming states.
- Primary "Nästa" is a real primary button; "Avbryt" is a quiet text link.

## Phase 4 — Åtkomst detail · Anslut · `api-keys/[id]/page.tsx` + `[id]/_components/*`

Vy 04 (the most-used screen). Mostly tightening onto shared primitives:

- `PageHeader` meta row tightened (see Phase 0).
- `ApiKeyProvisionPanel` leads with a positive `StatusBadge` ("Uppdaterad / I synk") + a connection
  row (provider badge, name, "Kopplad space", quiet "Koppla bort").
- `ApiKeyConnectPanel`: endpoint `Accordion`; inside, two `CopyRow`s (MCP-endpoint, OpenAPI URL),
  the `CodeBlock` client config with copy + placeholder, and the "reaches all" noise collapses
  behind a disclosure.
- Styrprompt + Lanseringskit: one shared "kit card" pattern (eyebrow + description + right-aligned
  copy action).

## Phase 5 — Åtkomst detail · Behörighet · `api-key-access-editor.tsx`, `scope-fields.tsx`, `end-user-access-card.tsx`

Vy 05:

- Ytor / Kunskapsytor / Funktioner all render through `ToggleList` (incl. disabled "Insyn" + reason).
- **Privilegierad åtkomst** is wrapped in a `Callout variant="danger"` so admin-granting toggles are
  visually fenced off.
- Kunskapsytor = searchable multi-select with an "N valda" counter and inline tag badges (Dataset).
- End-user identity: replace dead controls with `Callout variant="info"` explaining preconditions
  ("Backar ingen OAuth-endpoint ännu"); "Lägg till koppling" is one clear action.
- "Spara behörighet" anchored bottom-right, consistent across detail editors.

## Phase 6 — Insikter (triage) · `(app)/insights/`

Vy 06. Turn the flat table into a triage queue:

- Elevate the **suggested action** (the row description) to first-class with a lightbulb marker;
  theme name leads.
- Default sort "Att åtgärda": open themes by volume first; resolved/dismissed rows de-emphasized
  (`row--muted` equivalent) and drop their stale severity tags.
- Severity chips map to the shared scale: "inga träffar"/"fel" = negative, "svag träff"/"låg
  källförankring" = warning.
- **Frågor** count gets a small volume bar (reuse `sparkline.tsx` or a simple bar).
- Status = workflow `StatusBadge` (Öppen=warning, Åtgärdad=positive+check, Avfärdad=neutral).
- Row "…" menu holds quick triage: Åtgärda / Avfärda / Skapa kunskapsyta. Header count "N öppna".

## Phase 7 — Utvärdering detail · `(app)/evaluations/`

Vy 07. Fix the empty-state + guidance:

- Config as a definition grid (`PageHeader` + meta grid: kunskapsyta, embedding-modell, åtkomst,
  matchningsnivå).
- **Readiness banner**: surface "facit ofullständigt — N saknar förväntade källor" with a fix
  shortcut _before_ a run is attempted.
- Facit question: "Inga förväntade källor" becomes an actionable "Lägg till förväntade källor"
  (warning token), not just a label.
- **Körningar (0)** → a guided `EmptyState` that previews the four metrics a run computes
  (P@1, MRR, nDCG, AI-domare) as faded bars, with a primary **"Kör utvärdering"** gated/disabled
  until facit is complete, reason shown inline.

## Phase 8 — Prompts · `(app)/prompts/`

Vy 08:

- Replace the per-template 11-checkbox tool grid with a **compact chip + picker**: selected tools
  as removable chips + a "+ verktyg" combobox. Semantics unchanged (template shows when one of the
  gating tools is available).
- Clear template anatomy: `/kommando` as a mono chip, readable title beside it, body as a
  delimited instruction block; highlight `{{variabel}}` placeholders and tool names in accent.
- A "Standard / Anpassad" `Badge` per template (visible state for the customize/reset model),
  not a single hidden global toggle.

## Phase 9 — Öppna data · `(app)/open-data/`

Vy 09:

- Render the source catalog through the **same grouped `DataTable`** (group headers, search, count
  → "N källor · M aktiva").
- "Aktiva" column: bare "—" → quiet muted state; active → `StatusBadge` "1 aktiv" (same token as
  "Aktiv" on the access list).
- Consistent row action: "Lägg till" (one-click add) / "Bläddra" (browse-in), same button style +
  placement; added state flips to "Hantera".
- Source-type icon per row (dataset / e-service / feed) for fast scanning.

## Order of work & PRs

1. PR 1 — `globals.css` token block + Tailwind theme + fonts (Phase 0a), then Phase 0b primitives
   (`StatusBadge`, `EmptyState`, `ToggleList`, `Callout`) + token audit.
2. PR 2 — `DataTable` generalization + `BulkActionBar` wiring → Åtkomst list (Phase 1).
3. PR 3 — Dashboard empty-states (Phase 2).
4. PR 4 — Grant detail Anslut + Behörighet onto primitives (Phases 4–5).
5. PR 5 — Wizard (Phase 3).
6. PR 6 — Insikter triage (Phase 6).
7. PR 7 — Utvärdering (Phase 7).
8. PR 8 — Prompts (Phase 8) + Öppna data (Phase 9) reusing `DataTable`.

Keep each PR self-contained and green on lint/types/tests. Add `next-intl` keys in the same PR as
the JSX that uses them.

## Acceptance criteria

- The `globals.css` token block matches `DESIGN_SPEC.md §1`; radii/spacing/type/shadows match §2–§4.
- No `intric/no-raw-color` violations; no new `dark:` in app code.
- Light and dark both correct via tokens.
- `StatusBadge` and `EmptyState` are the only ways status/empties are rendered across these views.
- Åtkomst, Insikter, Öppna data visibly share one `DataTable`; grant + evaluation share `PageHeader`
  - `Tabs`.
- All copy via `next-intl`; Swedish source strings match the reference.
- No regressions to auth, server actions, or route contracts.
- Screenshot each redesigned view in light + dark and compare against the matching "Vy" in
  `Ladan - Designrunda (App-UI).html`.

If anything in the reference conflicts with an existing backend contract, follow the contract and
flag the conflict rather than guessing.
