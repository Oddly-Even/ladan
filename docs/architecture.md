# Architecture

## Database design

Postgres + pgvector. Schema lives in `src/lib/db/schema.ts` with one deliberate exception. The Tier-2 search tables described under _Two-tier embedding storage_ below are created at runtime and never appear in the Drizzle schema.

### Two-tier embedding storage

Embedding vectors live in two tiers (`src/lib/db/chunk-embedding-tables.ts`). The split separates _computing_ a vector (expensive, done once, model-native) from _searching_ it (needs a fixed-dim, indexed column scoped to one collection).

**Tier 1, `embedding_cache`** (a static Drizzle table): a global, content-addressed, compute-once cache. One row per exact input string, keyed by `(model_key, content_hash)` where `content_hash = sha256(passagePrefix ‖ text)`, the exact bytes sent to the embedding API. It stores the model's **native full-length** vector in a portable `real[]` column, with no `vector(dim)` type and no index beyond the PK. Its only job is to never send an identical string to the embedding API twice. `model_key` is `embedding_model.seq` (a stable integer handle, deliberately _not_ a Drizzle FK, so the cache outlives model-row churn). Orphaned rows are never matched, and the daily `embedding-cache-purge` job on the reconcile worker deletes them once they pass the `EMBEDDING_CACHE_PURGE_MIN_AGE_HOURS` grace window (see _Cascade topology_ below). Because `passagePrefix` is operator-editable and folded into the hash, editing it changes every hash, so the next lookup misses the cache and re-embeds, with no explicit invalidation step.

**Tier 2, `ce_*` derived tables** (created at runtime): one physical table per `(collection, model, dim, page-type)` tuple, named `ce_<coll12hex>_<modelKey>_<dim>_<typeCode>`, each holding `(chunk_id, vector(dim))` plus an HNSW index. A kNN hits **exactly one** of these per `(collection, type)`, so collection / model / type scope is encoded in _which table you query_, with no `WHERE embedding_model_id = ?`, no membership join, no post-filtering. Each table fills by **copying** vectors out of Tier 1 and truncating to `dim` (Matryoshka, so `vector_cosine_ops` needs no renormalization after truncation). `page.type` (`e_service | web_page | file | document | feed_entry`) is what partitions Tier 2.

The **reconcile worker** (`src/lib/reconcile/**`, queue `reconcile`) runs the copy asynchronously. Write paths (ingest, link/unlink, delete) fill Tier 1 synchronously, then call `enqueueReconcileForCollections(...)`. The worker recomputes the desired `(chunk_id, content_hash)` set for each affected `(collection, type, model, dim)` tuple, diffs it against the table's current contents, and patches the difference: copying missing vectors from the cache, deleting rows whose chunk left the set, and dropping the table when its desired set is empty. There is no manual re-sync step and no legacy `chunk_embedding_{dim}` tables.

Validation & safety:

- `dim` is hard-capped at `[1, 4096]`, and every interpolated table-name component (UUID collection id, positive-int `modelKey`, bounded `dim`, known type code) is validated before it reaches `sql.raw`. The dynamic DDL and queries can't be injected, and the admin surface can't be turned into a DDL-spam vector.
- Tier-2 tables are **not** declared in the Drizzle schema. Code touches them only through `sql` template literals in `chunk-embedding-tables.ts` (and reads them in `src/lib/mcp/search-service.ts`). Drizzle's type system doesn't cover them, but the trade-off is contained to that one module.
- Each `ce_*` row's `chunk_id` is `REFERENCES chunk(id) ON DELETE CASCADE`, so a deleted chunk drops its derived rows automatically. The reconcile worker handles membership-only changes (a chunk leaving a collection) that no cascade would catch.

### Why fixed-dim Tier-2 tables instead of one un-sized vector column

The alternative would be a single `chunk_embedding` table with a `vector` column declared with **no dimension**. `pgvector` accepts that and lets every row store a vector of its own length. One table, no per-tuple DDL.

The catch: a `vector` column with no declared dim **cannot back an HNSW or IVFFlat index**. Both index types need a known dimension at create-time. With no vector index, kNN runs as a sequential scan + sort by `<=>` on every query.

That access pattern only works when queries filter aggressively _before_ the kNN (typically by tenant, then by a parent row that pins the embedding model). The brute-force sort then scans only a few thousand chunks.

**Ladan has the opposite access pattern:**

- Single-tenant per deployment, so there is no `tenant_id` pre-filter to shrink the candidate set
- Whole-site crawls mean one Collection holds 100k+ chunks
- Search is the hot path: LLMs invoke `search_knowledge` on every grounded answer

Index-supported kNN is therefore non-negotiable, which forces a fixed-dim column. Partitioning those columns per `(collection, model, dim, type)` is what lets a query name its table and skip every filter: the scope _is_ the table identity. The runtime-create + dim-cap pattern keeps that automatic for the operator.

### Keyword index for hybrid search

Alongside the dense vectors, `chunk.text_search` is a **generated** `tsvector` column (`to_tsvector('swedish', text)`) with a GIN index. It is the keyword half of `precise`-mode hybrid search, fused with the dense kNN ranking via Reciprocal Rank Fusion. See [RAG retrieval modes](./rag-retrieval-modes.md) for the retrieval strategies built on these two indexes.

### Other design choices worth knowing

**Identity & encryption**

- All PKs are `uuid` with `defaultRandom()` (Postgres `gen_random_uuid()`). No autoincrement integers, so API URLs expose ids without leaking row counts.
- Ladan stores provider API keys and HTTP basic-auth crawl creds as `bytea` AES-256-GCM ciphertext (`provider_credential.api_key_encrypted`, `crawl_source.http_auth_pass_encrypted`). The encryption key is `APP_ENCRYPTION_KEY` (.env.local). A 4-char `*_preview` column keeps the last bytes plaintext for operator UI display.
- Ladan hashes MCP bearer tokens with argon2id (`api_key.token_hash`). Creation returns the plaintext only once. Rotate via `POST /api/api-keys/{id}/rotate` (it returns a fresh plaintext bearer, and the old bearer is rejected on the next request to the channel's runtime URL).

**Crawl model**

- The `crawl_source` to `collection` relationship is **m:n** via `collection_source`. One full-site crawl backs many section-scoped Collections (path-scope filtering is search-time, not crawl-time. See [[project-collection-path-scope]] in private notes).
- `page.url` is globally unique. `page.contentHash` (bytea) drives dedup. A re-crawl that finds the same hash skips chunk and embedding rewriting and logs `unchanged` in `crawl_run_page`.
- `crawl_run_page` is a per-URL event log with composite PK `(crawl_run_id, url)`. Statuses: `indexed`, `unchanged`, `http_error`, `timeout`, `fetch_error`, `indexing_error`. `page_id` FK uses `ON DELETE SET NULL` so deleting a page preserves historical run records.

**MCP server / tool model**

- There is no stored tool table. Every served surface derives its tools at request time: a service channel from its grant's collection ceiling (`runtimeToolResolver`), the system mounts from their code-registered resolvers. Adding a tool is an edit to `runtimeToolDefs`, not a row write.
- Multi-collection search groups the collections by `embedding_model_id`, embeds the query once per model, runs one kNN union per group, and merges the per-group rankings by rank (RRF). Raw cosine never compares across models.

**Embedding model metadata**

- Ladan stores `embedding_model.chunkSize` and `chunkOverlap` in **tokens** (cl100k_base), not characters, so Swedish and English chunks have equivalent semantic density.
- `passagePrefix` + `queryPrefix` columns capture per-family quirks (e5 uses `passage: ` / `query: `, nomic uses `search_document: ` / `search_query: `, Snowflake Arctic differs again, etc.). Without the right prefix, retrieval quality silently collapses on the affected models.

**Background queues (BullMQ)**

- Jobs run on BullMQ queues (`src/lib/queue/**`) backed by Redis, consumed by the sibling workers (see [Deploy](./deploy.md)). Each queue sets `defaultJobOptions`; most retain completed jobs for a window (`removeOnComplete: { count, age }`) for inspection.
- A job whose `jobId` is **derived from an entity and re-fired over that entity's lifetime** (a recurring sweep, an operator "run again", a burst of writes coalesced to one drain — `push-drain-<id>`, `dataset-pull-<id>`, `file-<id>`, `pii-remask`) must set `removeOnComplete: true`. BullMQ no-ops `add()` for an id that already exists in **any** state, `completed` included, so a finished job left under the default retention window silently swallows every later re-fire until it ages out. Use `coalescedAdd` (`src/lib/queue/coalesce.ts`), which forces the flag, for these. The helper also removes a `failed` job under the same id before re-adding, since `removeOnFail` retains it and it would otherwise swallow the operator's "run again" after the cause is fixed. A push source's docs once stranded in `pending` exactly this way; the operator symptom and recovery are in [Push ingestion](./push-ingestion.md#troubleshooting-documents-stuck-in-pending).
- A one-shot job whose id is **unique per occurrence** (`eval-<runId>`, `run-<runId>`, `finalize-<…>-<attempt>`) is never re-fired with the same id, so it keeps the default retention and adds directly.

**Cascade topology**

Deleting a `crawl_source` cascades through `page`, `chunk`, and `ce_*` derived rows (each `ce_*` table's `chunk_id` FK cascades from `chunk`). A **single page** is deletable too (`deleteCrawledPage` in `src/lib/sources/crawl-sources.ts`, the right-to-erasure path, see [Personal data](./personal-data.md)): it removes the page's `source_document` rows across every linked collection, cascades the same way, and by default appends the URL to the source's exclude patterns so the next crawl skips it. Tier-1 `embedding_cache` rows are content-addressed and deliberately do **not** cascade. They outlive any single chunk and are never matched once nothing references them. The daily `embedding-cache-purge` job on the reconcile worker (`src/lib/reconcile/purge-embedding-cache.ts`) deletes unreferenced rows once they pass the `EMBEDDING_CACHE_PURGE_MIN_AGE_HOURS` grace window, so erased content's vectors do not persist. `collection_source` rows cascade from either side. Deleting a Collection unlinks its sources and drops that collection's `ce_*` tables. The source row and its content survive until **fully orphaned** (no remaining `collection_source` link), at which point the service layer hard-deletes the chain.

## Design notes

See the approved plan at `.claude/plans/quirky-wondering-backus.md` for the Phase 1 substantive design (crawl + Collections + `search_knowledge`) and `.claude/plans/we-have-a-new-elegant-waterfall.md` for the file-workbench + storage-less-host integration shape.
