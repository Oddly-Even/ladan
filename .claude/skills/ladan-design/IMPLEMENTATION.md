# Implementing the Ladan design system in `Oddly-Even/ladan`

**Audience:** Claude Code (or a developer) working in the real Next.js app `Oddly-Even/ladan`
(shadcn/ui · Tailwind · next-intl · light/dark). **Goal:** bring the operator console to the design
language defined in this project — pixel-faithful, token-driven, i18n-clean, light + dark.

This file is the _what to change and in what order_. The **exact look** lives in this project's
`tokens/*.css` + `styles.css`; the **components** are in `components/*` (read each `*.prompt.md`); the
**target screens** are in `ui_kits/operator/` (open `index.html` and diff against it). The **behaviour
contract** is summarized in §6 below.

> Ground rules: **tokens only — no raw hex in components** (hex lives in the token block alone). **All copy
> via `next-intl`** (no hard-coded strings). **Light + dark** for every change. Reuse existing server
> actions, loaders, auth (`requireCan`) and route contracts — these are presentational + interaction
> refactors; where a behaviour is "new", it composes existing per-item endpoints (bulk = fan-out).

---

## Phase 0 — Foundations (do first, one PR)

### 0.1 Tokens → `globals.css`

Paste the token block into `globals.css` as `:root` (light) + `.dark` (dark). The whole block is a single
file in this project — **`tokens/tokens.css`** — so you can either `@import` it directly or copy it verbatim
(OKLCH, warm hue ~60–78). It already ships shadcn aliases (`--background`, `--foreground`, `--card`,
`--primary`, `--muted-foreground`, `--border`, `--ring`, `--destructive`, `--radius`) alongside the Ladan
names, so they drop in directly. **Keep this as the one source of truth — don't fork a second token list.**

Map into the shadcn Tailwind theme:
`background→--background`, `card/popover→--card`, `secondary/muted→--surface-2`,
`foreground→--foreground`, `muted-foreground→--muted-foreground`, `border→--border`, `primary→--primary`,
`destructive→--destructive`, `ring→--ring`, `--radius: 9px` (`rounded-md`=9; add `rounded-sm`=6,
`rounded-lg`=13, `rounded-xl`=18). Add the **non-shadcn** tokens as extended theme colors so you can write
`text-brand`, `bg-brand-muted`, `text-fg-2`, `text-faint`, `bg-success-soft`, `border-soft`,
`border-strong`, `bg-surface-2`, `bg-canvas`:

```ts
// tailwind.config.ts → theme.extend.colors
brand: { DEFAULT: "var(--brand)", strong: "var(--brand-strong)", muted: "var(--brand-soft)", ring: "var(--brand-ring)" },
fg2: "var(--fg-2)", faint: "var(--faint)",
canvas: "var(--canvas)", surface: "var(--surface)", "surface-2": "var(--surface-2)", sunken: "var(--sunken)",
"border-soft": "var(--border-soft)", "border-strong": "var(--border-strong)",
success: { DEFAULT: "var(--success)", soft: "var(--success-soft)" },
warning: { DEFAULT: "var(--warning)", soft: "var(--warning-soft)" },
```

**Dark mode:** drive it from a persisted toggle (`localStorage`) + `prefers-color-scheme` on first load,
toggling `.dark` (or `data-theme="dark"`) on `<html>`. **No `dark:` variants in app code** — both themes
come entirely from the token swap. (Use `next-themes` with `attribute="class"` or `"data-theme"`.)

### 0.2 Fonts

Load via `next/font` (preferred over the CDN for production):

```ts
import { Schibsted_Grotesk, IBM_Plex_Sans, IBM_Plex_Mono } from "next/font/google";
export const display = Schibsted_Grotesk({
  subsets: ["latin"],
  weight: ["500", "600", "700", "800"],
  variable: "--font-display",
});
export const body = IBM_Plex_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-body",
});
export const mono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-mono",
});
```

Apply the three `variable`s on `<html>` and set `font-family: var(--font-body)` on body, display on
headings, mono on labels/code (the token names already match).

### 0.3 Shared primitives (port from `components/*`)

Build/refit these as the shared kit, reading each `*.prompt.md` + `*.d.ts` for the props contract and the
`*.css` for exact measurements. These are the vocabulary every view composes:

`Button` (primary/ghost/danger + `SplitButton` + `IconButton` + topbar `PillButton`) · `Badge` ·
`StatusBadge` (one scale: positive/warning/negative/neutral — see §6) · `ScopeChip` (+`+N`) · `Input` ·
`SearchField` · `Checkbox` (checked + indeterminate) · `ToggleRow` · `CopyField`/`CopyRow` + `CodeBlock` ·
`KpiCard` · `SectionCard` · `FilterChip` (+ scalable `FilterBar`) · `BulkActionBar` · `Tabs` · `Alert` ·
`Callout` · `EmptyState` (three variants) · `Drawer`/`Sheet` · `Wizard` stepper · and the cross-cutting
**`DataTable`** + `PageHeader`. Acceptance for Phase 0: a Storybook/specimen page renders all of them in
light + dark matching this project's component cards.

---

## Phases 1–N — the ten views

Each view is a PR. Implement the **structure** below; match the **look** to the matching screen in
`ui_kits/operator/index.html` (open it, toggle light/dark, diff radii/padding/type/status colors); wire the
**behaviour** from §6. Don't approximate — diff against the reference.

| PR  | View                                  | Build                                                                                                                                                                                                                                                                                                                                                                          |
| --- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | **Åtkomst** (list + bulk)             | `PageHeader` + `SplitButton`; `SearchField` + scalable `FilterBar`; grouped `DataTable` (scope chips capped 2+`+N`, hover-copy token cell, inline `StatusBadge`); selection → `BulkActionBar`.                                                                                                                                                                                 |
| 2   | **Översikt** (dashboard)              | `Alert` "åtgärd" banner (only when actionable); KPI row (`repeat(4,1fr)`, intentional zero states); two-up cards (Senaste 24 h metrics, Systemstatus rows linking to detail).                                                                                                                                                                                                  |
| 3   | **Ny åtkomst** (wizard)               | `Dialog` 18px + `--shadow-pop`, `270px 1fr` grid; numbered stepper (done/current/upcoming); selectable surface cards; **live preview** of derived state; final step → one-time-token screen (`CopyRow`+`CodeBlock`, "visas bara en gång").                                                                                                                                     |
| 4   | **Grant detail · Anslut**             | `EntityHeader` (inline-editable title); provision panel with sync badge; per-endpoint accordion of `CopyRow`s + `CodeBlock` (auth header uses placeholder unless just minted); `Tabs` deep-linked via `?tab=`.                                                                                                                                                                 |
| 5   | **Grant detail · Behörighet**         | `ToggleList` (optimistic; disabled-with-reason for unmet deps); Kunskapsytor multi-select (narrowing only); privileged toggles under a danger `Callout` (Confirm to enable); end-user binding editor behind an info `Callout`.                                                                                                                                                 |
| 6   | **Insikter** (triage)                 | Triage `DataTable` default-sorted "Att åtgärda"; severity chips; volume bar (scales to view max); row → detail **drawer**; quick triage from the row `…` menu.                                                                                                                                                                                                                 |
| 7   | **Utvärdering** (detail)              | Meta grid; **readiness gating** ("Kör utvärdering" disabled while facit incomplete, reason inline); facit rows with "Lägg till förväntade källor"; Körningar(0) guided `EmptyState` previewing P@1/MRR/nDCG/AI-domare; runs become comparable.                                                                                                                                 |
| 8   | **Prompts**                           | Template cards; tool-gating multi-select (chips + "+ verktyg" combobox); Standard/Anpassad fork + "Återställ" (Confirm); body autosave; `{{variabel}}` + tool names highlighted, inert in display.                                                                                                                                                                             |
| 9   | **Öppna data**                        | Grouped catalog `DataTable`; **stateful row action** (inactive → "Lägg till" → optimistic "N aktiv" + "Hantera"; catalog-type → "Bläddra" picker); "Aktiva" column never a bare dash.                                                                                                                                                                                          |
| 10  | **Insikt-detalj** (slide-over drawer) | Right `Sheet` 468px (`?insight=<id>`); merged **Åtgärd** block whose primary resolves to the **recommended remediation** (install-source / tune-crawl / enable-rerank / create-space — `create-space` is the _rarest_, never the default), alternatives as `.altchip`s; **exactly one primary**; `J/K/E/X`+`Esc` keyboard (keys printed on buttons); advance-on-resolve focus. |

Plus a **"Genomgående mönster"** pass confirming `DataTable`, `PageHeader`, `StatusBadge`, `EmptyState` are
shared (not re-implemented per view).

---

## §6 — Behaviour contract (apply everywhere)

- **Four states per async action:** idle → pending (spinner/disabled) → success (quiet auto-dismiss toast)
  → error (persistent inline message + retry). No silent dead controls.
- **Optimistic** for safe mutations (roll back + toast on failure). **Confirm** for destructive/irreversible
  (Ta bort, Spärra, enabling admin). **Undo** toast for reversible triage (Åtgärda/Avfärda).
- **URL state:** sort (`?sort=lastUsed:desc`), filters (`?status=active`), tab (`?tab=`), open drawer
  (`?insight=<id>`) are URL-addressable and survive reload; back-button closes overlays.
- **DataTable:** header sort cycles asc→desc→none; sticky group headers with post-filter counts; whole row
  is the click target (inner controls `stopPropagation`); header checkbox = select-all-in-filter with an
  indeterminate state, shift-click range-selects, selection clears on navigation; **every grid cell sets
  `min-width: 0`**; low-priority columns hide before the page horizontal-scrolls; skeleton rows while
  loading.
- **StatusBadge:** one enum → token map for the whole app (`positive|warning|negative|neutral`); extend the
  enum, never add per-screen color logic.
- **EmptyState:** three _distinct_ states — **empty** (no data → why + primary action), **no-results**
  (filter/search → "Rensa filter/sök"), **error** (load failed → retry). Never a bare "—"/"0".
- **Copy/secrets:** copy → check for ~1.2s + `aria-live` "Kopierat"; one-time tokens shown full only right
  after creation, then masked with a `<your-bearer-token>` placeholder and a "Rotera" path.
- **Keyboard & focus:** full Tab traversal + visible ring; icon-only buttons have `aria-label`; overlays
  trap focus and restore on close; `Esc` closes the top overlay; per-view shortcuts (wizard step nav;
  Insikter `J/K/E/X`). Honor `prefers-reduced-motion`.

Full detail (per-view edges, focus-return rules, rate-limited LLM "Generera om", etc.) is reproduced from
the original `BEHAVIOR_AND_INTERACTIONS.md` — fold any implementation decisions back into this file as they
land so it reflects reality, not the original proposal.

## Acceptance

A view is **done** when, screenshotted in light **and** dark, it matches the matching screen in
`ui_kits/operator/index.html`: same radii (pill topbar buttons, 13px cards, 9px buttons), same
paddings/gaps, same type sizes/weights, same status colors, same empty states — **and** every async path
shows pending/success/error, destructive paths Confirm, reversible paths Undo, and sort/filter/tab/selection
state is URL-addressable. Tokens-only (no raw hex), all copy via `next-intl`. Diff, don't approximate.

---

## §7 — What to track in the `ladan` repo

Two buckets — vendor the **skill** for reference, and own the **implementation** as real app code.

### A. The skill (reference material — commit it, it doesn't ship to users)

Vendor this whole design system under **`.claude/skills/ladan-design/`** so Claude Code auto-discovers it
(`.claude/skills/*/SKILL.md`) and every console UI task stays on-brand:

```
.claude/skills/ladan-design/
  SKILL.md  README.md  IMPLEMENTATION.md
  styles.css  fonts.css  base.css
  tokens/  components/  guidelines/  ui_kits/  assets/
```

Add a one-line pointer in the repo-root **`CLAUDE.md`**:

> For any operator-console UI work, use the `ladan-design` skill in `.claude/skills/ladan-design/`
> (warm-neutral tokens, Falu-oxide is wayfinding-only/never a button fill, tokens-only no raw hex, copy via
> `next-intl`, light + dark). Build per `IMPLEMENTATION.md`.

_Don't_ treat the skill's `ui_kits/` (React-via-Babel) as app code — it's the visual source of truth to diff
against, not to import. Skip vendoring `docs/PRODUCT_README.md` and screenshots.

### B. The canonical implementation (the real source of truth in app code — track these)

| File                              | Role                                                                                                                                                                                                                                                               |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `app/globals.css`                 | The `:root` + `.dark` token block — **`@import` (or paste) `tokens/tokens.css` verbatim**. Once merged, THIS is the single long-term source of truth for tokens; the skill's `tokens/tokens.css` is the same file, so they stay in lock-step instead of diverging. |
| `tailwind.config.ts`              | Extended color/radius mapping (§0.1) — `text-brand`, `bg-surface-2`, `border-soft`, …                                                                                                                                                                              |
| `app/fonts.ts` + `app/layout.tsx` | `next/font` setup exposing `--font-display/-body/-mono`.                                                                                                                                                                                                           |
| Theme provider (`next-themes`)    | `attribute="class"` (or `data-theme`), persisted; first-load `prefers-color-scheme`.                                                                                                                                                                               |
| `components/ui/*`                 | shadcn base + the Ladan primitives from §0.3 (`Button`, `StatusBadge`, `DataTable`, `EmptyState`, …).                                                                                                                                                              |

## §8 — Cleanup: remove misguiding skills & references

So there is exactly **one** source of truth, have Claude Code delete/rewrite the following — do this in the
same PR as Phase 0:

1. **Retire the old design-system repo references.** Remove links/mentions of `Oddly-Even/ladan-design-system`
   and any pasted `PROMPT.md` / `DESIGN_SPEC.md` / `BEHAVIOR_AND_INTERACTIONS.md` copies in docs, issues, or
   READMEs. The `ladan-design` skill + `globals.css` supersede it.
2. **Delete duplicate/legacy tokens.** Search for and remove any second `:root`/`.dark` color block, stray
   design constants, or old palettes that predate this one — especially leftover **marketing-site** values
   (warm terracotta like `oklch(0.63 0.135 47)`) and any **`Inter`** font references (the brand fonts are
   Schibsted Grotesk / IBM Plex Sans / IBM Plex Mono). Keep ONE token block.
3. **Remove stale design prompts/skills.** Drop any older `.claude/` skills, Cursor rules, or docs that
   describe a _different_ look (the marketing language, or the earlier pure-neutral Linear variant) so the
   agent never blends two systems.
4. **Reconcile `CLAUDE.md`** to the single pointer above — delete conflicting design instructions.
5. **Kill `dark:` variants in app code.** Both themes come from the token swap; grep for `dark:` in
   `app/`/`components/` and replace with token-driven styles.

**Grep checklist (should each return nothing meaningful after cleanup):**
`#[0-9a-fA-F]{6}` outside the token block · `Inter` · a second `--primary`/`:root` · `ladan-design-system` ·
`dark:` in app components · `oklch(0.6` (the marketing terracotta hue).
