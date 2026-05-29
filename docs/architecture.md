# Architecture

## Database design

Postgres + pgvector. Schema lives in `src/lib/db/schema.ts` with one deliberate exception - see _Per-dimension embedding tables_ below.

### Per-dimension embedding tables

`pgvector` requires a fixed dimension per `vector(N)` column, and each HNSW index is bound to that exact column. We support arbitrarily many embedding models per deployment (OpenAI 1536, nomic 768, BGE-large 1024, etc.) without the operator pre-declaring them, so a single static `chunk_embedding` table won't work - you can't mix vector dimensions in one column.

The solution: one physical table per dimension, created **lazily on first registration** of an `embedding_model` with that `dim`.

- `src/lib/db/chunk-embedding-tables.ts` exposes `ensureChunkEmbeddingTable(dim)`, called once from `registerEmbeddingModel`. It runs `CREATE TABLE IF NOT EXISTS "chunk_embedding_${dim}" (...)` + `CREATE INDEX IF NOT EXISTS ... USING hnsw (embedding vector_cosine_ops)`. Subsequent calls with the same `dim` are no-ops.
- `dim` is hard-capped at `[1, 4096]` before interpolation. The interpolation itself is safe (validated integer, not user string) but the cap also closes a DDL-spam attack vector if the admin surface is ever federated.
- Multiple models can share one `chunk_embedding_${dim}` table. They're disambiguated by `embedding_model_id` - the search service filters on it so a Collection pinned to model A never returns vectors written by model B even when they live in the same physical table.
- The table is `NOT` declared in the Drizzle schema. Reads/writes use `sql` template literals against the dynamic name (`src/lib/mcp/search-service.ts`, `src/lib/indexer/persistence.ts`). Drizzle's type system loses on the embedding tables, but they're touched in exactly two places - the trade-off is contained.
- `chunk_embedding_${dim}` rows cascade-delete via the FK to `chunk(id)`, which cascades from `page` and `crawl_source`. Deleting a source cleans up its whole chain.

### Why per-dim tables instead of a single un-sized vector column

The alternative would be a single `chunk_embedding` table with a `vector` column declared with **no dimension** - `pgvector` accepts that and lets every row store a vector of its own length. One table, no DDL choreography, easy to register a new model.

The catch: a `vector` column with no declared dim **cannot back an HNSW or IVFFlat index**. Both index types need a known dimension at create-time. With no vector index, kNN runs as a sequential scan + sort by `<=>` on every query.

That access pattern only works when queries filter aggressively _before_ the kNN - typically by tenant, then by a parent row that pins the embedding model - so the brute-force sort only ever scans a few thousand chunks per tenant per knowledge source.

**Ladan has the opposite access pattern:**

- Single-tenant per deployment -> no `tenant_id` pre-filter to shrink the candidate set
- Whole-municipality web crawls -> one Collection can hold 100k+ chunks
- Search is the hot path - LLMs invoke `search_knowledge` on every grounded answer

Index-supported kNN is therefore non-negotiable, which forces a fixed-dim column, which forces one physical table per dim. The lazy-create + dim-cap pattern is the lightest way to keep that automatic for the operator.

A partial-index trick on a shared table (`CREATE INDEX ... USING hnsw ((embedding::vector(1536)) vector_cosine_ops) WHERE dim = 1536`) would in principle preserve the single-table shape _and_ give indexes, but every query has to include `WHERE dim = ?` and the cast in the query has to match the cast in the index - same number of physical structures as per-dim tables, more footguns. Not worth it.

### Other design choices worth knowing

**Identity & encryption**

- All PKs are `uuid` with `defaultRandom()` (Postgres `gen_random_uuid()`). No autoincrement integers - exposed in API URLs without leaking row counts.
- Provider API keys + HTTP basic-auth crawl creds are stored as `bytea` AES-256-GCM ciphertext (`provider_credential.api_key_encrypted`, `crawl_source.http_auth_pass_encrypted`). The encryption key is `APP_ENCRYPTION_KEY` (.env.local). A 4-char `*_preview` column keeps the last bytes plaintext for operator UI display.
- MCP bearer tokens are hashed with argon2id (`mcp_server.mcp_token_hash`). The plaintext is only returned once at creation. Rotation is supported via `POST /api/mcp-servers/{id}/rotate-bearer` (returns a fresh plaintext bearer; old bearer is rejected on the next request to `/mcp/{slug}`).

**Crawl model**

- `crawl_source` -> `collection` is **m:n** via `collection_source`. One full-site crawl can back many section-scoped Collections (path-scope filtering is search-time, not crawl-time - see [[project-collection-path-scope]] in private notes).
- `page.url` is globally unique; `page.contentHash` (bytea) drives dedup. A re-crawl that finds the same hash skips chunk + embedding rewriting and is recorded as `unchanged` in `crawl_run_page`.
- `crawl_run_page` is a per-URL event log with composite PK `(crawl_run_id, url)`. Statuses: `indexed`, `unchanged`, `http_error`, `timeout`, `fetch_error`, `indexing_error`. `page_id` FK uses `ON DELETE SET NULL` so deleting a page preserves historical run records.

**MCP server / tool decoupling**

- `mcp_server` and `mcp_server_tool` are separate tables. One server can expose N tools; one Collection can be exposed by N servers. `mcp_server_tool.toolKind` is the implementation (Phase 1: only `search_knowledge`), `toolName` is what the MCP client sees in `tools/list`, and `config` is a per-kind jsonb blob validated at write time.
- `search_knowledge` config is `{ collectionIds: uuid[] }`. The service layer enforces that all referenced Collections share one `embedding_model_id` - multi-collection search runs as a single kNN query over the union, never a cross-model merge.

**Embedding model metadata**

- `embedding_model.chunkSize` + `chunkOverlap` are stored in **tokens** (cl100k_base), not characters - so Swedish and English chunks have equivalent semantic density.
- `passagePrefix` + `queryPrefix` columns capture per-family quirks (e5: `passage: ` / `query: `; nomic: `search_document: ` / `search_query: `; Snowflake Arctic, etc.). Without the right prefix, retrieval quality silently collapses on the affected models.

**Cascade topology**

`crawl_source` -> `page` -> `chunk` -> `chunk_embedding_{dim}` all cascade on delete. `collection_source` rows cascade from either side. Deleting a Collection only unlinks its sources; the source row + its content survive until **fully orphaned** (no remaining `collection_source` link), at which point the service layer hard-deletes the chain.

## Design notes

See the approved plan at `.claude/plans/quirky-wondering-backus.md` for the Phase 1 substantive design (crawl + Collections + `search_knowledge`) and `.claude/plans/we-have-a-new-elegant-waterfall.md` for the file-workbench template + storage-less-host integration shape.
