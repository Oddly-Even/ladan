---
name: ladan-design
description: Use this skill to generate well-branded interfaces and assets for the Ladan operator console, either for production code or throwaway prototypes/mocks. Contains the design guidelines, OKLCH tokens, type, fonts, brand assets, reusable React components, and a full operator UI kit. Ladan is a self-hosted MCP knowledge service by Oddly Even; its console is a warm-neutral, Linear-grade operator UI with a Falu-oxide-red wayfinding accent.
user-invocable: true
---

Read the `README.md` file within this skill first — it carries the system in one paragraph, the content
fundamentals, the visual foundations, the iconography rules, and the manifest. Then explore the other
files as needed:

- **`styles.css`** — the single entry point. Link it and you get every token, font, base rule, and
  component stylesheet. Toggle dark mode with `data-theme="dark"` (or `.dark`) on `<html>`.
- **`tokens/tokens.css`** — the single canonical token block (warm-neutral palette + Falu-oxide brand +
  status, type roles, radii, shadows, spacing, motion; light/dark; shadcn aliases). The app imports this one
  file verbatim into `globals.css`.
- **`components/<group>/`** — reusable React primitives; read each `*.prompt.md` for "what & when" + a usage
  example, and `*.d.ts` for the props contract.
- **`guidelines/`** — foundation specimen cards (Colors · Type · Spacing · Brand).
- **`ui_kits/operator/`** — the full interactive operator console (Översikt, Åtkomst + wizard + bulk,
  Insikter + drawer, Utvärdering, Öppna data). Open `index.html`; use it as the visual source of truth.
- **`IMPLEMENTATION.md`** — phased Claude Code brief for building this into the real `Oddly-Even/ladan`
  Next.js app (shadcn/Tailwind/next-intl, light/dark, tokens-only, copy via next-intl).

Non-negotiables when designing with this brand:

- Warm-neutral surfaces and text (low hue ~60–78) — greys read like paper/ink, never cold.
- **Falu oxide red `#7b2d26` is wayfinding only** (active nav, scope chips, eyebrow labels, focus rings,
  links) — **never a button fill**. Primary actions are warm near-black. Destructive is the brighter
  `#c23b34`.
- Schibsted Grotesk (display/numerals) · IBM Plex Sans (body) · IBM Plex Mono (labels/tokens/code).
- Radii 6/9/13/18/pill; two shadow levels; one motion curve; light + dark first-class.
- Lucide icons, 2px stroke, `currentColor`; no emoji in the console. Copy is Swedish-first, sentence case,
  UPPERCASE only for mono eyebrows. Empty/zero states are intentional — never a bare "—"/"0".

If creating visual artifacts (slides, mocks, throwaway prototypes), copy assets out of `assets/` and create
static HTML that links `styles.css`. If working on the production app, copy the tokens into `globals.css`
and follow `IMPLEMENTATION.md`. If the user invokes this skill with no other guidance, ask what they want to
build, ask a few focused questions, then act as an expert Ladan designer who outputs HTML artifacts _or_
production code depending on the need.
