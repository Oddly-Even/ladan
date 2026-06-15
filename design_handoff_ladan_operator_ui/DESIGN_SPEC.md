# Ladan operator-UI — visual spec (pixel fidelity)

This is the **complete visual system** behind the redesign. Every value is taken verbatim from
the reference (`ladan-review.css`). Implement it as the source of truth — the per-view notes in
`PROMPT.md` describe _structure_; this file describes the _exact look_ (radii, the pill-shaped
topbar buttons, padding, spacing, type, shadows, motion).

The app is **shadcn/ui + Tailwind**, so wire these as CSS variables in `globals.css`
(`:root` + `.dark`) and map them onto the shadcn token names. Use **OKLCH** (already shadcn's
default in recent versions). Do not introduce raw hex in components — only in the token block.

---

## 1. Token block — drop into `globals.css`

```css
:root {
  /* ---- surfaces (warm neutral, hue ~78) ---- */
  --canvas: oklch(0.945 0.009 78); /* page background behind content */
  --background: oklch(0.962 0.008 78); /* sidebar + main panel (shadcn --background) */
  --card: oklch(
    0.985 0.009 78
  ); /* cards, table bg (shadcn --card / --popover) — warm white, chroma matches family */
  --popover: oklch(0.985 0.009 78);
  --surface-2: oklch(
    0.972 0.01 78
  ); /* table head, hovered row, chips (shadcn --secondary/--muted-bg) */
  --sunken: oklch(0.935 0.01 78);

  /* ---- text ---- */
  --foreground: oklch(0.235 0.012 60); /* primary text */
  --fg-2: oklch(0.38 0.012 60); /* secondary text / labels */
  --muted-foreground: oklch(0.55 0.012 65); /* muted */
  --faint: oklch(0.68 0.01 70); /* faint / placeholder / empty "—" */

  /* ---- borders (layered) ---- */
  --border-soft: oklch(0.915 0.008 78); /* hairlines inside cards/rows */
  --border: oklch(0.885 0.01 78); /* default border */
  --border-strong: oklch(0.83 0.012 70); /* checkbox/avatar outlines */
  --input: oklch(0.885 0.01 78);
  --ring: color-mix(in srgb, #7b2d26 34%, transparent);

  /* ---- primary = near-black warm (NOT colored) ---- */
  --primary: oklch(0.255 0.012 60);
  --primary-hover: oklch(0.32 0.012 60);
  --primary-foreground: oklch(0.98 0.004 78);

  /* ---- brand = Falu oxide red. Accent + wayfinding ONLY, never a button fill ---- */
  --brand: #7b2d26;
  --brand-strong: #5e211d; /* text on brand-soft */
  --brand-muted: color-mix(in srgb, #7b2d26 11%, transparent); /* active nav, scope chips */
  --brand-ring: color-mix(in srgb, #7b2d26 34%, transparent);

  /* ---- status ---- */
  --success: oklch(0.55 0.12 150);
  --success-soft: color-mix(in srgb, oklch(0.55 0.12 150) 16%, transparent);
  --warning: oklch(0.62 0.13 70);
  --warning-soft: color-mix(in srgb, oklch(0.72 0.14 70) 22%, transparent);
  --destructive: #c23b34;
  --destructive-soft: color-mix(in srgb, #c23b34 12%, transparent);

  /* ---- radius scale ---- */
  --radius-sm: 6px; /* checkboxes, nav items, small icon buttons */
  --radius: 9px; /* buttons, inputs, chip-filters */
  --radius-lg: 13px; /* cards, tables */
  --radius-xl: 18px; /* dialogs, browser-frame */
  --radius-pill: 999px; /* topbar pills, status pills, count chips */

  /* ---- shadows ---- */
  --shadow-card: 0 1px 2px oklch(0.2 0.02 60 / 0.04), 0 4px 16px oklch(0.2 0.02 60 / 0.05);
  --shadow-pop: 0 12px 40px oklch(0.2 0.02 60 / 0.14), 0 2px 8px oklch(0.2 0.02 60 / 0.08);

  /* ---- motion ---- */
  --ease: cubic-bezier(0.32, 0.72, 0, 1); /* fast 75ms · base 120ms · slow 300ms */
}

.dark {
  --canvas: oklch(0.155 0.006 65);
  --background: oklch(0.185 0.006 65);
  --card: oklch(0.222 0.006 65);
  --popover: oklch(0.222 0.006 65);
  --surface-2: oklch(0.205 0.006 65);
  --sunken: oklch(0.165 0.006 65);

  --foreground: oklch(0.95 0.004 78);
  --fg-2: oklch(0.82 0.006 78);
  --muted-foreground: oklch(0.66 0.01 70);
  --faint: oklch(0.52 0.01 70);

  --border-soft: oklch(1 0 0 / 0.06);
  --border: oklch(1 0 0 / 0.1);
  --border-strong: oklch(1 0 0 / 0.17);
  --input: oklch(1 0 0 / 0.1);

  --primary: oklch(0.95 0.004 78); /* inverts: light pill, dark text */
  --primary-hover: oklch(0.86 0.004 78);
  --primary-foreground: oklch(0.2 0.006 65);

  --brand: #d08a7d;
  --brand-strong: #e0a094;
  --brand-muted: color-mix(in srgb, #d08a7d 18%, transparent);
  --brand-ring: color-mix(in srgb, #d08a7d 42%, transparent);

  --success: oklch(0.74 0.13 150);
  --success-soft: color-mix(in srgb, oklch(0.74 0.13 150) 20%, transparent);
  --warning: oklch(0.8 0.13 75);
  --warning-soft: color-mix(in srgb, oklch(0.8 0.13 75) 22%, transparent);
  --destructive: #f0837b;
  --destructive-soft: color-mix(in srgb, #f0837b 16%, transparent);

  --shadow-card: 0 1px 2px oklch(0 0 0 / 0.3), 0 4px 18px oklch(0 0 0 / 0.34);
  --shadow-pop: 0 18px 50px oklch(0 0 0 / 0.5), 0 2px 10px oklch(0 0 0 / 0.4);
}
```

Map into the shadcn Tailwind theme: `background→--background`, `card/popover→--card`,
`secondary/muted→--surface-2`, `foreground→--foreground`, `muted-foreground→--muted-foreground`,
`border→--border`, `primary→--primary`, `destructive→--destructive`, `ring→--ring`,
`--radius: 9px` (then `rounded-md`=9, add `rounded-sm`=6, `rounded-lg`=13, `rounded-xl`=18).
Add the non-shadcn tokens (`--brand*`, `--success*`, `--warning*`, `--fg-2`, `--faint`,
`--border-soft`, `--border-strong`, `--canvas`, `--surface-2`) as extended theme colors so you can
write `text-brand`, `bg-brand-muted`, `text-fg-2`, `border-soft`, `bg-success-soft`, etc.

## 2. Typography

Three families, loaded via next/font or `<link>`:

- **Display** — `Schibsted Grotesk` (500/600/700/800): all headings + big numerals. `letter-spacing: -0.01em` (titles `-0.02em`).
- **Body** — `IBM Plex Sans` (400/500/600): body text, buttons. Base `15px / line-height 1.55`.
- **Mono** — `IBM Plex Mono` (400/500/600): tokens, eyebrow labels, code, breadcrumbs, kbd, counts.

Exact roles:
| Element | Font | Size | Weight | Notes |
|---|---|---|---|---|
| Page title (`h1`) | display | 30px | 800 | `-0.02em` |
| Section card title (`h3`) | display | 16px | 600 | |
| Card/KPI big number | display | 38px | 700 | `-0.02em`, tabular |
| Body / lede | body | 14px | 400 | `--muted-foreground`, line-height 1.55 |
| Base body | body | 15px | 400 | line-height 1.55 |
| Button label | body | 14px | 600 | |
| Eyebrow label (KPI/section) | mono | 10.5px | 500 | uppercase, `letter-spacing 0.07–0.1em`, `--muted-foreground` |
| Table header | mono | 10.5px | 500 | uppercase, `0.07em` |
| Token / code | mono | 12–13px | 400 | |
| Nav item | body | 13.5px | 400 (600 active) | |
| Topbar pill | mono | 12.5px | 400 | |
| Breadcrumb | mono | 12.5px | 400 | `--muted-foreground` |

## 3. Layout & spacing

- **App grid:** `grid-template-columns: 232px 1fr` (sidebar / main). Design width 1180–1260px.
- **Sidebar** (`--background`): padding `14px 12px`, right border `--border-soft`, flex column;
  user row pinned bottom with top border.
- **Topbar:** padding `11px 22px`, bottom border `--border-soft`, `gap: 12px`, items right-aligned.
- **Content area:** padding `30px 34px 40px`.
- **Vertical rhythm:** page-title → lede `9px`; lede → toolbar `26px`; toolbar → count `14px`;
  count → table `14px`; card-to-card `14px`; section blocks `22px`.
- **Grids:** KPI row `repeat(4,1fr)` gap `14px`; two-up dashboard `1fr 1fr` gap `14px`;
  annotation/notes `repeat(2,1fr)` gap `12px`.

## 4. Component specs (exact)

### Topbar pill buttons ← the rounded buttons you flagged

- `border-radius: 999px` (full pill), `padding: 6px 12px`, `gap: 7px`, mono `12.5px`.
- Default: `bg: --card`, `border: 1px solid --border`, `color: --fg-2`. Icon 14px.
- `kbd` shortcut chip inside: mono `10.5px`, `--faint`, `1px solid --border`, `radius 4px`, `padding 0 4px`.
- **Dark/primary pill** ("Assistent"): `bg: --primary`, `color: --primary-foreground`, transparent border; its kbd is `--primary-foreground` at 60% opacity.

### Sidebar nav item

- `padding: 7px 8px`, `radius: 6px`, `gap: 10px`, body `13.5px`, color `--fg-2`, icon 16px `--muted-foreground`.
- **Active:** `bg: --brand-muted`, `color: --brand-strong`, weight 600, icon `--brand`.
- Group label: mono `10.5px` uppercase `0.1em` `--faint`, padding `0 8px 6px`.
- User avatar: 26px circle, `bg --primary` / `color --primary-foreground`, display 12px/700.

### Buttons (`.btn`)

- Base: `radius 9px`, `padding 9px 15px`, body `14px`/600, `gap 8px`, `:active translateY(1px)`.
- **Primary:** `bg --primary`, `color --primary-foreground`, hover `--primary-hover`.
- **Ghost/outline:** transparent bg, `1px solid --border`, `color --fg-2`; hover `border-strong` + `bg --surface-2`.
- **Split button:** primary + caret; left radius `9 0 0 9`, caret `0 9 9 0` with a divider border.
- **Small** (catalog rows): `padding 6px 12px`, `13px`.

### Cards / section cards

- `bg --card`, `1px solid --border`, `radius 13px`, `box-shadow --shadow-card`.
- Section card padding `20px 22px`; KPI card padding `16px 17px 15px`, `min-height 132px`.
- Dialog / browser-frame radius `18px`; popovers use `--shadow-pop`.

### Filter toolbar

- Search: flex-1, `bg --card`, `1px solid --border`, `radius 9px`, `padding 9px 13px`, icon 15px, input body 13.5px.
- Chip-filter button: same surface/border, `radius 9px`, `padding 9px 13px`, `13px`, icon 14px muted.
- Count line below: mono `12px` `--muted-foreground`, margin-top 14px.

### DataTable

- Wrapper: `1px solid --border`, `radius 13px`, `overflow hidden`, `bg --card`.
- Column grid via CSS var `--cols` (header + rows + group all share it). Access list example:
  `36px minmax(160px,1.5fr) 96px minmax(148px,1.4fr) minmax(116px,1fr) 96px 126px 84px`.
- Header row: mono `10.5px` uppercase `0.07em` `--muted-foreground`, `bg --surface-2`, bottom `1px --border`, cell padding `11px 14px`. Numeric headers right-aligned.
- Group header: flex, `padding 9px 16px`, `bg --surface-2`, bottom `--border-soft`; name display 13px/600; count mono 11px in a pill (`bg --background`, `1px --border-soft`, radius pill, `padding 1px 8px`); trailing hairline `1px --border-soft`.
- Row: cell `padding 13px 14px`, bottom `1px --border-soft` (last none); hover `bg --surface-2`; selected `bg color-mix(--brand 5%, --card)`.
- **Every grid cell must set `min-width: 0`** (header + row cells). Without it, a cell's content (e.g. the scope chips) keeps its `min-content` width, forces the whole grid wider than its container, and the table's `overflow:hidden` (rounded corners) clips the right-hand columns + the `+N` chip. This is the #1 cause of overflow on this table.
- **Scope/tag cells:** the chip row is `display:flex; flex-wrap:wrap; gap:6px; min-width:0` so chips wrap to a second line inside the narrow column instead of overflowing. Cap at 2 chips + an always-visible `+N` overflow chip (the `+N` must never be the thing that clips). Each chip is `white-space:nowrap` so individual chips stay intact while the row wraps.
- Checkbox: 16px, `1.5px solid --border-strong`, `radius 5px`; checked `bg --primary` + white check; header indeterminate = dash.
- Right-aligned numeric cells: tabular figures; muted/zero values use `--faint`.

### Badges & chips

- **Scope chip** (`--brand-muted` bg, `--brand-strong` text): mono 11px, `padding 4px 8px`, `radius 6px`.
- **Overflow `+N` chip:** `--muted-foreground` on `--surface-2`, `1px --border-soft`.
- **Soft badge:** `bg --brand-muted`, `text --brand-strong`, mono 11px, `radius pill`, `padding 4px 10px`.
- **Neutral badge:** `bg --surface-2`, `text --muted-foreground`, `1px --border-soft`.

### Status (single `StatusBadge` scale)

- Quiet inline status (table): 7px dot + 13px label. Active dot `--success` with `0 0 0 3px --success-soft` ring; paused dot `--faint`.
- Pill status tag: mono 11px, `radius pill`, `padding 3px 9px`, 6px dot. `ok`=success-soft/success, `attn`=warning-soft/warning, `off`=surface-2/muted+border-soft, `err`=destructive-soft/destructive.

### KPI card

- eyebrow (mono 10.5px uppercase + 16px icon) → number (display 38px/700, `-0.02em`) → sub-line (12.5px muted, pushed to bottom).
- **Empty/zero state:** dimmed number in `--faint` + a mono caption + sub-line. Never a bare "—".

### Alert banner (warning)

- `bg --warning-soft`, `1px solid color-mix(--warning 32%)`, `radius 13px`, `padding 14px 18px`, `gap 14px`. 22px warning icon. Chips = pill `color-mix(--warning 14%, --background)` bg, `color-mix(--warning 30%)` border, count in mono `--warning`.

### CopyRow

- mono eyebrow label (10.5px uppercase) + box: `bg --background`, `1px --border`, `radius 9px`, `padding 10px..14px`; value mono 13px truncating; copy button 30px, `radius 6px`, `1px --border`, `bg --card`.

### CodeBlock

- `1px --border`, `radius 9px`, header bar `bg --surface-2` + copy button; `pre` mono 12.5px, line-height 1.7, `color --fg-2`; JSON keys `--brand-strong`, strings `--success`.

### Tabs (detail pages)

- Row with bottom `1px --border`; tab `padding 10px 15px`, body 14px/600, `--muted-foreground`; active `--foreground` + 2px `--brand` bottom border (`margin-bottom: -1px`).

### ToggleList row

- `padding 13px 2px`, bottom `1px --border-soft`, `gap 12px`. 19px checkbox (`1.5px --border-strong`, `radius 5px`; checked `--primary`+white check). Title 14px/600 + description 12.5px muted. Disabled = `opacity 0.45`.

### Callout

- `radius 13px`, `padding 15px 18px`. **danger:** `bg --destructive-soft`, `1px color-mix(--destructive 32%)`, lead `--destructive` 13.5px/600 + 15px icon, body 13px `--fg-2` indented 23px. **info:** `bg --surface-2`, `1px --border`.

### BulkActionBar (floating)

- `position: sticky; bottom: 16–20px`, centered. Pill: `bg --popover`, `1px --border-strong`, `radius pill`, `padding 6px 8px 6px 16px`, `--shadow-pop`. Count mono 13px/600; clear `X` 26px circle; divider `1px × 20px --border`; actions = ghost buttons `padding 7px 12px` 13px/600; destructive `--destructive`.

### Wizard

- Dialog `radius 18px`, `--shadow-pop`, grid `270px 1fr`. Stepper: 26px numbered dots, `1.5px --border-strong`; current = `--brand-muted` fill + `--brand-strong` + `0 0 0 3px --brand-ring` ring; done = `--brand` fill + white; connecting line `1.5px` between dots. Surface cards `1.5px` border, selected `--brand-ring` border + `--brand-muted` bg.

## 5. Motion

- Transitions use `--ease` = `cubic-bezier(0.32,0.72,0,1)`. Hover/state ~120ms, fast 75ms, slow 300ms.
- Button press `translateY(1px)`. Row/copy hover fades 110ms.
- Honor `prefers-reduced-motion` (the reference disables smooth scroll + entrance under it).

## 6. Fidelity bar

A view is done when, screenshotted in light **and** dark, it matches the matching "Vy" in
`Ladan - Designrunda (App-UI).html`: same radii (pill topbar buttons, 13px cards, 9px buttons),
same paddings/gaps, same type sizes/weights, same status colors, same empty-states. Diff against
the reference, don't approximate.
