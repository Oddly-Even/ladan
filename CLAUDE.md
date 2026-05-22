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
- shadcn/ui + Tailwind + **bun** (package manager and runner) + Vitest + testcontainers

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

## Git

Do NOT add `Co-Authored-By: Claude ...` trailers to commit messages. The user owns commit attribution.
