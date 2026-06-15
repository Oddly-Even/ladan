---
name: ladan-design-system
description: Use when building or restyling any operator-UI surface under src/app/[locale]/** or src/components/** — pages, cards, tables, dialogs, badges, buttons, forms. Defines the token system, the spec→shadcn name mapping, the radius/type scales, and the per-component measurements so new UI matches the design handoff instead of drifting. Pairs with wcag-a11y (accessibility) and i18n-strings (copy).
---

# Ladan design system

The operator UI follows a fixed visual system. The design handoff —
`design_handoff_ladan_operator_ui/DESIGN_SPEC.md` (distilled) + `ladan-review.css` (the literal
reference stylesheet) — is the visual source of truth, but it is **kept locally only and gitignored**
(not committed), so it may be absent in a fresh checkout. The committed source of truth that ships
with the repo is `src/app/globals.css` (tokens) plus the shared primitives. Match these values
exactly — do not approximate, and do not invent new tokens/colors per surface.

## The one hard rule: tokens only

- Use semantic classes only: `bg-background` `bg-card` `bg-surface-2` `bg-canvas` `text-foreground`
  `text-fg-2` `text-muted-foreground` `text-faint` `text-brand` `text-brand-strong` `border-border`
  `border-border-subtle` `border-border-strong` `text-destructive` `bg-brand-muted`
  `bg-success-muted` `bg-warning-muted` `bg-destructive-muted`, plus `Badge`/`Button`/`StatusBadge` variants.
- **Hex / raw OKLCH live ONLY in the `globals.css` token block.** In components, no `#hex`, no
  `bg-[#…]`, and no `dark:` (theme differences live in the token block — light/dark resolve through
  the same class). The `intric/no-raw-color` ESLint rule enforces this and must stay green.
- `color-mix(in srgb, var(--token) …)` in a class is allowed (it references a token, not a literal).

## Token names: spec shorthand → codebase name

The handoff uses short aliases; the codebase uses shadcn-conventional names. Same values, different
labels. When reading the spec, translate:

| DESIGN_SPEC / ladan-review.css      | codebase token (use this)                                   |
| ----------------------------------- | ----------------------------------------------------------- |
| `--bg`                              | `--background`                                              |
| `--surface`                         | `--card` / `--popover` / `--surface-1`                      |
| `--surface-2`                       | `--surface-2` (also `--muted` / `--secondary` / `--accent`) |
| `--sunken`                          | `--surface-sunken`                                          |
| `--fg`                              | `--foreground`                                              |
| `--fg-2`                            | `--fg-2`                                                    |
| `--muted`                           | `--muted-foreground`                                        |
| `--faint`                           | `--faint`                                                   |
| `--border-soft`                     | `--border-subtle`                                           |
| `--brand-soft`                      | `--brand-muted`                                             |
| `--brand-strong`                    | `--brand-strong` (text tone on brand-muted surfaces)        |
| `--danger` / `--danger-soft`        | `--destructive` / `--destructive-muted`                     |
| `--success-soft` / `--warning-soft` | `--success-muted` / `--warning-muted`                       |

Project-only families NOT in the spec but in active use — keep them: `--tag*` (categorical resource
tags, teal), `--kind-*` (crawl-kind tints), `--chart-*`.

**Surface layering.** Sidebar and main content are ONE continuous surface — both `bg-background`
(reference: `.side` and `.main` are both `var(--bg)`). Depth comes from cards/tables/panels being
*lighter* on top (`bg-card`, 0.985), not from a darker content area. `bg-canvas` (`--canvas`, 0.945)
is the spec's "page behind the frame" tone and has no panel in the full-bleed app — do NOT use it as
the content/main background (it makes the sidebar and content read as two different temperatures).

**Brand is wayfinding only**, never a button fill: active nav, links, focus rings, soft badges,
chips, the active tab underline. Primary buttons/CTAs are near-black `--primary` (inverts to
near-white in dark). A red-filled CTA is wrong.

## Radius scale (9px base)

`--radius: 0.5625rem` (9px). The `@theme inline` multipliers give:

| class          | px   | use                                                       |
| -------------- | ---- | --------------------------------------------------------- |
| `rounded-sm`   | ~6   | checkboxes, nav items                                     |
| `rounded-md`   | ~7   | small controls                                            |
| `rounded-lg`   | 9    | buttons, inputs, code blocks                              |
| `rounded-xl`   | ~13  | cards, tables                                             |
| `rounded-2xl`  | ~16  | dialogs                                                   |
| `rounded-full` | pill | topbar pills, badges, status pills, count chips, bulk bar |

## Typography (DESIGN_SPEC §2)

Three families via `next/font`: `font-heading` (Schibsted Grotesk, display), `font-sans`
(IBM Plex Sans, body, default), `font-mono` (IBM Plex Mono, labels/code). Base body 15px / 1.55.

| role                             | classes                                                                                 |
| -------------------------------- | --------------------------------------------------------------------------------------- |
| Page title (`PageHeader` h1)     | `font-heading text-[30px] font-extrabold tracking-[-0.02em]`                            |
| Section card title (`CardTitle`) | `font-heading text-base font-semibold`                                                  |
| KPI big number                   | `font-heading text-[38px] font-bold tracking-[-0.02em] tabular-nums`                    |
| Lede / subtitle                  | `text-[14px] text-muted-foreground leading-[1.55]`                                      |
| Button label                     | `text-sm font-semibold` (14/600)                                                        |
| Eyebrow / table header           | `font-mono text-[10.5px] font-medium uppercase tracking-[0.07em] text-muted-foreground` |
| Nav group label                  | `font-mono text-[10.5px] uppercase tracking-[0.1em]` faint                              |
| Token / code                     | `font-mono text-[12.5px]`                                                               |
| Nav item                         | `text-[13.5px]` (600 active)                                                            |
| Topbar pill / breadcrumb         | `font-mono text-[12.5px]`                                                               |

## Component measurements (DESIGN_SPEC §4)

Most of these already live in the shared primitive — reuse it, do not re-roll. Build on:
`src/components/ui/{button,card,badge,data-table,table,status-badge,callout,toggle-list,copy-row,page-header,empty-state,tabs}.tsx`,
`src/components/ai-elements/code-block.tsx`,
`src/app/[locale]/(app)/_components/{bulk-action-bar,wizard,app-sidebar,topbar}.tsx`.

Key numbers if you build something new:

- **Cards**: `bg-card border` radius 13 + `shadow-card`; section padding `20/22`; KPI card
  `min-h-[132px]`, padding `16/17/15`, eyebrow → 38px number → sub `mt-auto`.
- **DataTable**: keep the accessible `<table>` (do not convert to CSS grid). Row cells `13/14`,
  header `11/14` mono on `surface-2`, group header `surface-2` + neutral count pill + hairline,
  row hover `surface-2`, selected `~5% brand` tint. Put `min-w-0` on any in-cell flex container and
  `flex-wrap` chip clusters so chips wrap instead of clipping (the card wrapper is `overflow-hidden`).
- **StatusBadge** is the single source of truth for status: tones `positive|warning|negative|neutral`.
  Dot appearance = 7px dot + 13px label; active (positive) dot carries a `shadow-[0_0_0_3px_var(--success-muted)]` glow.
- **Chips**: scope chip `font-mono text-[11px] rounded-[6px] px-2` soft (`brand-strong` text);
  `+N` overflow chip neutral `bg-surface-2 text-muted-foreground border-border-subtle`.
- **Callout**: radius 13, padding `15/18`; danger `bg-destructive-muted` + `border-destructive/30`;
  info `bg-surface-2`.
- **BulkActionBar**: floating pill, `bg-popover border-border-strong shadow-pop rounded-full`,
  padding `6/8/6/16`, count `text-[13px] font-semibold`.
- **Detail tabs**: underline style (`TabsList variant="line"`), active = `text-foreground` + 2px
  `--brand` underline.
- **Sidebar**: 232px; nav item `rounded-sm px-2 py-[7px] gap-2.5 text-[13.5px]`, active
  `bg-brand-muted` + `brand-strong` text + `brand` icon; group label mono 10.5/0.1em.
- **Empty/zero states**: never a bare "—" or "0". Use `EmptyState` (icon + one sentence on _why_ +
  optional action) or a faint dimmed value with a mono caption.

## Motion

Transitions use `ease-[var(--ease-out-quart)]` (`cubic-bezier(0.32,0.72,0,1)`), ~120ms base.
Button press `active:translate-y-px`. Honor `prefers-reduced-motion`.

## Before you ship UI

1. No raw colors / no `dark:` in components (`bun run lint` green).
2. Reused the primitive instead of re-rolling its markup.
3. Status via `StatusBadge`; empties via `EmptyState`.
4. Strings through `next-intl` (see [i18n-strings]); a11y per [wcag-a11y].
5. Eyeball light **and** dark — both must resolve through tokens.
