# Local development

The canonical dev environment is a VS Code Dev Container. Everything (Bun, Node, Postgres+pgvector, Redis) runs inside the compose stack so the host stays clean.

## Prerequisites

- Docker + Docker Compose v2.20+ (OrbStack works)
- VS Code with the **Dev Containers** extension

## 1. Generate `.env.local`

`.env.local` is gitignored and holds the secret the app refuses to start without. Generate it once at the repo root:

```bash
cat > .env.local <<EOF
PUBLIC_BASE_URL="http://localhost:3001"
APP_ENCRYPTION_KEY=$(openssl rand -base64 32)

# S3-compatible object storage for file uploads. Devcontainer points at the
# bundled MinIO service; override these in production to target AWS/R2/B2.
S3_ENDPOINT=http://minio:9000
S3_REGION=us-east-1
S3_BUCKET=ladan
S3_ACCESS_KEY_ID=ladan
S3_SECRET_ACCESS_KEY=ladan-dev-only
EOF
```

`.devcontainer/docker-compose.yml` **also** injects `DATABASE_URL`, `REDIS_URL`, and the `S3_*` block with the values above, so the devcontainer works whether `.env.local` declares them or not. The redundant declaration here makes the file portable when you run the app outside the devcontainer.

> **Don't lose `APP_ENCRYPTION_KEY`.** It wraps provider API keys and basic-auth credentials at rest with AES-256-GCM. Rotate it and every stored secret needs to be re-entered.

## 2. Open in the dev container

```bash
code .
# F1 -> "Dev Containers: Reopen in Container"
```

First boot builds the image and starts `postgres` (pgvector/pg16) + `redis` (7-alpine) + `minio` (S3-compatible object storage) + `dev` (Bun on Debian). MinIO consoles at `http://localhost:9001` with `ladan` / `ladan-dev-only`.

Prefer the CLI? `docker compose -f .devcontainer/docker-compose.yml up -d --build` then `docker exec -it ladan-dev zsh`.

## 3. Install deps + migrate

Inside the dev shell:

```bash
bun install
bun run db:migrate
```

## 4. Run the app + workers

Two terminals. The workers run on separate BullMQ queues (crawl, file-ingest, reconcile, migrate, eval, exec) so no pipeline blocks the others, but one command boots all six:

```bash
bun run dev                    # Next.js on http://localhost:3001
bun run workers:dev            # all six workers (crawl + file-ingest + reconcile + migrate + eval + exec, --watch, prefixed output)
```

`workers:dev` runs each worker in its own process group and forwards Ctrl+C to all of them (graceful BullMQ drain, no orphaned processes). If you'd rather isolate one worker, run them individually instead:

```bash
bun run worker:crawl:dev       # BullMQ worker - crawl jobs (fetch + chunk + embed pages)
bun run worker:files:dev       # BullMQ worker - file-ingest jobs (extract + chunk + embed uploaded files)
bun run worker:reconcile:dev   # BullMQ worker - derived search-index reconciliation
bun run worker:migrate:dev     # BullMQ worker - embedding-model migrations
bun run worker:eval:dev        # BullMQ worker - evaluation runs (also drives the gap-mine + orphan-recovery sweeps)
bun run worker:exec:dev        # BullMQ worker - isolated code/SQL execution (only when EXEC_INLINE=false)
```

Log in to the operator UI at <http://localhost:3001/login> with `admin` / `admin`. The deployment ships seeded with that bootstrap account (flagged `must_change_credentials=true`), so first login redirects to `/login/change-credentials` to force a rotation. Override the seed via `LADAN_BOOTSTRAP_USERNAME` / `LADAN_BOOTSTRAP_PASSWORD` if you want a less-guessable starting point.

## 5. Bootstrap your first provider + collection

```bash
bun run cli   # interactive: register an embedding-model provider, create a Collection
```

Or use the operator UI under `/providers` and `/`.

## Day-to-day commands

| Command                             | What it does                                                                                                                                                                                                                     |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun run dev`                       | Next.js dev server on `:3001`                                                                                                                                                                                                    |
| `bun run workers:dev`               | All six workers (crawl + files + reconcile + migrate + eval + exec) in one process, `--watch`                                                                                                                                    |
| `bun run worker:crawl:dev`          | Crawl worker with `--watch` (Crawlee, page chunking + embedding)                                                                                                                                                                 |
| `bun run worker:crawl:start`        | Crawl worker without watch (production / smoke)                                                                                                                                                                                  |
| `bun run worker:files:dev`          | File-ingest worker with `--watch` (PDF/DOCX/MD/TXT extraction + embedding)                                                                                                                                                       |
| `bun run worker:files:start`        | File-ingest worker without watch                                                                                                                                                                                                 |
| `bun run worker:reconcile:dev`      | Reconcile worker with `--watch` (derived search-index tables)                                                                                                                                                                    |
| `bun run worker:reconcile:start`    | Reconcile worker without watch                                                                                                                                                                                                   |
| `bun run worker:migrate:dev`        | Migrate worker with `--watch` (embedding-model migrations)                                                                                                                                                                       |
| `bun run worker:migrate:start`      | Migrate worker without watch                                                                                                                                                                                                     |
| `bun run worker:eval:dev`           | Eval worker with `--watch` (evaluation runs + gap-mine/orphan sweeps)                                                                                                                                                            |
| `bun run worker:eval:start`         | Eval worker without watch                                                                                                                                                                                                        |
| `bun run worker:exec:dev`           | Exec worker with `--watch` (isolated code/SQL, `EXEC_INLINE=false`)                                                                                                                                                              |
| `bun run worker:exec:start`         | Exec worker without watch                                                                                                                                                                                                        |
| `bun run test`                      | Vitest, full suite (both projects, parallel, see note below)                                                                                                                                                                     |
| `bun run test:unit`                 | Pure-logic tests only (no DB/Redis/MinIO, ~4 s), the fast iteration lane                                                                                                                                                         |
| `bun run test:changed`              | Only tests affected by working-tree changes (`--changed`, import-graph)                                                                                                                                                          |
| `bun run test:integration`          | DB-backed `tests/integration/**` lane only                                                                                                                                                                                       |
| `bun run lint`                      | ESLint                                                                                                                                                                                                                           |
| `bun run typecheck`                 | `tsc --noEmit`                                                                                                                                                                                                                   |
| `bun run format`                    | Prettier write                                                                                                                                                                                                                   |
| `bun run db:generate`               | Drizzle Kit: diff schema, emit SQL migration                                                                                                                                                                                     |
| `bun run db:migrate`                | Apply pending migrations                                                                                                                                                                                                         |
| `bun run db:studio`                 | Drizzle Studio at <https://local.drizzle.studio>                                                                                                                                                                                 |
| `bun run db:reset-content -- --yes` | Dev-only: wipe ALL content (collections, sources, grants, services, usage, audit) and Redis; keeps users, model providers + models, and instance settings — test the fresh-deployment experience. MinIO objects are not deleted. |
| `bun run cli`                       | Operator CLI (`bootstrap`, provider/collection management)                                                                                                                                                                       |

### Working on the crawler (kravla)

The crawl engine is the separate [`@oddly-even/kravla`](https://github.com/Oddly-Even/kravla) package, not in-repo code. To iterate on crawler internals against Ladan, `bun link` a local kravla checkout (`bun link` in `kravla/packages/core`, then `bun link @oddly-even/kravla` in the Ladan workspace) and rebuild kravla (`bun run build`) after each change — Ladan consumes the built `dist/`. Normal development just uses the pinned published version; Renovate floats it.

### Test lanes and parallelism

The suite is split into two Vitest projects (`vitest.config.ts`):

- **`unit`**: pure logic in `tests/unit/**` + `src/**/__tests__/**`. No Postgres/Redis/MinIO and no `globalSetup`, so it runs in ~4 s. This is the lane to run while iterating.
- **`integration`**: the DB-backed `tests/integration/**`. It runs in **parallel**: each Vitest worker fork gets its own `ladan_test_<n>` database and Redis logical-DB index (`tests/setup-env.ts` + `tests/helpers/worker-db.ts`), so files fan out across forks without clobbering each other. The per-file `TRUNCATE` contract holds within each per-worker namespace. `tests/global-setup.ts` provisions the databases by migrating worker 1's DB once and cloning the rest with `CREATE DATABASE … TEMPLATE` (a fast file copy that carries the extensions). MinIO needs no per-worker split: every storage key is scoped by a `uuid()` id, so keys are globally unique and no test scans the whole bucket.

Worker count is `TEST_WORKERS` (default 4, capped at 15, because Redis exposes logical DBs 0-15 and index 0 is the dev worker's). The full suite is ~55 s parallel vs ~3.5 min serial. CI runs `TEST_WORKERS=$(nproc) bun run test`. While iterating, prefer `bun run test:unit` or `bun run test:changed`. Run the full `bun run test` before committing.

## Dev performance and memory budget

The dev container shares one Docker VM with Postgres, Redis and MinIO. The compose `mem_limit` (22g) sits above the VM's memory on purpose: it is a ceiling, not a reservation, so the VM's own size (~8 GiB by default in Docker Desktop) is the effective budget. The compose file caps the dev service at 8 CPUs so warmup and HMR never starve the sibling containers. The `NODE_OPTIONS=--max-old-space-size=3584` env in the compose file makes a runaway V8 heap fail with a readable heap error instead of an opaque OOM kill.

Turbopack persists its dev compiler cache to `.next/dev` (a named volume, native VM filesystem). Cold and warm numbers differ a lot, measured June 2026:

| Metric                              | Cold cache | Warm cache |
| ----------------------------------- | ---------- | ---------- |
| First compile of an operator page   | 2.3-5.0 s  | 0.8-1.8 s  |
| Fast Refresh after an edit          | ~125 ms    | ~125 ms    |
| `bun run build`                     | minutes    | ~15 s      |
| Dev server memory after a few pages | ~4.5 GiB   | ~3.1 GiB   |
| All `workers:dev` processes         | ~1.3 GiB   | ~1.3 GiB   |

The usual pairing of `bun run dev` plus `bun run workers:dev` fits the VM with room for compile spikes and `bun --watch` reloads. Running `bun run build` on top of both brushes the VM's budget and starts swapping. Stop the workers (or the dev server) before building inside the container.

To reproduce these numbers: start the dev server, watch `docker stats ladan-dev` in a second terminal, load a few operator pages in a logged-in browser, and read the per-request compile times from the dev log. For builds, `docker exec ladan-dev bash -lc "cd /workspace && time bun run build"`.

`next build` does **not** typecheck (`typescript.ignoreBuildErrors` in `next.config.mjs`). CI runs `tsc --noEmit` on every PR and `bun run typecheck` is the local gate, so the in-build check only duplicated them. A build that succeeds locally does not prove the types are clean.

If everything in the VM feels slow at once (tests, psql, the dev server), the VM is swapping: combined usage crossed its total memory. Stop one of the big consumers, or give the Docker VM more memory in Docker Desktop settings.

Source: `.devcontainer/docker-compose.yml`, `next.config.mjs`, `scripts/dev.ts`.

## Inspecting the MCP server

The [MCP Inspector](https://github.com/modelcontextprotocol/inspector) drives a running server interactively: list tools, call them, read resources, and (in its web UI) render the MCP Apps widgets a host like Claude Desktop would show.

`bun run mcp:inspect [slug]` wraps it, resolving the server URL (and any bearer) from `.mcp.json` so you don't retype them:

```bash
bun run mcp:inspect                                    # bare UI - pick a server in-browser
bun run mcp:inspect <slug>                             # UI prefilled to that server
bun run mcp:inspect <slug> --cli --method tools/list   # non-interactive CLI call
```

Run the UI on the **host**, not inside the container, so your browser can reach it. It reaches the dev server through the host-mapped `:3001`, so no extra ports are needed. `node_modules` is a container-only volume, so the Inspector binary isn't on the host. The wrapper falls back to `bunx` (pinned to the devDependency range) automatically, which downloads it on first run. (The `--cli` mode has no browser and runs either place, e.g. `docker exec ladan-dev bun run mcp:inspect <slug> --cli --method tools/list`.)

To render the MCP Apps widgets, point the Inspector at a service channel whose `resultUi` policy is on (see [MCP Apps](mcp-apps.md)) and call an app-bearing tool — `ask_user` works on every channel, `query_dataset` renders the tabular grid, `create_chart` the chart. Use the Inspector's light/dark toggle to verify the widget adopts the host theme. The slug must exist in `.mcp.json`. Run `bun run mcp:sync` to populate it. For api_key servers, UI mode can't prefill the header. The wrapper prints it for you to paste into the Authentication panel, while `--cli` mode wires it automatically.

One gotcha: hosts cache a tool's `ui://` resource for the life of the connection. After changing an app's HTML/CSS/bundle, **reconnect** (Inspector) or **restart** (Claude Desktop) to re-fetch. `bun run dev` rebuilds the bundle live, but an already-connected host keeps serving the old resource.

For the scripted, in-process variant used by tests, see the `mcp-inspector-testing` skill and `tests/integration/tabular-results-app.test.ts` / `ask-user-app.test.ts`.

## Working from the host

The global rule of thumb: commands run inside the container. From the host, use `docker exec`:

```bash
docker exec ladan-dev bun run test
docker exec ladan-dev bun run typecheck
```
