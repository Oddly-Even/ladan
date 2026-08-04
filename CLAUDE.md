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

### Devcontainer lifecycle

Do NOT run `docker compose up` / `docker compose restart`. When `docker-compose.yml` or `.devcontainer/docker-compose.yml` need changes, edit the files and hand off the restart — the user restarts manually so the IDE reattaches cleanly.

### Claude Code on the web (cloud sandbox)

The `docker exec ladan-dev …` pattern above is for the **local** devcontainer. In a Claude-Code-on-the-web session the container is ephemeral and the `ladan-dev` / `ladan-postgres-1` / `ladan-redis-1` / `ladan-minio-1` services do not exist — but `docker`, `bun`, `psql`, and `redis-cli` are all available directly on the sandbox host. Run scripts on the host (no `docker exec` wrapper) and bring up the backing services yourself as one-off containers, mirroring `.github/workflows/ci.yml`:

```sh
docker run -d --name pg -p 5432:5432 \
  -e POSTGRES_USER=ladan -e POSTGRES_PASSWORD=ladan -e POSTGRES_DB=ladan \
  pgvector/pgvector:pg16
docker run -d --name redis -p 6379:6379 redis:7-alpine
docker run -d --name minio -p 9000:9000 \
  -e MINIO_ROOT_USER=ladan -e MINIO_ROOT_PASSWORD=ladan-dev-only \
  minio/minio:latest server /data
# Wait for pg_isready, then create the MinIO bucket the file-ingest tests use:
aws --endpoint-url http://localhost:9000 s3 mb s3://ladan
```

Then export the same env vars CI uses (`DATABASE_URL`, `ADMIN_DATABASE_URL`, `TEST_DATABASE_URL`, `REDIS_URL`, `TEST_REDIS_URL`, `S3_ENDPOINT`, `APP_ENCRYPTION_KEY`, `ADMIN_SECRET`) — point everything at `localhost` — and run `bun install --frozen-lockfile && bun run db:migrate && bun run test` on the host. `ci.yml` is the canonical reference; keep it and this section in sync.

**`APP_ENCRYPTION_KEY` format.** Must be **32 raw bytes, base64-encoded** (typically a 44-character string ending in `=`). The config validator in `src/lib/config.ts` decodes it with `Buffer.from(v, "base64")` and rejects anything that isn't exactly 32 bytes — so `openssl rand -hex 32` (64 hex chars → decodes to 48 bytes), a 32-character ASCII passphrase (decodes to ~3 bytes), and a 32-char hex string (decodes to 24 bytes) all fail with `APP_ENCRYPTION_KEY must decode to exactly 32 bytes`. Generate one with:

```sh
export APP_ENCRYPTION_KEY=$(openssl rand -base64 32 | tr -d '\n')
```

For local sandboxes where the key is throwaway, you can reuse the deterministic CI key: `APP_ENCRYPTION_KEY=AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=`. Never reuse it in a real deployment — encrypted secrets in `secret_value` rows are unrecoverable if the key is lost or leaked.

## Stack

All-TypeScript single Next.js App Router app. Do not suggest Python sidecars; if a feature seems to need Python, raise it explicitly.

- Next.js App Router hosts UI + REST API + MCP route handlers
- BullMQ workers as sibling Node processes (`src/workers/`): `crawl`, `file-ingest`, `reconcile` (`bun run worker:reconcile:start`), and `migrate` (embedding-model migrations, `bun run worker:migrate:start`). `bun run workers:dev` boots all four under one process (`--watch`, prefixed output, signals the whole group on Ctrl+C so nothing is orphaned) — see `scripts/workers-dev.ts`.
- Drizzle ORM + `postgres` (postgres.js) + pgvector
- Crawlee `CheerioCrawler` (HTTP-only)
- `@modelcontextprotocol/sdk` with `WebStandardStreamableHTTPServerTransport`
- Vercel AI SDK (`ai` + `@ai-sdk/openai` + `@ai-sdk/anthropic`)
- `@langchain/textsplitters` `RecursiveCharacterTextSplitter`
- shadcn/ui + Tailwind + **bun** (package manager and runner) + Vitest

Package manager is **bun**, not pnpm or npm. Use `bun add`, `bun install`, `bun run`, `bunx`.

### Embeddings (two-tier store)

Vectors live in two tiers, managed in `src/lib/db/chunk-embedding-tables.ts`:

- **Tier 1 — `embedding_cache`**: a global, content-addressed cache keyed by `(model_key, sha256(passagePrefix ‖ chunk.text))` holding the model's native vector as portable `real[]`. Compute-once: an identical string is never re-embedded. Filled synchronously at ingest by `src/lib/indexer/embed-cached.ts` (`embedAllCached`). `model_key` is `embedding_model.seq` (a short stable handle).
- **Tier 2 — `ce_*` derived tables**: one per `(collection, model, dim, page.type)`, each `(chunk_id, vector(dim))` + HNSW. Built by the async **reconcile worker** (`src/lib/reconcile/**`, queue `reconcile`) by copying vectors out of Tier 1. A kNN hits exactly one table per (collection, type) — scope is the table identity, so search needs no membership join or model filter.

`page.type` (`e_service | web_page | file`) is set at write time and partitions Tier 2. Write paths fill Tier 1 then call `enqueueReconcileForCollections(...)`; membership changes (link/unlink/delete) do the same. `search_knowledge` takes an optional `types` config filter; `search_eservices` queries only `e_service` tables. The reconcile worker keeps Tier 2 in sync automatically — there is no manual re-sync UI. There are no legacy `chunk_embedding_{dim}` tables.

## Verification

Only invoke the scripts declared in `package.json`. In a local devcontainer session, wrap each one in `docker exec ladan-dev`; in a Claude-Code-on-the-web sandbox, run them directly on the host (see "Claude Code on the web" above).

```sh
docker exec ladan-dev bash -lc "cd /workspace && bun run typecheck"
docker exec ladan-dev bash -lc "cd /workspace && bun run lint"
docker exec ladan-dev bash -lc "cd /workspace && bun run test"
docker exec ladan-dev bash -lc "cd /workspace && bun run format"
```

### Test lanes (use the fast one while iterating)

The Vitest suite is split into two projects so you don't pay the full cost on every edit:

- **`bun run test:unit`** — the ~290 pure-logic tests (`tests/unit/**` + `src/**/__tests__/**`). No Postgres/Redis/MinIO, no `globalSetup`; runs in **~4 s**. Use this constantly while iterating on non-DB code.
- **`bun run test:changed`** — only the test files transitively affected by your working-tree changes (Vitest `--changed`, import-graph driven). No subsystem map to maintain. Use this after an edit to run "the relevant tests".
- **`bun run test:integration`** — the DB-backed `tests/integration/**` lane only.
- **`bun run test`** — the full gate (both projects). Run this once **before commit**, not on every edit.

The integration lane runs in **parallel**: each Vitest worker gets its own `ladan_test_<n>` database (cloned from a migrated template) + Redis logical-DB index, so files fan out across forks. Worker count is `TEST_WORKERS` (default 4, capped at 15). The full suite is ~55 s parallel vs ~3.5 min serial. CI sets `TEST_WORKERS=$(nproc)`. See `docs/development.md`.

**Always go through the package.json scripts.** Do not invoke underlying binaries directly. Examples of what NOT to do:

- `docker exec ladan-dev bunx prettier --write .` → use `bun run format`
- `docker exec ladan-dev bunx eslint .` → use `bun run lint`
- `docker exec ladan-dev bunx tsc --noEmit` → use `bun run typecheck`
- `docker exec ladan-dev bunx vitest` → use `bun run test`

If a script is broken upstream (e.g. `next lint` removed in Next 16), report it and continue — typecheck + tests are the real gates. Do not improvise a replacement command.

`bun run format` is part of "step done", not a follow-up. Run it after typecheck + lint + tests pass. Do not use `format:check` in place — it only reports.

## Project posture

- **Not in production yet.** Hard-remove dead columns / fields / API shapes in the same PR as the new shape. No soft-deprecation, no `accepted-but-ignored` wrappers, no back-compat shims. Downstream clients are updated in lockstep.
- **Single-tenant per deployment.** Each org runs its own Ladan instance — no multi-tenant code paths.
- **Latest stable dependencies.** Install at the current stable release; do not pin to outdated majors. Never write the literal string `"latest"` as a version range — resolve to actual versions at install time and let Renovate float them.
- **Parent company is Oddly Even AB.** npm scope `@oddlyeven/*`, copyright "Oddly Even AB", contact `contact@oddlyeven.se`.
- **Prefer existing primitives over custom solutions.** Before building UI from scratch, check `src/components/ui/**` and the shadcn registry — install the primitive (`bunx shadcn@latest add <name>`) instead of hand-rolling a clone. Same rule for icons (lucide-react), date/number formatting (next-intl `useFormatter`), and forms (`react-hook-form` + `zod` via the existing `form.tsx`). A custom build is justified only when no primitive fits the requirement; when you do go custom, leave a one-line comment explaining the _why_ so reviewers don't strip it as duplication.
- **NEVER use browser-native `alert()` / `confirm()` / `prompt()`.** They render the unstyled "localhost says" chrome and can't be translated, themed, or keyboard-managed. For confirmations from page-level UI (table rows, menus) use `ConfirmDialog` (`src/components/ui/confirm-dialog.tsx`). For confirmations triggered from INSIDE an open dialog, never stack a second modal — use `InlineConfirm` (`src/components/ui/inline-confirm.tsx`, GitHub-style: the action button is replaced in place by a prompt + cancel/confirm pair). Existing `confirm(...)` call sites are legacy debt — replace them when touching the file.

## Command layer (web UI + MCP share one model)

Operator operations live in a transport-agnostic **command layer** — `src/lib/commands/<resource>.ts` — that BOTH the web UI and the management MCP server call, so behaviour, validation, and audit can never drift (MVC: the server action and the MCP tool are two view layers over one model). See `docs/management-mcp.md`.

- A command takes an `AuthzContext` (`src/lib/auth/authz-context.ts`) + already-validated typed input, and owns the RBAC check (`authz.require`), `withAudit` (with the explicit actor from the context), and the service call. It does NOT parse, read the ambient session, or call `revalidatePath`.
- The two adapters build the `AuthzContext` and parse, then call the command:
  - **Web** — server actions in `src/app/actions/**`: `authzFromSession()` → `Schema.parse(raw)` → command → `revalidatePath`. Signatures stay stable so UI components don't change.
  - **MCP** — the management registry (`src/lib/mcp/tools/management/registry.ts`, one entry per op): `authzFromActor(ctx.actor)` → parse → command.
- The MCP `inputSchema` is **derived from the same Zod schema** the command validates with (`Schema.shape`, or an exported raw `*Shape` for `.refine`-wrapped schemas in `src/lib/schemas/**`) — never hand-written.
- **When adding a new operator capability**: add the command, then wire both the web action and a management registry entry to it. Do not put logic directly in the action.

## Documentation

**Every new user-facing feature ships with documentation in the same PR.** New templates, MCP server types, crawl types, model kinds, operator workflows, env vars, or auth surfaces are not "done" until the docs reflect them. This is a review gate, not a follow-up.

- Docs live in `docs/**` and are linked from the `README.md` "Documentation" index. Add the feature to an existing topic doc when one fits (e.g. retrieval → `docs/rag-retrieval-modes.md`, deployment → `docs/deploy.md`); create a new `docs/<topic>.md` and link it from the README index only when no existing doc fits.
- Match the house style of the existing docs: concise, technical, operator-facing, with a `Source:` pointer to the authoritative files (paths, not line numbers — they drift).
- New env vars go in `docs/configuration.md`; new runtime roles / worker queues go in `docs/deploy.md`.
- Docs are English-only (they are not part of the `next-intl` operator UI). The i18n rules below do **not** apply to `docs/**` or `README.md`.

## Design system

Design context lives in three layers — they complement, not compete:

- **`PRODUCT.md`** (repo root) — strategic context: register, users, positioning, brand personality, anti-references, design principles. Read it before any UI/UX decision.
- **`DESIGN.md`** (repo root) — the visual spec: palette, type roles, elevation, component doctrine, do's/don'ts. Generated from the real tokens; refresh with `/impeccable document` when the system drifts.
- **`ladan-design` skill** (`.claude/skills/ladan-design/`) — the canonical token source and operator UI kit (tokens/tokens.css mirrors `src/app/globals.css`), plus `IMPLEMENTATION.md` for building screens.

Core invariants (all three agree): warm-neutral tokens, Falu-oxide is wayfinding-only/never a button fill, tokens-only no raw hex, copy via `next-intl`, light + dark from the token swap. For design workflows (critique, polish, audit, live iteration), use the `impeccable` skill — it reads PRODUCT.md and DESIGN.md automatically.

The canonical token block lives in `src/app/globals.css` (`:root` + `.dark`) — it is the long-term source of truth and stays in lock-step with the skill's `tokens/tokens.css`. Do not fork a second `:root` color block, reintroduce `Inter` or marketing-site palettes, or add `dark:` variants in app code (both themes come entirely from the token swap; shadcn primitives' own opacity-tuning `dark:` utilities are the only exception).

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
5. For `<Select>` (our `src/components/ui/select.tsx` wraps **Base UI**, not Radix), `SelectValue` renders the **raw value** by default — a bare `<SelectValue />` shows `document` / a UUID in the trigger instead of the label. Whenever the label differs from the value (always for translated labels and id-valued selects) pass a `(value) => label` render function: `<SelectValue>{(v) => t(\`grain.${v}\`)}</SelectValue>`. See the i18n-strings skill.

### Routing and navigation

- New UI routes go under `src/app/[locale]/**`, never directly under `src/app/`.
- Use `Link`, `useRouter`, `usePathname`, `redirect` from **`@/i18n/navigation`**, never from `next/link` or `next/navigation`, for any in-app navigation. The wrappers prefix the active locale automatically.
- The next-intl middleware is composed inside `src/proxy.ts`. Adding a new public path? Update both `PUBLIC_UI_PATHS` (locale-stripped comparison) AND the auth gate logic.

### Translation register

- Swedish in Ladan targets municipal operators — formal but plain. Use _du_, not _ni_.
- **Collections are "kunskapsytor" (sing. "kunskapsyta") in Swedish UI, never "samlingar"/"samling".** The English domain term stays `collection`; only the `sv.json` label uses kunskapsyta. (Same spirit as the "Rerank" rule below.)
- Do not Google-translate verbatim; rephrase if the literal translation would be unidiomatic.
- When you add a string you can't translate confidently, ship the English in both files and add a `TODO(i18n)` comment on the call site so it surfaces in review.

### Known gaps

- **Server-action error strings** in `src/app/actions/*.ts` are currently **untranslated** (English `throw new Error(...)` messages that surface as Sonner toasts). Most are internal-flavored ("X not found", FK violations) but some are operator-facing ("Provider has X embedding models registered — delete those first."). When touching one of these files, localize the user-facing throws via `await getTranslations("Errors")` and a key like `Errors.providerHasModels` with ICU pluralization.

## Git

Do NOT add `Co-Authored-By: Claude ...` trailers to commit messages. The user owns commit attribution.
