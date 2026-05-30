# Architecture

## Database design

Postgres + pgvector. Schema lives in `src/lib/db/schema.ts` with one deliberate exception - the Tier-2 search tables described under _Two-tier embedding storage_ below, which are created at runtime and never appear in the Drizzle schema.

### Two-tier embedding storage

Embedding vectors live in two tiers (`src/lib/db/chunk-embedding-tables.ts`). The split separates _computing_ a vector (expensive, done once, model-native) from _searching_ it (needs a fixed-dim, indexed column scoped to one collection).

**Tier 1 - `embedding_cache`** (a static Drizzle table): a global, content-addressed, compute-once cache. One row per exact input string, keyed by `(model_key, content_hash)` where `content_hash = sha256(passagePrefix ‖ text)` - the exact bytes sent to the embedding API. It stores the model's **native full-length** vector in a portable `real[]` column, with no `vector(dim)` type and no index beyond the PK. Its only job is to never send an identical string to the embedding API twice. `model_key` is `embedding_model.seq` (a stable integer handle, deliberately _not_ a Drizzle FK, so the cache outlives model-row churn; orphaned rows are harmless). Because `passagePrefix` is operator-editable and folded into the hash, editing it changes every hash -> cache miss -> re-embed, with no explicit invalidation step.

**Tier 2 - `ce_*` derived tables** (created at runtime): one physical table per `(collection, model, dim, page-type)` tuple, named `ce_<coll12hex>_<modelKey>_<dim>_<typeCode>`, each holding `(chunk_id, vector(dim))` plus an HNSW index. A kNN hits **exactly one** of these per `(collection, type)`, so collection / model / type scope is encoded in _which table you query_ - no `WHERE embedding_model_id = ?`, no membership join, no post-filtering. Rows are populated by **copying** vectors out of Tier 1 and truncating to `dim` (Matryoshka; `vector_cosine_ops` needs no renormalization after truncation). `page.type` (`e_service | web_page | file | document`) is what partitions Tier 2.

The copy is asynchronous, run by the **reconcile worker** (`src/lib/reconcile/**`, queue `reconcile`). Write paths (ingest, link/unlink, delete) fill Tier 1 synchronously, then call `enqueueReconcileForCollections(...)`; the worker recomputes the desired `(chunk_id, content_hash)` set for each affected `(collection, type, model, dim)` tuple, diffs it against the table's current contents, and patches the difference - copying missing vectors from the cache, deleting rows whose chunk left the set, and dropping the table when its desired set is empty. There is no manual re-sync step and no legacy `chunk_embedding_{dim}` tables.

Validation & safety:

- `dim` is hard-capped at `[1, 4096]`, and every interpolated table-name component (UUID collection id, positive-int `modelKey`, bounded `dim`, known type code) is validated before it reaches `sql.raw` - so the dynamic DDL/queries can't be injected and the admin surface can't be turned into a DDL-spam vector.
- Tier-2 tables are **not** declared in the Drizzle schema - they're touched only through `sql` template literals in `chunk-embedding-tables.ts` (and read in `src/lib/mcp/search-service.ts`). Drizzle's type system doesn't cover them, but the trade-off is contained to that one module.
- Each `ce_*` row's `chunk_id` is `REFERENCES chunk(id) ON DELETE CASCADE`, so a deleted chunk drops its derived rows automatically; the reconcile worker handles membership-only changes (a chunk leaving a collection) that no cascade would catch.

### Why fixed-dim Tier-2 tables instead of one un-sized vector column

The alternative would be a single `chunk_embedding` table with a `vector` column declared with **no dimension** - `pgvector` accepts that and lets every row store a vector of its own length. One table, no per-tuple DDL.

The catch: a `vector` column with no declared dim **cannot back an HNSW or IVFFlat index**. Both index types need a known dimension at create-time. With no vector index, kNN runs as a sequential scan + sort by `<=>` on every query.

That access pattern only works when queries filter aggressively _before_ the kNN - typically by tenant, then by a parent row that pins the embedding model - so the brute-force sort only ever scans a few thousand chunks.

**Ladan has the opposite access pattern:**

- Single-tenant per deployment -> no `tenant_id` pre-filter to shrink the candidate set
- Whole-site crawls -> one Collection can hold 100k+ chunks
- Search is the hot path - LLMs invoke `search_knowledge` on every grounded answer

Index-supported kNN is therefore non-negotiable, which forces a fixed-dim column. Partitioning those columns per `(collection, model, dim, type)` is what lets a query name its table and skip every filter - the scope _is_ the table identity. The runtime-create + dim-cap pattern keeps that automatic for the operator.

### Keyword index for hybrid search

Alongside the dense vectors, `chunk.text_search` is a **generated** `tsvector` column (`to_tsvector('swedish', text)`) with a GIN index. It is the keyword half of `precise`-mode hybrid search, fused with the dense kNN ranking via Reciprocal Rank Fusion. See [RAG retrieval modes](./rag-retrieval-modes.md) for the retrieval strategies built on these two indexes.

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

`crawl_source` -> `page` -> `chunk` -> `ce_*` derived rows all cascade on delete (each `ce_*` table's `chunk_id` FK cascades from `chunk`). Tier-1 `embedding_cache` rows are content-addressed and deliberately do **not** cascade - they outlive any single chunk and are simply never matched once nothing references them. `collection_source` rows cascade from either side. Deleting a Collection unlinks its sources and drops that collection's `ce_*` tables; the source row + its content survive until **fully orphaned** (no remaining `collection_source` link), at which point the service layer hard-deletes the chain.

## Design notes

See the approved plan at `.claude/plans/quirky-wondering-backus.md` for the Phase 1 substantive design (crawl + Collections + `search_knowledge`) and `.claude/plans/we-have-a-new-elegant-waterfall.md` for the file-workbench template + storage-less-host integration shape.
