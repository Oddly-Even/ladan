# Ladan

Centralized, dedup-aware crawler + knowledge service that exposes content over MCP. Built by [Oddly Even](mailto:contact@oddlyeven.se); the first consumer is [eneo](https://github.com/eneo-ai/eneo), but Ladan stands on its own and can back any host that speaks MCP. Two MCP server templates ship today:

- **`knowledge`** — operator pins Collections; one or more `search_knowledge` tools surface the retrievable corpus. Collections combine crawled web pages **and** operator-uploaded files (PDF/DOCX/Markdown/TXT) into a single ranked search.
- **`file-workbench`** — ad-hoc file Q&A and summarization. The LLM ingests files via `ingest_urls` (MCP-canonical, batches up to 20 URLs per call). Hosts that lack their own file storage (eneo) stage bytes through `POST /api/uploads` first and inject the staging URL into the LLM context; `ingest_urls` short-circuits to consume them server-internally. Files index against an embedding model, then `qa` / `summarize` / `list_files` / `delete_file` operate on `file_id`s.

Single-tenant per deployment. All-TypeScript single Next.js app. Crawlee (crawling) + BullMQ (jobs) + `@modelcontextprotocol/sdk` (MCP server) + LangGraph (file-workbench `qa` + `summarize` graphs) + Drizzle ORM + pgvector + Vercel AI SDK + S3-compatible object storage (MinIO in dev).

## Local development

The canonical dev environment is a VS Code Dev Container. Everything (Bun, Node, Postgres+pgvector, Redis) runs inside the compose stack so the host stays clean.

### Prerequisites

- Docker + Docker Compose v2.20+ (OrbStack works)
- VS Code with the **Dev Containers** extension

### 1. Generate `.env.local`

`.env.local` is gitignored and holds the two secrets the app refuses to start without. Generate them once at the repo root:

```bash
cat > .env.local <<EOF
PUBLIC_BASE_URL="http://localhost:3001"
APP_ENCRYPTION_KEY=$(openssl rand -base64 32)
ADMIN_SECRET=$(openssl rand -hex 32)

# S3-compatible object storage for file uploads. Devcontainer points at the
# bundled MinIO service; override these in production to target AWS/R2/B2.
S3_ENDPOINT=http://minio:9000
S3_REGION=us-east-1
S3_BUCKET=ladan
S3_ACCESS_KEY_ID=eneo
S3_SECRET_ACCESS_KEY=eneo-dev-only
EOF
```

`DATABASE_URL`, `REDIS_URL`, and the `S3_*` block are **also** injected by `.devcontainer/docker-compose.yml` with the values above, so the devcontainer works whether `.env.local` declares them or not. The redundant declaration here makes the file portable when you run the app outside the devcontainer.

> **Don't lose `APP_ENCRYPTION_KEY`.** It wraps provider API keys and basic-auth credentials at rest with AES-256-GCM. Rotate it and every stored secret needs to be re-entered.

### 2. Open in the dev container

```bash
code .
# F1 → "Dev Containers: Reopen in Container"
```

First boot builds the image and starts `postgres` (pgvector/pg16) + `redis` (7-alpine) + `minio` (S3-compatible object storage) + `dev` (Bun on Debian). MinIO consoles at `http://localhost:9001` with `eneo` / `eneo-dev-only`.

Prefer the CLI? `docker compose -f .devcontainer/docker-compose.yml up -d --build` then `docker exec -it ladan-dev zsh`.

### 3. Install deps + migrate

Inside the dev shell:

```bash
bun install
bun run db:migrate
```

### 4. Run the app + workers

Three terminals (or two backgrounded). Crawl and file-ingest run on separate BullMQ queues so neither pipeline blocks the other:

```bash
bun run dev                  # Next.js on http://localhost:3001
bun run worker:crawl:dev     # BullMQ worker — crawl jobs (fetch + chunk + embed pages)
bun run worker:files:dev     # BullMQ worker — file-ingest jobs (extract + chunk + embed uploaded files)
```

Log in to the operator UI at <http://localhost:3001/login> with the `ADMIN_SECRET` you generated above.

### 5. Bootstrap your first provider + collection (optional)

```bash
bun run cli   # interactive: register an embedding-model provider, create a Collection
```

Or use the operator UI under `/providers` and `/`.

### Day-to-day commands

| Command                      | What it does                                                               |
| ---------------------------- | -------------------------------------------------------------------------- |
| `bun run dev`                | Next.js dev server on `:3001`                                              |
| `bun run worker:crawl:dev`   | Crawl worker with `--watch` (Crawlee, page chunking + embedding)           |
| `bun run worker:crawl:start` | Crawl worker without watch (production / smoke)                            |
| `bun run worker:files:dev`   | File-ingest worker with `--watch` (PDF/DOCX/MD/TXT extraction + embedding) |
| `bun run worker:files:start` | File-ingest worker without watch                                           |
| `bun run test`               | Vitest (serial — see note below)                                           |
| `bun run lint`               | ESLint                                                                     |
| `bun run typecheck`          | `tsc --noEmit`                                                             |
| `bun run format`             | Prettier write                                                             |
| `bun run db:generate`        | Drizzle Kit — diff schema, emit SQL migration                              |
| `bun run db:migrate`         | Apply pending migrations                                                   |
| `bun run db:studio`          | Drizzle Studio at <https://local.drizzle.studio>                           |
| `bun run cli`                | Operator CLI (`bootstrap`, provider/collection management)                 |

Tests are serial by design (`pool: forks` + `singleFork: true`) — they share the devcontainer's Postgres and Redis. Don't try to parallelize them; the suite TRUNCATEs between files.

### Working from the host

The global rule of thumb: commands run inside the container. From the host, use `docker exec`:

```bash
docker exec ladan-dev bun run test
docker exec ladan-dev bun run typecheck
```

## Environment reference

| Variable                                                 | Required | Default                                    | Purpose                                                                                                                                                                                                                             |
| -------------------------------------------------------- | -------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                           | yes      | `postgres://eneo:eneo@postgres:5432/ladan` | Postgres (with pgvector). Pre-set in the devcontainer.                                                                                                                                                                              |
| `REDIS_URL`                                              | yes      | `redis://redis:6379`                       | BullMQ broker. Pre-set in the devcontainer.                                                                                                                                                                                         |
| `APP_ENCRYPTION_KEY`                                     | yes      | —                                          | 32 raw bytes (base64). AES-256-GCM at rest for provider keys + MCP bearers.                                                                                                                                                         |
| `ADMIN_SECRET`                                           | yes      | —                                          | Operator login + `Authorization: Bearer <secret>` on `/api/...` admin routes.                                                                                                                                                       |
| `PUBLIC_BASE_URL`                                        | no       | `http://localhost:3001`                    | Used when returning MCP endpoint URLs to operators.                                                                                                                                                                                 |
| `S3_ENDPOINT`                                            | yes      | `http://minio:9000` (devcontainer)         | S3-compatible storage endpoint. AWS: `https://s3.<region>.amazonaws.com`. R2/B2: their hosts.                                                                                                                                       |
| `S3_REGION`                                              | yes      | `us-east-1`                                | Region string. R2 accepts `auto`; AWS requires a real region.                                                                                                                                                                       |
| `S3_BUCKET`                                              | yes      | `ladan` (devcontainer)                     | Bucket holding uploaded file bytes. Created automatically in dev by the `minio-init` job.                                                                                                                                           |
| `S3_ACCESS_KEY_ID`                                       | yes      | `eneo` (devcontainer)                      | S3 access key ID.                                                                                                                                                                                                                   |
| `S3_SECRET_ACCESS_KEY`                                   | yes      | `eneo-dev-only` (devcontainer)             | S3 secret access key.                                                                                                                                                                                                               |
| `S3_FORCE_PATH_STYLE`                                    | no       | `true`                                     | MinIO + most non-AWS hosters need this `true`. AWS works either way.                                                                                                                                                                |
| `MAX_UPLOAD_BYTES`                                       | no       | `52428800` (50 MB)                         | Per-upload byte cap enforced by the upload endpoint.                                                                                                                                                                                |
| `STAGED_FILE_TTL_HOURS`                                  | no       | `24`                                       | TTL for rows in the staging tier (`POST /api/uploads`). Bytes are normally consumed by `ingest_urls` (one-shot delete). Anything not consumed within the TTL gets purged by the recurring cleanup job.                              |
| `URL_INGEST_ALLOWLIST`                                   | no       | —                                          | Optional comma-separated hostname allowlist for `ingest_urls` fetches. Unset = any public host allowed (after SSRF guard).                                                                                                          |
| `URL_INGEST_ALLOW_HTTP` / `URL_INGEST_ALLOW_PRIVATE_IPS` | no       | —                                          | Dev escape hatches for the `ingest_urls` SSRF guard. Leave unset in production.                                                                                                                                                     |
| `LANGCHAIN_TRACING_V2`, `LANGCHAIN_API_KEY`              | no       | —                                          | Set both to enable LangSmith tracing for the file-workbench `qa` + `summarize` graphs.                                                                                                                                              |
| `OAUTH_ISSUER`                                           | no\*     | —                                          | Identity-provider URL — exact-match expected in the JWT `iss` claim. Required only when at least one MCP server has `auth_mode='oauth'`; the boot validator refuses startup on that mismatch. See [docs/oauth.md](./docs/oauth.md). |
| `OAUTH_JWKS_URI`                                         | no       | derived from `OAUTH_ISSUER`                | Backchannel URL the verifier fetches signing keys from. Set when the canonical issuer URL isn't reachable from inside the server's network (containerized dev — see [docs/oauth.md](./docs/oauth.md) for the dual-port pattern).    |
| `OAUTH_AUDIENCE`                                         | no       | per-slug from `PUBLIC_BASE_URL`            | Global override for the expected `aud` claim. Without it, each MCP server expects `${PUBLIC_BASE_URL}/mcp/${slug}` (RFC 8707). Set to a single string when the IdP can only declare one audience per client.                        |
| `OAUTH_DEFAULT_SCOPES`                                   | no       | empty                                      | Space-delimited deployment-wide default scopes inherited by every `oauth` server whose `required_scopes` is `NULL`. Per-server values override (replace, not additive).                                                             |

## File uploads

Every Collection accepts file uploads alongside crawled pages. The two content sources share the embedding pipeline and the same `chunk` / `chunk_embedding_{dim}` tables — `search_knowledge` returns hits from both in one ranked list, with citations that point at the right page of a PDF or section of a DOCX.

**Supported MIME types** (v1): `application/pdf`, `application/vnd.openxmlformats-officedocument.wordprocessingml.document` (DOCX), `text/markdown`, `text/plain`.

**Pipeline** (per file):

1. Operator uploads via the Collection detail page → `POST /api/collections/{slug}/files` (multipart) → bytes streamed to S3 at `collections/{collectionId}/files/{fileId}/{filename}`.
2. `uploaded_file` row inserted with status `queued`, then a BullMQ job is enqueued on the `file-ingest` queue.
3. The file-ingest worker extracts text to **markdown** using a pluggable `FileExtractor` registry (`src/lib/files/extractors/`):
   - PDF → `unpdf` (per-page text, pure JS, wraps each page as `## Page N`)
   - DOCX → `mammoth` → `turndown` (heading-aware HTML → markdown, captures heading paths for `section` locators)
   - MD / TXT → passthrough
4. Each segment is chunked independently (chunks never straddle page or heading boundaries — keeps citations unambiguous), embedded against the Collection's pinned embedding model, and persisted to the polymorphic `chunk` table with `pageRange` ("5" or "5-7") or `section` ("Introduction > Background") metadata.
5. Status flips to `ready`. The extracted markdown lives on `uploaded_file.extracted_markdown` so the operator UI can render a preview without re-extracting from S3.

**Swapping the parser** (e.g. LlamaParse, Mistral OCR, Marker, vision-model OCR) is a one-file change in `src/lib/files/extractors/index.ts` — every downstream consumer (worker, chunker, search) uses the same `FileExtractor` contract regardless of which library does the work.

**Citations in search results**: file-bound hits in `search_knowledge` carry an additional `pageRange` or `section` field plus a `source_url` pointing at `/api/collections/{slug}/files/{fileId}/download`. LLMs can cite "page 5 of contract.pdf" or "the 'Background' section of report.docx" with a working link.

**Two workers, two queues**: crawl jobs and file-ingest jobs run on separate BullMQ queues (`crawl` and `file-ingest`) with separate worker processes (`worker:crawl:*` and `worker:files:*` scripts). Neither pipeline blocks the other — a long-running site crawl won't delay file-ingestion, and vice versa.

## file-workbench template

Ad-hoc file Q&A and summarization for chat-style hosts. Each `file-workbench` MCP server is configured with an embedding model, an LLM credential + model, and (optionally) pinned Collections that blend into `qa` retrieval alongside the user's uploaded files.

**Tools exposed:** `ingest_urls`, `qa`, `summarize`, `list_files`, `delete_file`.

**File identifiers:** `file_id` is the composite `{name}#{uuid}` (e.g. `employees.docx#a1b2c3d4-…`). The LLM passes it verbatim from `ingest_urls` / `list_files` to `qa` / `summarize` / `delete_file`. The UUID suffix keeps it unguessable; the name prefix makes chat-UI tool-call traces legible (so a user reviewing `qa({file_ids: ["employees.docx#…"]})` can see which uploaded file the LLM picked). The server NFC-normalizes and validates the name part against `uploaded_file.name` on every call — name mismatches surface as explicit errors (qa/summarize) or silent `{deleted: false}` (delete_file, to avoid leaking that the UUID exists under a different name).

**Two ways bytes get in:**

1. **External URL → `ingest_urls`** — the LLM is handed a URL (host's own bucket, signed S3 URL, public HTTPS, etc.) and calls `ingest_urls({ urls: [...] })`. The server fans out (parallel fetch, default 4 concurrent), SSRF-guards each, validates MIME + size, persists, indexes, and waits until every file reaches `status='ready'` (per-file 30 s timeout) before returning a `files: [...]` array — one entry per input URL, with `file_id` on success or `error` on failure (one bad URL doesn't fail the batch). Up to 20 URLs per call. This is the path Claude Workspace / Cursor / any "normal" host takes.

2. **Staging tier → `ingest_urls`** (for hosts without their own file storage, e.g. eneo) — host POSTs bytes to `POST /api/uploads` with `Authorization: Bearer <bearer>` (admin secret OR any per-MCP-server bearer). The response gives back `{ id, url, expires_at, ... }`. The host persists the `url` (against a chat attachment, etc.) and later injects it into the LLM's context. The LLM then calls `ingest_urls({ urls: [<staging URL>] })` exactly as in shape (1); the server recognizes its own staging URL, reads the bytes server-internally, copies them into the calling MCP session, and **one-shot-deletes** the staging row. Staged rows that never get consumed are purged after `STAGED_FILE_TTL_HOURS` (default 24 h) by a recurring cleanup job.

   Either auth shape works on `/api/uploads`: the admin secret (operator / curl path) or the per-MCP-server bearer the host already holds to call `/mcp/{slug}`. Staging is intentionally outside any MCP scope, so which server's bearer was presented is irrelevant beyond authentication.

**Wait-for-ready:** `ingest_urls` blocks on `uploaded_file.status` for each file until the BullMQ file-ingest worker flips it to `ready` (default 30 s timeout per file). The LLM never observes `queued`/`processing` from a successful result, so a fast-following `qa`/`summarize` in the same turn always finds files ready.

**LLM session scoping:** the MCP transport uses protocol-native sessions (server-minted `Mcp-Session-Id` on `initialize`). File-workbench tools refuse to run without an established MCP session. Every file ingested via `ingest_urls` is bound to the calling LLM's MCP session — there's no host-scoped tier anymore. Cross-session probing on session-scoped files is rejected.

## Authentication model

Two independent auth systems — don't confuse them:

- **`ADMIN_SECRET`** gates the operator surface: the `/login` cookie session and the `/api/*` admin REST routes.
- **Per-MCP-server bearers** gate `/mcp/{slug}`. Each MCP server has its own argon2id-hashed bearer minted at creation time. The admin secret is **not** a valid bearer for MCP endpoints.
- **`POST /api/uploads`** (and the `GET /api/uploads/{id}` download for parity) accepts **either** the admin secret **or** any per-MCP-server bearer — the staging tier doesn't bind to a specific server, so hosts can reuse whichever bearer they already have.

## Integration with eneo

For POC, Ladan stays single-tenant and is shared across all eneo tenants. Eneo holds one operator admin bearer and proxies create/edit/delete calls on its users' behalf. Tenant + space isolation is enforced on the eneo side via a small ownership map; Ladan stores no eneo-side identifiers.

**Endpoints eneo cares about:**

- `POST /api/collections` — creates a Collection AND auto-spawns a paired `knowledge` MCP server (1:1 by slug) in one transaction. Response is `{ collection, mcpServer: { id, slug, name, mcpTokenPreview, mcpBearerToken, mcpEndpoint, templateId, createdAt } }`. The bearer plaintext is returned exactly once — eneo persists it.
- `DELETE /api/collections/{slug}` — cascades the paired MCP server.
- `GET /api/mcp-servers` — list every server in the deployment (metadata only, no bearer plaintext). Eneo uses this for diagnostics + reconnect.
- `POST /api/mcp-servers` — generic template-backed provisioning. Eneo calls this with `templateId: "file-workbench"` and full `parameterValues` (embedding model id, completion model id, etc.) to mint a per-tenant file-workbench server.
- `POST /api/mcp-servers/{id}/rotate-bearer` — recovery path when eneo loses a stored bearer. Returns a fresh plaintext; the old bearer is rejected on the next `/mcp/{slug}` call.

## Database design

Postgres + pgvector. Schema lives in `src/lib/db/schema.ts` with one deliberate exception — see _Per-dimension embedding tables_ below.

### Per-dimension embedding tables (the dynamic part)

`pgvector` requires a fixed dimension per `vector(N)` column, and each HNSW index is bound to that exact column. We support arbitrarily many embedding models per deployment (OpenAI 1536, nomic 768, BGE-large 1024, etc.) without the operator pre-declaring them, so a single static `chunk_embedding` table won't work — you can't mix vector dimensions in one column.

The solution: one physical table per dimension, created **lazily on first registration** of an `embedding_model` with that `dim`.

- `src/lib/db/chunk-embedding-tables.ts` exposes `ensureChunkEmbeddingTable(dim)`, called once from `registerEmbeddingModel`. It runs `CREATE TABLE IF NOT EXISTS "chunk_embedding_${dim}" (...)` + `CREATE INDEX IF NOT EXISTS ... USING hnsw (embedding vector_cosine_ops)`. Subsequent calls with the same `dim` are no-ops.
- `dim` is hard-capped at `[1, 4096]` before interpolation. The interpolation itself is safe (validated integer, not user string) but the cap also closes a DDL-spam attack vector if the admin surface is ever federated.
- Multiple models can share one `chunk_embedding_${dim}` table. They're disambiguated by `embedding_model_id` — the search service filters on it so a Collection pinned to model A never returns vectors written by model B even when they live in the same physical table.
- The table is `NOT` declared in the Drizzle schema. Reads/writes use `sql` template literals against the dynamic name (`src/lib/mcp/search-service.ts`, `src/lib/indexer/persistence.ts`). Drizzle's type system loses on the embedding tables, but they're touched in exactly two places — the trade-off is contained.
- `chunk_embedding_${dim}` rows cascade-delete via the FK to `chunk(id)`, which cascades from `page` and `crawl_source`. Deleting a source cleans up its whole chain.

### Why per-dim tables instead of one table (the eneo approach)

[eneo](https://github.com/eneo-ai/eneo) keeps all embeddings in a single `info_blob_chunks` table, declared as `Vector()` with **no dimension** — `pgvector.sqlalchemy.Vector()` emits `vector` (no `(N)`) in DDL, which pgvector accepts and lets every row store a vector of its own length. One table, no DDL choreography, easy to register a new model.

The catch: a `vector` column with no declared dim **cannot back an HNSW or IVFFlat index**. Both index types need a known dimension at create-time. Eneo therefore has no vector index on the embedding column — kNN runs as a sequential scan + sort by `<=>` on every query.

That works in eneo's access pattern because queries filter aggressively _before_ the kNN:

- Always by `tenant_id` (cascade FK + enforced in every query)
- Then by parent (`info_blob_id` → `collection` / `website` / `integration_knowledge`)
- `embedding_model_id` lives on the parent `info_blobs` row, not on the chunk — so dim mismatches are prevented at the parent-level filter, and a brute-force scan only ever runs over one tenant's one knowledge source

By the time the cosine sort happens, you're scanning a few thousand chunks. Brute-force is fine.

**Ladan has the opposite access pattern:**

- Single-tenant per deployment → no `tenant_id` pre-filter to shrink the candidate set
- Whole-municipality web crawls → one Collection can hold 100k+ chunks
- Search is the hot path — LLMs invoke `search_knowledge` on every grounded answer

Index-supported kNN is therefore non-negotiable, which forces a fixed-dim column, which forces one physical table per dim. The lazy-create + dim-cap pattern is the lightest way to keep that automatic for the operator.

A partial-index trick on a shared table (`CREATE INDEX ... USING hnsw ((embedding::vector(1536)) vector_cosine_ops) WHERE dim = 1536`) would in principle preserve the single-table shape _and_ give indexes, but every query has to include `WHERE dim = ?` and the cast in the query has to match the cast in the index — same number of physical structures as per-dim tables, more footguns. Not worth it.

### Other design choices worth knowing

**Identity & encryption**

- All PKs are `uuid` with `defaultRandom()` (Postgres `gen_random_uuid()`). No autoincrement integers — exposed in API URLs without leaking row counts.
- Provider API keys + HTTP basic-auth crawl creds are stored as `bytea` AES-256-GCM ciphertext (`provider_credential.api_key_encrypted`, `crawl_source.http_auth_pass_encrypted`). The encryption key is `APP_ENCRYPTION_KEY` (.env.local). A 4-char `*_preview` column keeps the last bytes plaintext for operator UI display.
- MCP bearer tokens are hashed with argon2id (`mcp_server.mcp_token_hash`). The plaintext is only returned once at creation. Rotation is supported via `POST /api/mcp-servers/{id}/rotate-bearer` (returns a fresh plaintext bearer; old bearer is rejected on the next request to `/mcp/{slug}`).

**Crawl model**

- `crawl_source` ⟶ `collection` is **m:n** via `collection_source`. One full-site crawl can back many section-scoped Collections (path-scope filtering is search-time, not crawl-time — see [[project-collection-path-scope]] in private notes).
- `page.url` is globally unique; `page.contentHash` (bytea) drives dedup. A re-crawl that finds the same hash skips chunk + embedding rewriting and is recorded as `unchanged` in `crawl_run_page`.
- `crawl_run_page` is a per-URL event log with composite PK `(crawl_run_id, url)`. Statuses: `indexed`, `unchanged`, `http_error`, `timeout`, `fetch_error`, `indexing_error`. `page_id` FK uses `ON DELETE SET NULL` so deleting a page preserves historical run records.

**MCP server / tool decoupling**

- `mcp_server` and `mcp_server_tool` are separate tables. One server can expose N tools; one Collection can be exposed by N servers. `mcp_server_tool.toolKind` is the implementation (Phase 1: only `search_knowledge`), `toolName` is what the MCP client sees in `tools/list`, and `config` is a per-kind jsonb blob validated at write time.
- `search_knowledge` config is `{ collectionIds: uuid[] }`. The service layer enforces that all referenced Collections share one `embedding_model_id` — multi-collection search runs as a single kNN query over the union, never a cross-model merge.

**Embedding model metadata**

- `embedding_model.chunkSize` + `chunkOverlap` are stored in **tokens** (cl100k_base), not characters — so Swedish and English chunks have equivalent semantic density.
- `passagePrefix` + `queryPrefix` columns capture per-family quirks (e5: `passage: ` / `query: `; nomic: `search_document: ` / `search_query: `; Snowflake Arctic, etc.). Without the right prefix, retrieval quality silently collapses on the affected models.

**Cascade topology**

`crawl_source` → `page` → `chunk` → `chunk_embedding_{dim}` all cascade on delete. `collection_source` rows cascade from either side. Deleting a Collection only unlinks its sources; the source row + its content survive until **fully orphaned** (no remaining `collection_source` link), at which point the service layer hard-deletes the chain.

## Architecture

See the approved plan at `.claude/plans/quirky-wondering-backus.md` for the Phase 1 substantive design (crawl + Collections + `search_knowledge`) and `.claude/plans/we-have-a-new-elegant-waterfall.md` for the file-workbench template + storage-less-host integration shape.

## License

This project is licensed under the Elastic License 2.0 (ELv2).
See [LICENSE](./LICENSE) for the full text.

In short, you can freely use, copy, modify, and redistribute this software, including for commercial purposes, **except** you may not:

- Provide the software to third parties as a hosted or managed service that gives them access to a substantial set of its features
- Circumvent any license-key functionality or remove/obscure features protected by license keys
- Remove or obscure any licensing, copyright, or other notices

For commercial licensing inquiries (including offering this as a hosted service), contact contact@oddlyeven.se.
