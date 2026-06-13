---
name: i18n-strings
description: Use when adding or changing any user-facing string under src/app/[locale]/**, src/components/** with text props, src/app/[locale]/login/**, or page metadata. Enforces dual-catalog updates (sv.json + en.json), the next-intl helpers, locale-aware navigation, and which surfaces are explicitly NOT translated.
---

# i18n strings

The operator UI ships in **Swedish (default) + English** via `next-intl`. Hardcoded English strings in scope routes fail review. CLAUDE.md is authoritative on policy — this skill is the concrete patterns.

## Dual-catalog rule

Every new key lands in **both** `src/messages/sv.json` AND `src/messages/en.json` in the same change, under the same namespace path. Mismatched catalogs cause runtime fallbacks that the user notices.

Namespace conventions match the directory tree:

- `Collections.*`, `McpServers.*`, `Sources.*` — feature pages
- `Sidebar.nav.*` — chrome
- `Auth.*` / `Auth.errors.*` — login surface
- `Common.*` — verbs reused everywhere (cancel/save/delete/close)
- `Errors.*` — translated `throw new Error(...)` messages

## Reading translations

Server component:

```tsx
import { getTranslations } from "next-intl/server";
const t = await getTranslations("Collections");
return <h1>{t("header.title")}</h1>;
```

Client component:

```tsx
"use client";
import { useTranslations } from "next-intl";
const t = useTranslations("CommandPalette");
return <input placeholder={t("placeholder")} />;
```

Dates/numbers/relative time:

```tsx
const f = useFormatter();
f.dateTime(row.createdAt, { dateStyle: "medium" });
```

Never `toLocaleDateString` directly — locale propagation breaks.

## Select labels — Base UI footgun (recurring bug)

`src/components/ui/select.tsx` wraps **Base UI** (`@base-ui/react/select`), not Radix. Base UI's `Select.Value` renders the **raw selected value** by default — it does NOT capture the chosen `SelectItem`'s text the way Radix does. So a bare `<SelectValue />` shows `document` / `precise` / a UUID in the trigger instead of the translated label.

**Rule: whenever the displayed label differs from the option value (always true for translated labels and for id-valued selects), pass a `(value) => label` render function to `SelectValue`.** Never ship a bare `<SelectValue />` on such a select.

```tsx
// ✅ enum with translated labels — map value → t(...)
<SelectValue>{(value: unknown) => t(`grain.${value as MatchGrain}`)}</SelectValue>

// ✅ id-valued select — look the label up in the options list; keep the placeholder
<SelectValue placeholder={t("modelPlaceholder")}>
  {(value: unknown) => models.find((m) => m.id === value)?.name ?? t("modelPlaceholder")}
</SelectValue>

// ❌ shows the raw value ("document", a UUID, …) in the trigger
<SelectValue />
```

A bare `<SelectValue />` is only acceptable when the option value IS the display text (rare). Default to the render-prop.

Page metadata: export an **async `generateMetadata`** (NOT a static `metadata` object) and call `getTranslations` inside. The locale prop is on the page params.

## Navigation imports — strict

Use these from `@/i18n/navigation`, never from `next/link` or `next/navigation`:

- `Link`
- `useRouter`
- `usePathname`
- `redirect`

The wrappers prefix the active locale automatically. A bare `next/link` href will produce a locale-less URL that the next-intl middleware then re-redirects — flickers in the browser and breaks deep links.

## Breadcrumbs — register the route or it shows the raw segment

The topbar breadcrumb (`src/app/[locale]/(app)/_components/topbar.tsx`) maps each path segment to a translation key via `SECTION_NAV_KEY`, then renders `Topbar.sections.<key>`. A segment with **no** `SECTION_NAV_KEY` entry falls back to its **raw, untranslated** value (e.g. the trail reads `costs` instead of `Kostnader`).

When you add a new top-level route under `src/app/[locale]/(app)/<segment>/`:

1. Add `<segment>: "<key>"` to `SECTION_NAV_KEY`.
2. Add `<segment>: "/<segment>"` to `SECTION_HREF` if the crumb should link to its index page.
3. Add `Topbar.sections.<key>` to **both** `sv.json` and `en.json` (reuse the sidebar `nav.*` label so the chrome stays consistent).

This is easy to miss because the page itself works fine — only the breadcrumb betrays the gap.

## Adding a new public path

When you add a route that should bypass auth (e.g. a new login flow page), update **both** in `src/proxy.ts`:

1. `PUBLIC_UI_PATHS` (locale-stripped comparison)
2. The auth gate logic

Missing either one will lock the page or leak it.

## In-scope vs out-of-scope

**In scope (translate):**

- `src/app/[locale]/(app)/**` — operator pages, dialogs, cards, empty states, table headers
- `src/app/[locale]/login/**`
- `src/components/**` text props (`PageHeader.title`, `EmptyState.description`, button labels)
- User-visible `throw new Error(...)` in `src/app/actions/**` that surface as Sonner toasts
- `generateMetadata` titles + descriptions

**Out of scope (English only — do not translate):**

- `src/app/mcp/**`, `src/app/api/**`, `src/app/api-docs/**` — machine-readable routes have no `[locale]` prefix
- `src/lib/mcp/**` tool descriptions
- `.describe()` calls on Zod input schemas
- Grounding-tool output (LLM-facing)
- `src/mcp-templates/**` (only labels tools the LLM sees)
- OpenAPI document (`src/app/api/openapi.json`) and the Scalar UI at `/api-docs`
- User content (collection names, source titles, citation snippets) — reflects source material

## Swedish register

- Formal but plain. Use **du**, not **ni**. Target audience is municipal/eneo operators.
- Prefer existing eneo terminology where it exists.
- Do not Google-translate verbatim — rephrase if the literal translation is unidiomatic.
- If you can't translate confidently, ship the English in both files and add a `TODO(i18n)` comment on the call site so it surfaces in review.

## Known gap

Server-action `throw new Error(...)` strings in `src/app/actions/*.ts` are **mostly untranslated**. Most are internal-flavored ("X not found", FK violations) but several are operator-facing and surface in Sonner toasts.

When you touch one of these files: localize the user-facing throws via:

```ts
const t = await getTranslations("Errors");
throw new Error(t("providerHasModels", { count: n }));
```

Add the matching `Errors.providerHasModels` key (with ICU pluralization where relevant) to both catalogs.
