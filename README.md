# eneo-knowledge

Centralized, dedup-aware crawler + knowledge service that exposes content to [eneo](https://github.com/eneo-ai/eneo) via one MCP server per user-defined "collection".

Single-tenant per deployment. All-TypeScript single Next.js app. Crawlee (crawling) + BullMQ (jobs) + `@modelcontextprotocol/sdk` (MCP server) + Drizzle ORM + pgvector + Vercel AI SDK.

## Quickstart

Prereqs: Docker, Docker Compose v2.20+, VS Code with the Dev Containers extension.

```bash
# 1. Open the repo in VS Code
code .

# 2. F1 → "Dev Containers: Reopen in Container"
#    (or: docker compose -f .devcontainer/docker-compose.yml up -d --build)

# 3. Inside the dev shell:
bun install
bun run db:migrate

# 4. Run the app + worker (two terminals or backgrounded)
bun run dev          # Next.js on http://localhost:3000
bun run worker:dev   # BullMQ worker
```

## Required environment

Create `.env` at the repo root (this file is gitignored). Generate the secrets with `openssl`:

```bash
# 32-byte key, base64-encoded — wraps API keys + basic-auth creds at rest with AES-256-GCM
APP_ENCRYPTION_KEY=$(openssl rand -base64 32)

# Bearer that gates the operator REST routes
ADMIN_SECRET=$(openssl rand -hex 32)
```

Full env reference:

| Variable             | Required | Default                                                | Purpose                                                                                  |
|----------------------|----------|--------------------------------------------------------|------------------------------------------------------------------------------------------|
| `DATABASE_URL`       | yes      | `postgres://eneo:eneo@postgres:5432/eneo_knowledge`    | Postgres (with pgvector). Pre-set in the devcontainer.                                   |
| `REDIS_URL`          | yes      | `redis://redis:6379`                                   | BullMQ broker. Pre-set in the devcontainer.                                              |
| `APP_ENCRYPTION_KEY` | yes      | —                                                      | 32 raw bytes (base64). Used for AES-256-GCM at rest. Losing this = re-enter every secret.|
| `ADMIN_SECRET`       | yes      | —                                                      | `Authorization: Bearer <secret>` gate on `/api/...` operator routes.                     |
| `PUBLIC_BASE_URL`    | no       | `http://localhost:3000`                                | Used when returning the MCP endpoint URL on collection creation.                         |

## Architecture

See the approved plan at `/Users/alexander/.claude/plans/quirky-wondering-backus.md` and the prior plan at `/Users/alexander/.claude/plans/i-have-an-idea-sprightly-hickey.md` for the substantive design.

## Status

Phase 1 — tracer bullet. Crawl one URL into one Collection, expose `search_knowledge` over MCP, verify an eneo assistant grounds an answer in retrieved chunks.
