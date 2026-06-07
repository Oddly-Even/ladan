# TODO: Finish Document-Oriented Config Runtime

## Honest Status

Last commit `a4847ee` is a good foundation, but it does **not** finish the plan.

It did cover the core pivot:

- Active `config_version.spec` is now the runtime source for key request paths through `getActiveConfigRegistry()`.
- `plan_config`, `apply_config`, promote, export, and config health now work from the active document rather than a table projection diff.
- `managed.prune` is gone; absence from the active document disables config at runtime while preserving anchors/live data.
- MCP request resolution, MCP tool materialization, API-key scope checks, refresh sweep, crawl runs, and model migration writeback started using the registry.
- Secrets are sanitized before active persistence.

What remains is important: several tables and UI/service paths still behave as if relational rows are config, and `apply/promote` still updates many projected/compatibility columns for non-MCP/non-API-key resources. The branch is still partly split-brain.

## Progress

Decisions taken (these shape the remaining work):

- **List/detail readers**: full registry migration — overlay the active document's config onto the anchor-row shape so consumers don't change, and rows that are absent from the active document are not surfaced (anchor + corpus preserved).
- **Imperative config-creating flows** (e.g. OpenWebUI connect-and-pair): create the anchor immediately AND write the resource back into the active version (the `migrate/config-writeback.ts` pattern), so the document stays authoritative and the server is runtime-active at once. Generic param edits stage the working draft.
- **Default model selection** moves fully into the document (registry computes `default`/`helperDefault`); `applyDefaults()` + the `is_default`/`is_helper_default` projection are removed in §2/§1.
- **Deviations from the plan**, with rationale:
  - `provider_credential.baseUrl` is kept co-located with the secret on the row (write-once — provider credentials have no update path — so no drift). NOT dropped in §1.
  - `embedding_model.seq`/`dim`/`passagePrefix` stay on the row as operational embedding-identity: `reconcile-tuple.ts`/`enqueue.ts` resolve by `collection_embedding_model` membership, which can name a _retained_ migration model absent from the active document. Only `name` + pricing (+ chunkSize/chunkOverlap) on the model tables are pure projection.

Done:

- **§6 registry helpers** — `src/lib/config-engine/registry-lookups.ts`: `resolve{Embedding,Completion,Rerank,Transcription}ModelFromRegistry`, `default*`/`helperDefault*` variants, `resolveCollectionActiveEmbeddingModel`, `MissingConfigAnchorError`. Registry-first with a **transitional row fallback** when no active version exists (tests/pre-seed); the fallback is removed in §2 once seeding is guaranteed.
- **§3 runtime reads** — model resolution (`chat-model`, `rerank-models`, `transcription-models`, `llm/graphs/qa`), search hot path (`search-service` both branches + `kNNOverCollections`), ingest (`process-run`, `files/process-file-ingest`, `data-sources/documents` push, `sources/crawl-sources` backfill, `indexer/embed-persist`), completion-endpoint runtime (`completion-endpoints/store` `resolveRow`).
- **§4 readers (partial)** — four model-service `list`/`load`/`default` readers; collections `listCollections`/`loadCollectionBySlug`/`listCollectionsWithStats`/`listCollectionsByEmbeddingModel` + create-time default; completion-endpoints `list`/`load`; `sources/scope-check` display. Management-MCP model list ops + `provisioning`/`universal` default reads inherit via the services.
- **§7 tests (partial)** — `tests/integration/config-registry-runtime.test.ts` (stale projected column ignored; collection-pin resolution; pre-seed fallback); `config-apply.test.ts` anchor assertion updated to the doc-driven semantics (list → 0, anchor row preserved, checked via SQL).

Outstanding (see the detailed sections below, now scoped to what's left):

- **§4** — `mcp-servers` list/exposure helpers (`listMcpServers`, `loadMcpServerBySlug`, `listMcpServersForCollection`, `listToolNamesForMcpServer`) → registry. **This is the flagged stale-list bug** (mcpServers projection is already off, but these still read the row). Plus crawl-source list/detail display, api-key pages, and the operator UI page audit + model/exposure filters.
- **§5** — the two writers via write-back: `actions/mcp-templates.ts` (create/param-edit) and `actions/attach-collection.ts` (search tools); OpenWebUI `connect-server-button` = imperative create + write-back.
- **§2 / §1** — flip `shouldRefreshCompatibilityColumns` off for all types; replace `ensureRuntimeAnchors` projection with an anchor/secret-only pass; remove `applyDefaults()` + create-time `is_default` seeding; remove the no-active-version DB fallbacks (incl. the registry-lookups transitional fallback) once seeding is guaranteed; then the schema column drops + branch-migration rewrite + seed/deploy story. **Blocker for dropping `mcp_server_tool`**: `providers/{embedding,completion,rerank}-models.ts` still scan `mcp_server_tool.config->>'…ModelId'` for "model in use" — move that to a registry scan first.

## Target End State

- `config_version.spec` is the source of truth for operator config.
- In-process registry is the runtime read model, cached by active version id/content hash with short TTL.
- Relational rows remain only for:
  - encrypted secrets and one-time token hashes,
  - stable anchors needed by FKs/audit/uploads/sessions/usage,
  - live operational state such as crawl runs, next refresh time, robots/sitemap state, migration progress, usage, indexed data.
- Promotion never tries to make relational config tables match the document. It only validates the document, ensures required anchors/secrets exist, marks the version active, and invalidates the registry.
- Removing an item from the active document disables runtime access/refresh/search exposure without deleting anchors or indexed data.

## Remaining Implementation Work

### 1. Lock table ownership and rewrite branch migrations

- Rewrite branch migrations because this feature branch has not shipped. Do not preserve compatibility with intermediate migration states from this branch.
- Keep `config_version` as the versioned document table.
- Reduce or explicitly demote config-shaped relational columns:
  - `collection`: stable `id`, `slug`, timestamps only if feasible; `name` and active embedding model must come from the active document.
  - `collection_embedding_model`: live derived-table/migration state only.
  - `crawl_source`: stable `id`, `url`, secret/runtime state (`httpAuth*`, `nextRefreshAt`, `robotsState`, `sitemapState`, `paused`, timestamps). Crawl settings and memberships come from the document.
  - `mcp_server`: stable `id`, `slug`, plus fields needed for universal/system anchors, uploads, sessions, audit, and compatibility. Template/auth/tool config comes from the document.
  - `mcp_server_tool`: no longer active config when an active document exists. Either keep only as legacy/compat data or remove from the final branch schema if no longer needed.
  - `api_key`: token hash/preview/lookup, revoked/last-used runtime state, and secret identity. Scope must be natural refs from the document, not join rows as the active authority.
  - `api_key_mcp_server`, `api_key_collection`, `api_key_data_source`: remove from active config authority; keep only if needed for legacy migration or unrelated runtime state.
  - model tables: stable id/seq/natural identity and operational handles only. Configurable metadata/defaults/pricing should be read from the document registry.
  - `completion_endpoint`: stable id/slug anchor if needed; model/server mappings and runtime config come from the document.
- Add a one-time seed path from pre-config main tables into the first active document. Existing `initActiveConfigCommand()` can be the code path, but the migration/deploy story must be final and documented.

### 2. Replace projection apply with anchor/secret ensure

- Replace adapter-driven `ensureRuntimeAnchors()` with a purpose-built anchor/secrets pass.
- Stop calling adapter `update()` for configurable metadata.
- Remove `applyDefaults()` once default model selection is read from the registry everywhere.
- Keep `exportLiveSpec()` only for the one-time seed path; normal `export_config` must continue returning the active document directly.
- Keep `plan()` as document-vs-active-document comparison.
- Keep `config_drift` behavior as config health, or rename internally to `configHealth` while preserving the public tool alias if needed.

### 3. Move remaining runtime reads to the registry

- Search/retrieval must resolve collection name/model/source memberships from the active registry, using DB ids only as anchors for chunks, documents, uploaded files, derived tables, and usage.
- Crawler must use registry source settings and memberships consistently. `process-run.ts` is partially converted; finish related enqueue/reconcile/source helpers so `collection_source` is not the active membership authority.
- MCP runtime must not read active template/auth/tool config from `mcp_server` or `mcp_server_tool` when an active config document exists.
- API-key authorization must consistently use active registry grants and natural refs. Direct join-table scopes should not affect access when active config exists.
- Completion endpoints must resolve active model/server config through the registry.
- Model migration should continue writing back a superseding active document when it changes live corpus state.

### 4. Update UI/list/detail views to merge registry config with DB stats

Several pages still show raw DB config columns and can display stale data after promote.

- Collections list/detail: render name, embedding model, and exposure from registry; join DB only for stats, tags, files, runs, and live data.
- Crawl source list/detail: render crawl type/depth/cadence/file-link settings/exclusions/memberships from registry; DB supplies runtime state and crawl history.
- MCP endpoint list/detail: render auth/template/parameters/tool surface from registry; DB supplies anchor id, slug, usage, sessions/uploads, tags, and compatibility state.
- Provider/model pages: render configured models/defaults/pricing from registry; DB supplies secret availability and operational handles.
- API-key pages: render grants/scopes/capabilities from registry; DB supplies token runtime state.
- Audit/update any filters that currently compare against DB config columns, especially collection model filters and exposure/private filters.

### 5. Remove remaining direct config-table writers

Most operator actions now stage transforms into the working draft, but there are still direct mutation paths.

- Convert `src/app/actions/mcp-templates.ts` to stage template server creation/parameter edits into the working draft instead of directly inserting/updating `mcp_server`.
- Convert `src/app/actions/attach-collection.ts` to stage freeform/search-tool edits into the draft instead of mutating `mcp_server_tool`.
- Audit management MCP tools for per-resource config CRUD that still calls service-layer create/update/delete commands directly. They should either stage the draft or be clearly classified as runtime/admin operations.
- Keep imperative runtime actions as DB mutations: trigger crawl, cancel crawl/eval, rotate/revoke token runtime state, run migrations, pairing callback secret handling, cleanup/destructive data deletion.

### 6. Finish registry shape and helpers

- Add registry helper functions for common lookups so consumers do not hand-roll fallbacks:
  - collection by slug/id with active model anchor,
  - crawl source by id/url with active collection memberships,
  - MCP server by slug/id with resolved tool surface,
  - API key grant by id/name,
  - model ref/id conversion.
- Make missing-anchor errors actionable and stable enough for UI/config health.
- Preserve process-local invalidation on promote/apply/writeback and TTL refresh for other processes.

### 7. Tests to add or strengthen

- Promotion changes runtime behavior without updating projected config columns.
- Stale DB config columns do not affect MCP runtime, search runtime, source refresh, or UI display when active config exists.
- Removing a collection/source/server/api-key from the active document disables runtime access/refresh/exposure while preserving anchor rows and indexed data.
- Direct UI flows stage draft changes and do not mutate live config tables before promote.
- API-key scopes use natural refs from the active document and ignore stale join rows when active config exists.
- Crawl run reads source settings and collection memberships from the registry while writing only runtime state/documents.
- Search resolves collection embedding model from the registry and still uses anchor ids for chunks/derived tables.
- Model migration supersedes the active document and invalidates the registry.
- Migration/seed from pre-config schema creates a valid active document.
- Export/import round trip uses the active document, not reconstructed rows.

## Acceptance Criteria

- A changed MCP server parameter in the active document changes live MCP behavior even if `mcp_server.parameter_values` is stale.
- A changed collection name/model in the active document is reflected in UI/search/runtime even if `collection.name` or `collection.embedding_model_id` is stale or removed from final schema.
- Removing an MCP server/API key/crawl source from the active document disables it at runtime without deleting its anchor row.
- `apply_config` and draft promotion do not attempt to project config metadata into relational tables, beyond creating required anchors/secrets.
- No active runtime path depends on `mcp_server_tool`, `collection_source`, `api_key_mcp_server`, or `api_key_collection` as the source of config truth when an active document exists.
- Devcontainer verification with Bun passes: typecheck, lint, changed tests, and focused config/MCP/crawler/API-key integration tests.
