# CLAUDE.md

## Execution environment

The app runs inside the `ladan-dev` devcontainer. Claude Code runs on the host, outside the container. **All project commands must be executed via `docker exec`** — running `bun` / `node` / tests directly on the host produces misleading errors (modules not found, postgres connection refused).

```sh
docker exec ladan-dev bash -lc "cd /workspace && bun run <script>"
```

Sister containers:

- `ladan-postgres-1` — `docker exec ladan-postgres-1 psql ...`
- `ladan-redis-1`
- `ladan-minio-1`
- `ladan-jaeger-1`

The `eneo_devcontainer-*` containers belong to a separate repo — ignore them.

### Devcontainer lifecycle

Do NOT run `docker compose up` / `docker compose restart`. When `docker-compose.yml` or `.devcontainer/docker-compose.yml` need changes, edit the files and hand off the restart — the user restarts manually so the IDE reattaches cleanly.

## Stack

All-TypeScript single Next.js App Router app — deliberate deviation from the Python `eneo` repo. Do not suggest Python sidecars; if a feature seems to need Python, raise it explicitly.

- Next.js App Router hosts UI + REST API + MCP route handlers
- BullMQ worker as sibling Node process (`src/workers/`)
- Drizzle ORM + `postgres` (postgres.js) + pgvector
- Crawlee `CheerioCrawler` (HTTP-only)
- `@modelcontextprotocol/sdk` with `WebStandardStreamableHTTPServerTransport`
- Vercel AI SDK (`ai` + `@ai-sdk/openai` + `@ai-sdk/anthropic`)
- `@langchain/textsplitters` `RecursiveCharacterTextSplitter`
- shadcn/ui + Tailwind + **bun** (package manager and runner) + Vitest

Package manager is **bun**, not pnpm or npm. Use `bun add`, `bun install`, `bun run`, `bunx`.

## Verification

Only invoke the scripts declared in `package.json`:

```sh
docker exec ladan-dev bash -lc "cd /workspace && bun run typecheck"
docker exec ladan-dev bash -lc "cd /workspace && bun run lint"
docker exec ladan-dev bash -lc "cd /workspace && bun run test"
docker exec ladan-dev bash -lc "cd /workspace && bun run format"
```

**Always go through the package.json scripts.** Do not invoke underlying binaries directly. Examples of what NOT to do:

- `docker exec ladan-dev bunx prettier --write .` → use `bun run format`
- `docker exec ladan-dev bunx eslint .` → use `bun run lint`
- `docker exec ladan-dev bunx tsc --noEmit` → use `bun run typecheck`
- `docker exec ladan-dev bunx vitest` → use `bun run test`

If a script is broken upstream (e.g. `next lint` removed in Next 16), report it and continue — typecheck + tests are the real gates. Do not improvise a replacement command.

`bun run format` is part of "step done", not a follow-up. Run it after typecheck + lint + tests pass. Do not use `format:check` in place — it only reports.

## Project posture

- **Not in production yet.** Hard-remove dead columns / fields / API shapes in the same PR as the new shape. No soft-deprecation, no `accepted-but-ignored` wrappers, no back-compat shims. The Eneo client is updated in lockstep.
- **Single-tenant per deployment.** Each org runs its own Ladan instance — no multi-tenant code paths.
- **Latest stable dependencies.** Install at the current stable release; do not pin to outdated majors. Never write the literal string `"latest"` as a version range — resolve to actual versions at install time and let Renovate float them.
- **Parent company is Oddly Even AB.** npm scope `@oddlyeven/*`, copyright "Oddly Even AB", contact `contact@oddlyeven.se`.
- **Prefer existing primitives over custom solutions.** Before building UI from scratch, check `src/components/ui/**` and the shadcn registry — install the primitive (`bunx shadcn@latest add <name>`) instead of hand-rolling a clone. Same rule for icons (lucide-react), date/number formatting (next-intl `useFormatter`), and forms (`react-hook-form` + `zod` via the existing `form.tsx`). A custom build is justified only when no primitive fits the requirement; when you do go custom, leave a one-line comment explaining the _why_ so reviewers don't strip it as duplication.

## Internationalization (i18n)

The operator UI ships in **Swedish (default) and English** via [`next-intl`](https://next-intl.dev). Every new user-facing string must be added to BOTH locale catalogs and pulled through a translation hook — hardcoded English strings will fail review.

**In scope** (must be translated):

- Everything under `src/app/[locale]/(app)/**` — operator pages, dialogs, cards, empty states, table headers
- `src/app/[locale]/login/**`
- Shared UI in `src/components/**` that exposes text props (`PageHeader`, `EmptyState`, button labels, etc.)
- User-visible `throw new Error(...)` strings returned from server actions in `src/app/actions/**`
- Page metadata (`generateMetadata` titles and descriptions)

**Out of scope** (English only — do not translate):

- `src/app/mcp/**`, `src/app/api/**`, `src/app/api-docs/**` — machine-readable routes have no locale prefix
- `src/lib/mcp/**` tool descriptions, `.describe()` calls on Zod input schemas, grounding-tool output
- `src/mcp-templates/**` template name + description (only used to label tools the LLM sees)
- OpenAPI document (`src/app/api/openapi.json`) and the Scalar UI at `/api-docs`
- User content (collection names, source titles, citation snippets) — reflects source material, not chrome

### How to add or change a UI string

1. Add the key to **both** `src/messages/sv.json` and `src/messages/en.json` under the namespace that matches the surface (e.g. `Collections.emptyState.title`, `Sidebar.nav.sources`, `Errors.providerHasModels`). Keep namespaces aligned with the directory structure.
2. Read it in the component:

   ```tsx
   // Server Component
   import { getTranslations } from "next-intl/server";
   const t = await getTranslations("Collections");
   return <h1>{t("header.title")}</h1>;

   // Client Component
   ("use client");
   import { useTranslations } from "next-intl";
   const t = useTranslations("CommandPalette");
   return <input placeholder={t("placeholder")} />;
   ```

3. For metadata, export `generateMetadata` (never the static `metadata` object) and call `getTranslations` inside it.
4. For dates / relative time / numbers, use next-intl's `useFormatter()` — never `toLocaleDateString` directly. Locale propagation is automatic.

### Routing and navigation

- New UI routes go under `src/app/[locale]/**`, never directly under `src/app/`.
- Use `Link`, `useRouter`, `usePathname`, `redirect` from **`@/i18n/navigation`**, never from `next/link` or `next/navigation`, for any in-app navigation. The wrappers prefix the active locale automatically.
- The next-intl middleware is composed inside `src/proxy.ts`. Adding a new public path? Update both `PUBLIC_UI_PATHS` (locale-stripped comparison) AND the auth gate logic.

### Translation register

- Swedish in Ladan targets municipal/eneo operators — formal but plain. Use _du_, not _ni_. Prefer existing eneo terminology where it exists.
- Do not Google-translate verbatim; rephrase if the literal translation would be unidiomatic.
- When you add a string you can't translate confidently, ship the English in both files and add a `TODO(i18n)` comment on the call site so it surfaces in review.

### Known gaps

- **Server-action error strings** in `src/app/actions/*.ts` are currently **untranslated** (English `throw new Error(...)` messages that surface as Sonner toasts). Most are internal-flavored ("X not found", FK violations) but some are operator-facing ("Provider has X embedding models registered — delete those first."). When touching one of these files, localize the user-facing throws via `await getTranslations("Errors")` and a key like `Errors.providerHasModels` with ICU pluralization.

## Git

Do NOT add `Co-Authored-By: Claude ...` trailers to commit messages. The user owns commit attribution.
