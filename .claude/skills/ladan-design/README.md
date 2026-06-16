# Ladan Design System

The design system for the **Ladan operator console** — the web UI of [Ladan](docs/PRODUCT_README.md), a
self-hosted knowledge service that turns websites and documents into AI-ready knowledge bases served over
[MCP](https://modelcontextprotocol.io). Built by [Oddly Even](mailto:contact@oddlyeven.se).

This project is the **canonical home of the operator-UI design language**: tokens, type, components, and
full screen recreations. It supersedes the old `Oddly-Even/ladan-design-system` handoff repo (the written
specs are folded in here). The real product lives in `Oddly-Even/ladan` (Next.js · shadcn/ui · Tailwind ·
next-intl, light + dark).

> **Scope:** the operator **App-UI** only. The warmer marketing/product site is a separate language and is
> not part of this system.

---

## The system in one paragraph

A **Linear-grade operator console** rendered in a **warm-neutral** palette (every surface and text token
carries a low hue ~60–78, so the greys read like paper and ink, never cold). The single brand color —
**Falu oxide red `#7b2d26`** — is a _quiet wayfinding accent_: active nav, scope chips, eyebrow labels,
focus rings, links. It is **never a button fill**. Primary actions are a **warm near-black**. Type is
**Schibsted Grotesk** (display + numerals), **IBM Plex Sans** (body/controls), **IBM Plex Mono** (labels,
tokens, code). Geometry is restrained: 9px buttons, 13px cards, pill-shaped topbar buttons, hairline
borders in three weights, and two shadow levels. One motion curve. Light and dark are first-class.

---

## Content fundamentals

How copy is written in the console:

- **Language:** Swedish first (the product's default locale), English second. UI strings ship via
  `next-intl` — never hard-code copy. Examples here are Swedish on purpose.
- **Voice:** plain, operational, calm. Short labels (`Åtkomst`, `Kunskapsyta`, `Ny åtkomst`), full
  sentences only in ledes and helper text. No marketing tone inside the console.
- **Casing:** sentence case for everything human-facing (`Markera åtgärdad`, not Title Case). UPPERCASE is
  reserved for **mono eyebrow labels** (`FÖRESLAGEN ÅTGÄRD`, `FILTER`, `STEG 2 / 4`) with wide tracking.
- **Person:** address the operator implicitly (imperatives: `Kör utvärdering`, `Lägg till källa`). Avoid
  "du/ni" unless a sentence needs it.
- **Numbers:** locale-aware (`1 248`, `12,40 kr`, `62 %`). Tabular figures in tables and KPIs.
- **Domain vocabulary (keep verbatim):** _kunskapsyta_ (knowledge space), _åtkomst_ (grant/access),
  _källkatalog_ (source catalog), _omvärldsbevakning_, _facit_ (golden answer set), _insikt_ (knowledge-gap
  insight), _åtgärd_ (remediation). Tool names stay in code voice (`search_knowledge`, `deep_retrieve`).
- **Emoji:** none in the console UI. (The product README uses them; the operator UI does not.)
- **Empty/zero copy is intentional:** never a bare "—" or "0". Say _why_ it's empty and offer the next
  action (`Inga körningar än` + `Kör utvärdering`).

## Visual foundations

- **Color vibe:** warm neutral. Light base is paper-white (`oklch(0.945–0.985 … 78)`); dark base is a warm
  charcoal (hue 65). Text is warm near-black → four-step hierarchy (`--fg`, `--fg-2`, `--muted`, `--faint`).
- **Brand:** Falu oxide red, the colour of a Swedish barn ("ladan" = the barn — where knowledge is stored).
  Used at ~11% tint for active nav / scope chips, full strength for icons-on-active and focus rings. Never
  a fill on buttons. Destructive red (`#c23b34`) is kept distinctly brighter so the two never blur.
- **Type:** three families, exact roles — page title 30/800 (`-0.02em`), KPI number 38/700 (tabular),
  section title 16/600, body 15/1.55, button 14/600, mono eyebrow 10.5/uppercase. See the Type cards.
- **Spacing & rhythm:** a small vertical scale (title→lede 9px, card-to-card 14px, section 22px,
  lede→toolbar 26px). App grid is `232px` sidebar + content; content padding `30px 34px 40px`.
- **Corners:** `6 / 9 / 13 / 18 / pill`. Checkboxes & nav 6, buttons & inputs 9, cards & tables 13,
  dialogs & the browser frame 18, all status/topbar pills 999.
- **Borders:** three hairline weights (`--border-soft` inside cards, `--border` default, `--border-strong`
  for checkbox/avatar outlines). Borders do most of the separation work; shadows are subtle.
- **Shadows:** just two — `--shadow-card` (resting cards) and `--shadow-pop` (popovers, dialogs, drawers,
  the bulk bar). No mid-tier elevations.
- **Cards:** `--surface` fill, 1px `--border`, 13px radius, `--shadow-card`. Hover lifts to a lighter
  surface, not a bigger shadow.
- **Backgrounds:** flat warm neutrals. No gradients except one functional radial glow behind the wizard
  modal and the CTA card. No textures, no illustration washes.
- **Motion:** one curve `cubic-bezier(0.32,0.72,0,1)`; hover ~120ms, fast 75ms, slow 300ms. Buttons press
  `translateY(1px)`. Entrances are transform-only (never hide content) and respect
  `prefers-reduced-motion`.
- **Transparency/blur:** the topbar and sticky doc headers use `backdrop-filter: blur(12px)` over an
  80–86% surface; scrims behind drawers/modals are a low-alpha warm ink.
- **Density:** information-dense but breathable — Linear-like. Tables use `min-width: 0` on every cell and
  wrap chips rather than horizontal-scroll.

## Iconography

- **Set:** [Lucide](https://lucide.dev) — 2px stroke, round caps/joins, 24px viewBox. The console's inline
  SVGs match Lucide's geometry; standardize on it. Rendered **16px** in nav/buttons, **22px** in feature /
  empty-state tiles. (The kit ships a small inline subset in `ui_kits/operator/shell.jsx` so the recreation
  is dependency-free; in the real app, import from `lucide-react`.)
- **Color:** icons inherit `currentColor` — `--muted` by default, `--fg` on hover, `--brand` only on
  active nav. Never multicolor, never filled.
- **No emoji, no unicode-as-icon** in the console.
- **Brand mark:** a barn pentagon with a centre-split door, drawn with `currentColor` so it themes.
  Assets in [`assets/`](assets/): `ladan-mark.svg` / `ladan-icon.svg` (mark), plus
  `docs/assets/ladan-logo-light.svg` / `-dark.svg` (legacy wordmark). The wordmark in this system is set in
  Schibsted Grotesk 800 (see the Logo card), not the Inter baked into the legacy files.

---

## Using the system

Consumers link **one file**:

```html
<link rel="stylesheet" href="styles.css" />
```

`styles.css` is `@import`-only and reaches every token, font, base rule, and component stylesheet. The
whole token block is one file — `tokens/tokens.css` — so the app can import it verbatim into `globals.css`
and never maintain a second, diverging list. Toggle
dark mode with `data-theme="dark"` on `<html>` (the tokens also respond to a `.dark` class for shadcn
parity). Components are React primitives that reference the CSS classes — see each component's
`.prompt.md`.

## Index / manifest

| Path                     | What it is                                                                                                                                                                                                        |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `styles.css`             | Global entry point (`@import`-only).                                                                                                                                                                              |
| `fonts.css`              | Google Fonts CDN import (Schibsted Grotesk · IBM Plex Sans · IBM Plex Mono).                                                                                                                                      |
| `tokens/tokens.css`      | **Single canonical token block** — warm-neutral palette + brand + status, type roles, radii, shadows, spacing, motion, layout. Light + dark, with shadcn aliases. Imported verbatim into the app's `globals.css`. |
| `base.css`               | Reset, body/heading defaults, `.mono` / `.tnum` / `.eyelabel`.                                                                                                                                                    |
| `components/buttons/`    | `Button`, `IconButton`, `SplitButton` (+ pills, kbd).                                                                                                                                                             |
| `components/badges/`     | `Badge`, `StatusTag` (the one status scale), `ScopeChip`.                                                                                                                                                         |
| `components/forms/`      | `Input`, `SearchField`, `Checkbox`, `ToggleRow`, `CopyField`.                                                                                                                                                     |
| `components/data/`       | `KpiCard`, `SectionCard`, `FilterChip`, `BulkActionBar`, `Tabs` (+ DataTable CSS).                                                                                                                                |
| `components/feedback/`   | `Alert`, `Callout`, `EmptyState`.                                                                                                                                                                                 |
| `components/app/`        | App-shell CSS (frame, sidebar, topbar, page/entity header, wizard, drawer).                                                                                                                                       |
| `guidelines/`            | Foundation specimen cards (Colors · Type · Spacing · Brand).                                                                                                                                                      |
| `ui_kits/operator/`      | Interactive operator console — Översikt, Åtkomst (+wizard, +bulk), Insikter (+drawer), Utvärdering, Öppna data. Open `index.html`.                                                                                |
| `IMPLEMENTATION.md`      | **Claude Code brief** for building this into the real `Oddly-Even/ladan` Next.js app.                                                                                                                             |
| `SKILL.md`               | Agent-skill manifest (works in Claude Code / downloadable).                                                                                                                                                       |
| `docs/PRODUCT_README.md` | The product README (what Ladan is, MCP servers, deployment).                                                                                                                                                      |

## Caveats

- **Fonts** load from Google Fonts CDN. To lock builds offline, swap `fonts.css` for `@font-face` + the
  three font files and flag it.
- **Icons** in the kit are a hand-picked inline Lucide subset for zero-dependency rendering; the production
  app should use `lucide-react`.
- The **DataTable** is shipped as CSS + structural classes (not a stateful React component) — sorting,
  grouping, and selection behaviour is specified in `IMPLEMENTATION.md`, not implemented here.

> **Share setting:** set this file's type to **Design System** in the Share menu so the rest of the org can
> view and consume it.
