---
name: Ladan Operator Console
description: Warm-neutral, Linear-grade operator UI with a Falu-oxide-red wayfinding accent — Swedish civic-infrastructure tooling.
colors:
  falu-oxide: "oklch(0.404 0.108 31)"
  falu-oxide-strong: "oklch(0.33 0.087 31)"
  falu-oxide-muted: "oklch(0.404 0.108 31 / 0.11)"
  alert-red: "oklch(0.565 0.176 26)"
  tag-teal: "oklch(0.47 0.13 195)"
  success-green: "oklch(0.55 0.12 150)"
  warning-amber: "oklch(0.62 0.13 70)"
  warning-amber-strong: "oklch(0.45 0.115 65)"
  warm-paper: "oklch(0.962 0.008 78)"
  warm-paper-bright: "oklch(0.985 0.009 78)"
  warm-canvas: "oklch(0.945 0.009 78)"
  warm-sunken: "oklch(0.935 0.01 78)"
  warm-ink: "oklch(0.235 0.012 60)"
  warm-ink-2: "oklch(0.38 0.012 60)"
  warm-muted: "oklch(0.52 0.012 65)"
  warm-faint: "oklch(0.68 0.01 70)"
  action-ink: "oklch(0.255 0.012 60)"
  action-ink-hover: "oklch(0.32 0.012 60)"
  hairline: "oklch(0.885 0.01 78)"
  hairline-strong: "oklch(0.83 0.012 70)"
  hairline-subtle: "oklch(0.915 0.008 78)"
typography:
  display:
    fontFamily: "Schibsted Grotesk, system-ui, sans-serif"
    fontSize: "30px"
    fontWeight: 800
    letterSpacing: "-0.02em"
  headline:
    fontFamily: "Schibsted Grotesk, system-ui, sans-serif"
    fontSize: "26px"
    fontWeight: 700
    letterSpacing: "-0.02em"
  title:
    fontFamily: "Schibsted Grotesk, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 600
  body:
    fontFamily: "IBM Plex Sans, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.55
  control:
    fontFamily: "IBM Plex Sans, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 600
  dense:
    fontFamily: "IBM Plex Sans, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 400
  meta:
    fontFamily: "IBM Plex Sans, system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 400
  micro:
    fontFamily: "IBM Plex Sans, system-ui, sans-serif"
    fontSize: "11px"
    fontWeight: 400
  label:
    fontFamily: "IBM Plex Mono, ui-monospace, monospace"
    fontSize: "10.5px"
    fontWeight: 500
    letterSpacing: "0.08em"
rounded:
  sm: "6px"
  lg: "9px"
  xl: "13px"
  "2xl": "18px"
  pill: "999px"
spacing:
  xs: "9px"
  sm: "14px"
  md: "22px"
  lg: "26px"
components:
  button-primary:
    backgroundColor: "{colors.action-ink}"
    textColor: "{colors.warm-paper-bright}"
    rounded: "{rounded.lg}"
    height: "36px"
  button-primary-hover:
    backgroundColor: "{colors.action-ink-hover}"
  input-field:
    backgroundColor: "{colors.warm-paper-bright}"
    textColor: "{colors.warm-ink}"
    rounded: "{rounded.lg}"
    height: "44px"
    padding: "0 16px"
  card:
    backgroundColor: "{colors.warm-paper-bright}"
    textColor: "{colors.warm-ink}"
    rounded: "{rounded.xl}"
  nav-item-active:
    backgroundColor: "{colors.falu-oxide-muted}"
    textColor: "{colors.falu-oxide-strong}"
    rounded: "{rounded.sm}"
  scope-chip:
    backgroundColor: "{colors.falu-oxide-muted}"
    textColor: "{colors.falu-oxide-strong}"
    rounded: "{rounded.pill}"
---

# Design System: Ladan Operator Console

## 1. Overview

**Creative North Star: "The Falu Barn"**

"Ladan" is the barn — Falu-red Swedish farm architecture as quiet civic infrastructure. Knowledge stored safely, painted once, built to last. The console renders that idea as a Linear-grade operator UI on warm paper: every surface and text token carries a low warm hue (~60–78 in OKLCH), so the greys read like paper and ink, never cold. The one brand color, Falu oxide red, is the barn paint — a wayfinding thread (active nav, scope chips, eyebrow labels, focus rings, links), never decoration and never a call-to-action fill.

The system explicitly rejects the generic SaaS dashboard (cream/gradient hero-metric templates, identical card grids, marketing chrome inside the app), the cold enterprise admin (careless grey density), and AI-vendor chrome (sparkle-gradient "AI magic" styling). Design serves repeated operator sessions: information-dense but breathable, with state — source health, queues, costs, reach — always visible. Light and dark are first-class; both themes come entirely from the token swap in `src/app/globals.css` (never `dark:` variants in app code).

**Key Characteristics:**

- Warm-neutral paper/ink surfaces, four-step text hierarchy (ink → ink-2 → muted → faint)
- Falu oxide red as wayfinding only; primary actions are warm near-black
- Hairline borders in three weights do the separation; exactly two shadow levels
- Schibsted Grotesk display, IBM Plex Sans body, IBM Plex Mono eyebrows
- Swedish-first sentence-case copy via next-intl; no emoji; intentional empty states
- One motion curve, transform-only entrances, reduced-motion respected

## 2. Colors

A restrained warm-neutral field where the only saturated voices are functional: oxide for identity, alert red for errors, teal for tags, green/amber for status.

### Primary

- **Falu Oxide** (`oklch(0.404 0.108 31)`, #7b2d26): the identity accent. Active nav indicator, scope chips, eyebrow labels, focus rings, link underlines, soft badges. Used at ~11% tint (`falu-oxide-muted`) for active/hover surfaces, full strength for icons-on-active and rings. **Never a button fill.** Dark theme lifts it to a dusty oxide (`oklch(0.685 0.072 34)`).
- **Falu Oxide Strong** (`oklch(0.33 0.087 31)`): the text tone on oxide-muted surfaces (active nav labels, chip text).
- **Action Ink** (`oklch(0.255 0.012 60)`): the primary-button fill — the operator UI's CTA is dark ink, not red. Hover lifts to `oklch(0.32 0.012 60)`.

### Secondary

- **Alert Red** (`oklch(0.565 0.176 26)`, #c23b34): destructive/error only. Deliberately brighter and more saturated than the oxide so the two reds never blur: oxide reads as identity, alert as error.
- **Tag Teal** (`oklch(0.47 0.13 195)`): categorical resource tags — a distinctly non-red hue so tags never read as wayfinding.
- **Success Green** (`oklch(0.55 0.12 150)`) / **Warning Amber** (`oklch(0.62 0.13 70)`): status pills, each with an alpha-tint muted twin. Amber **text on its own tint** takes `--warning-strong` (`oklch(0.45 0.115 65)`) — plain amber-on-amber lands at 2.8:1 and fails AA.
- **Kind Tints** (blue/teal/violet/slate around L 0.5): categorical crawl-kind badges, kept outside the status palette so kind and status pills can sit side by side.

### Neutral

- **Warm Paper** (`oklch(0.962 0.008 78)`): the app background; sidebar shares it (one flat surface, separated by a hairline).
- **Warm Paper Bright** (`oklch(0.985 0.009 78)`): cards, tables, popovers, inputs — the brightest layer still holds the family hue.
- **Warm Canvas** (`oklch(0.945 0.009 78)`) / **Warm Sunken** (`oklch(0.935 0.01 78)`): the page plane behind panels and recessed wells.
- **Warm Ink** (`oklch(0.235 0.012 60)`) → **Ink 2** (`oklch(0.38 0.012 60)`) → **Muted** (`oklch(0.52 0.012 65)`) → **Faint** (`oklch(0.68 0.01 70)`): the four-step text hierarchy. Muted sits at 0.52 so it clears 4.5:1 on the page plane (`--background`), not only on the brighter card surface. Faint is for placeholders and empty "—" glyphs only, never body copy — it is below AA by design and must never carry text a user has to read.
- **Hairlines** (`oklch(0.915/0.885/0.83 …)`): subtle (inside cards), default, strong (checkbox/avatar outlines).

### Named Rules

**The Barn-Paint Rule.** Falu oxide is wayfinding, not decoration: it marks where you are and what's in scope. It is prohibited as a button fill, a card outline at rest, or body text. If red is filling a rectangle you can click, it's wrong.

**The Two-Reds Rule.** Oxide (dark, desaturated) is identity; alert (bright, saturated) is error. They share a family and must never trade jobs.

**The Warm-Family Rule.** Every neutral — surface, text, border — carries hue 60–78. A chroma-0 grey anywhere in the console is a bug: the eye reads two temperatures.

## 3. Typography

**Display Font:** Schibsted Grotesk (system-ui fallback)
**Body Font:** IBM Plex Sans (system-ui fallback)
**Label/Mono Font:** IBM Plex Mono (ui-monospace fallback)

**Character:** Nordic and matter-of-fact. Schibsted Grotesk gives headings and numerals a confident civic voice; Plex Sans keeps running text plain and legible; Plex Mono marks the machine layer (eyebrows, tokens, breadcrumbs, code).

### Hierarchy

- **Display / page title** (800, 30px, -0.02em): one per page.
- **Headline / entity & section** (700–800, 26px, -0.02em): entity names and section heads.
- **KPI numeral** (700, 38px, -0.02em, tabular figures): dashboard numbers; always Schibsted, always `tnum`.
- **Title / card** (600, 16px): card and panel titles.
- **Body** (400, 15px, 1.55): the base reading size, set on `<body>`; ledes drop to 14px muted.
- **Control** (600, 14px): button labels and row/section titles; inputs run 15px in the 44px form tier.
- **Dense** (400, 13px): list rows, table cells, section ledes.
- **Meta** (400, 12px): supporting copy under a title, hints, counts, inline notes. The console's most-used step.
- **Micro** (400, 11px): the tightest supporting tier — mono technical values (endpoint URLs, slugs), chip meta.
- **Label / eyebrow** (mono 500, 10.5px, 0.08em, UPPERCASE): `FÖRESLAGEN ÅTGÄRD`, `STEG 2 / 4` — the only uppercase in the console.

### Named Rules

**The Whole-Step Rule.** The ramp is 30 / 26 / 16 / 15 / 14 / 13 / 12 / 11 / 10.5. There are no half-steps: a `12.5px` or `13.5px` is drift, not a decision. If two things need to differ and no step separates them, the difference belongs to weight or ink, not to a new size.

### Named Rules

**The Eyebrow Rule.** UPPERCASE exists only in mono eyebrow labels with wide tracking. Everything human-facing is sentence case — `Markera åtgärdad`, never Title Case.

**The Tabular Rule.** Numbers in tables and KPIs use tabular figures and locale-aware formatting (`1 248`, `12,40 kr`, `62 %`) via next-intl's `useFormatter`.

## 4. Elevation

**Borders draw, shadows whisper.** The console is flat by default: three hairline border weights do virtually all separation work, and depth is a two-plane affair — the paper plane (cards resting on canvas) and the floating plane (popovers, dialogs, drawers, the bulk bar). Card hover lifts to a lighter surface, not a bigger shadow. The topbar and sticky headers float via `backdrop-filter: blur(12px)` over an 80–86% surface; scrims are low-alpha warm ink.

### Shadow Vocabulary

- **Card** (`0 1px 2px oklch(0.2 0.02 60 / 0.04), 0 4px 16px oklch(0.2 0.02 60 / 0.05)`): resting cards and tables. Barely there — a settling, not a lift.
- **Pop** (`0 12px 40px oklch(0.2 0.02 60 / 0.14), 0 2px 8px oklch(0.2 0.02 60 / 0.08)`): popovers, dialogs, drawers, floating bars.

### Named Rules

**The Two-Shadow Rule.** There is no mid-tier elevation. If a surface needs more than `shadow-card`, it is floating and takes `shadow-pop`; nothing in between exists.

## 5. Components

Quiet and load-bearing: controls are sturdy and unadorned, with hierarchy from ink weight and hairlines, not color or elevation. All primitives are shadcn/ui (Base UI under the hood) themed by the token block; check `src/components/ui/**` before building anything custom.

### Buttons

- **Shape:** softly squared (9px radius); topbar/status buttons are pills (999px).
- **Primary:** warm near-black `action-ink` fill, paper-bright text, 36px tall, 14px/600 label. Never oxide red.
- **Hover / Focus:** fill lightens to `action-ink-hover`; press translates down 1px; focus shows the oxide-tinted ring (`oklch(0.404 0.108 31 / 0.34)`).
- **Destructive:** alert red fill, reserved for confirmed destructive actions.
- **Ghost / outline:** hairline border, ink text, transparent fill.

### Chips

- **Scope chips:** oxide-muted background, oxide-strong text, pill shape — they mark scope/wayfinding.
- **Filter chips & tags:** teal family for resource tags; kind badges use the categorical kind tints. Selected state uses the tint at higher alpha, never a solid saturated fill.

### Cards / Containers

- **Corner Style:** 13px radius (dialogs and the app frame: 18px).
- **Background:** `warm-paper-bright` on the `warm-canvas`/`warm-paper` plane.
- **Shadow Strategy:** `shadow-card` at rest; hover lifts the surface tone, not the shadow.
- **Border:** 1px default hairline; subtle hairline for internal dividers.
- **Internal Padding:** dense-but-breathable; card-to-card gap 14px, section rhythm 22px, content padding 30px 34px 40px.

### Inputs / Fields

- **Style:** the 44px form-field tier (`--control-h`, 16px horizontal padding, 15px text) for Input/Select/Textarea — a deliberate WCAG 2.5.8 target size. Buttons and toolbar search are a separate ~36px tier; never mix the tiers.
- **Focus:** oxide-tinted ring, hairline border remains.
- **Select:** always pass a `(value) => label` render function to `SelectValue` when the label differs from the value.
- **Error / Disabled:** alert-red border + message; disabled drops to muted ink, no fill change.

### Navigation

- **Sidebar** (232px): shares the page background, separated by a soft hairline. Items are 14px sans, muted ink at rest, ink on hover; the active item carries the oxide-muted surface, oxide-strong text, and the oxide left indicator — the strongest wayfinding moment in the app.
- **Topbar:** pill-shaped controls over a blurred surface.
- **Icons:** Lucide only — 2px stroke, `currentColor`, 16px in nav/buttons, 22px in feature tiles. Muted by default, ink on hover, oxide only on active nav. Never multicolor, never emoji.

### Empty States (signature)

Empty and zero states are written, intentional moments: they say why the surface is empty and offer the next action (`Inga körningar än` + `Kör utvärdering`). A bare "—" or "0" is prohibited; the faint text tone exists precisely for placeholder glyphs that have earned their place.

## 6. Do's and Don'ts

### Do:

- **Do** use tokens only — every color in app code is a `var(--…)` token from `src/app/globals.css`; both themes come entirely from the token swap.
- **Do** keep Falu oxide to wayfinding: active nav, scope chips, eyebrows, focus rings, links.
- **Do** route every user-facing string through next-intl (sv + en catalogs), sentence case, using the domain vocabulary verbatim (kunskapsyta, åtkomst, källkatalog, insikt).
- **Do** use the one motion curve `cubic-bezier(0.32, 0.72, 0, 1)` with the 75/150/300ms durations; transform-only entrances; `prefers-reduced-motion` alternatives always.
- **Do** use `ConfirmDialog` for page-level confirmations and `InlineConfirm` inside open dialogs.
- **Do** keep tables dense but breathable: `min-width: 0` on cells, wrapped chips, tabular figures.

### Don't:

- **Don't** build the "generic SaaS dashboard" — no cream/gradient hero-metric templates, identical card grids, or marketing chrome inside the app (PRODUCT.md anti-reference).
- **Don't** let it go "cold enterprise admin" — no chroma-0 greys, no careless Bootstrap-grade density (PRODUCT.md anti-reference).
- **Don't** add "AI-vendor chrome" — no sparkle-gradient AI styling, no vendor look-alike surfaces; downstream tools appear only when configured (PRODUCT.md anti-reference).
- **Don't** fill a button with Falu oxide, put raw hex in app code, or add `dark:` variants outside shadcn's own opacity tweaks.
- **Don't** use emoji or unicode-as-icon in the console; Lucide only.
- **Don't** ship a bare "—"/"0" empty state, browser-native `alert()`/`confirm()`/`prompt()`, or a `SelectValue` without a label renderer when values are ids.
- **Don't** invent a third shadow, a fourth border weight, or a second motion curve. If it needs more depth than the two-plane world provides, the layout is wrong.
