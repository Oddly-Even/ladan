# File uploads and file-workbench

## Collection file uploads

Every Collection accepts file uploads alongside crawled pages. The two content sources share the embedding pipeline and the same two-tier embedding store (see [Architecture](./architecture.md)). `search_knowledge` returns hits from both in one ranked list, with citations that point at the right page of a PDF or section of a DOCX.

**Supported MIME types** (v1): `application/pdf`, `application/vnd.openxmlformats-officedocument.wordprocessingml.document` (DOCX), `text/markdown`, `text/plain`. Tabular files (`text/csv`, XLSX) are also accepted but take the dataset path described below instead of the chunk/embed pipeline.

**Pipeline** (per file):

1. Operator uploads via the Collection detail page. The bytes go to `POST /api/collections/{slug}/files` (multipart), then stream to S3 at `collections/{collectionId}/files/{fileId}/{filename}`.
2. `uploaded_file` row inserted with status `queued`, then a BullMQ job is enqueued on the `file-ingest` queue.
3. The file-ingest worker extracts text to **markdown** using a pluggable `FileExtractor` registry (`src/lib/files/extractors/`):
   - PDF via `unpdf` (per-page text, pure JS, wraps each page as `## Page N`)
   - DOCX via `mammoth` then `turndown` (heading-aware HTML to markdown, captures heading paths for `section` locators)
   - MD / TXT passthrough
4. Each segment is chunked independently (chunks never straddle page or heading boundaries, which keeps citations unambiguous), embedded against the Collection's pinned embedding model, and persisted to the polymorphic `chunk` table with `pageRange` ("5" or "5-7") or `section` ("Introduction > Background") metadata.
5. Status flips to `ready`. The extracted markdown lives on `uploaded_file.extracted_markdown` so the operator UI renders a preview without re-extracting from S3.

**Swapping the parser** (e.g. LlamaParse, Mistral OCR, Marker, vision-model OCR) is a one-file change in `src/lib/files/extractors/index.ts`. Every downstream consumer (worker, chunker, search) uses the same `FileExtractor` contract regardless of which library does the work.

**Listing, pagination, and bulk delete.** The Collection detail page's **Files** tab lists files newest-first, paginated client-side (20/page) with cross-page select-all. `GET /api/collections/{slug}/files` accepts `?limit` (clamped to 1-500, default 100) and `?offset` for the same paging. Single deletes go through `delete_file`. The operator UI and the management `bulk_delete_files` tool remove many at once in **one** request, either an explicit `ids` list or "all in the collection except a few" (the select-all-across-pages mode), dropping the rows, their chunks/embeddings (FK cascade), and S3 objects, then enqueuing one reconcile per affected collection. The batch is a single audit entry (`file.bulk_delete`).

**Citations in search results**: file-bound hits in `search_knowledge` carry an additional `pageRange` or `section` field plus a `source_url` pointing at `/api/collections/{slug}/files/{fileId}/download`. LLMs cite "page 5 of contract.pdf" or "the 'Background' section of report.docx" with a working link.

**Three workers, three queues**: crawl jobs, file-ingest jobs, and derived-index reconciliation run on separate BullMQ queues (`crawl`, `file-ingest`, and `reconcile`) with separate worker processes (`worker:crawl:*`, `worker:files:*`, and `worker:reconcile:*` scripts). A long-running site crawl won't delay file-ingestion, and index-table reconciliation catches up independently after content changes.

### Durable ingest from a URL: the `ingest_documents` MCP tool

The `POST /api/collections/{slug}/files` multipart route above is the operator/REST path. The **MCP** equivalent is the `ingest_documents` tool (`src/lib/mcp/tools/ingest-documents.ts`): a client passes one or more (signed) HTTPS URLs, Ladan fetches the bytes server-side (SSRF-guarded via `fetchFileFromUrl`), and runs the **same** `performUpload` file-ingest pipeline, so the file becomes a durable, searchable collection document. This is the tool a connected host (e.g. [Eneo](./eneo.md)) calls to add a chat-attached file to a collection from its signed download URL. Bytes never travel over MCP, only URLs.

It is gated by the **`ingest`** capability bundle (distinct from `file_workbench`) and emitted on a service channel's runtime endpoint whenever the grant's collection ceiling is non-empty. Do not confuse it with the file-workbench's `ingest_urls` below: that lands files in an **ephemeral, workspace-scoped** workbench for in-chat `qa`/`summarize`. `ingest_documents` adds them to the knowledge base **permanently**.

### Tabular collection files: the dataset tools

A CSV or XLSX uploaded into a collection (operator UI, push API, or `ingest_documents`) is a **dataset**, not a text document. Rows of a table are near-duplicates in embedding space and aggregations need the whole table, so tabular files skip chunking and embedding entirely: ingest extracts the schema, row counts, and sample rows into `uploaded_file.tabular_metadata`, and the file is served by SQL instead of vector search. Datasets never appear in `search_knowledge` or `browse_documents` results.

Four collection-scoped tools cover the flow, mirroring the file-workbench tabular trio but authorized by collection reachability (the grant's collection ceiling clamps them like every other retrieval tool) instead of workspace visibility:

- **`list_datasets`** — discovery: enumerates the tabular files across the tool's collections with sheet names and row/column counts. Since datasets are invisible to search, this is how the model finds them.
- **`inspect_dataset`** — cached schema + sample rows for one dataset (no DuckDB roundtrip).
- **`query_dataset`** — one SELECT against the dataset (alias `t`) in the same hardened, throwaway DuckDB sandbox as `query_table`, with the same coverage envelope (`parsed_rows` / `rejected_rows`) and `explain` dry-run.
- **`assert_dataset`** — declared-invariant verification, identical semantics to `assert_table`.

They are gated by the **`tabular`** capability bundle (distinct from `file_workbench`, which grants workspace file intake) and always emitted on a runtime endpoint over a non-empty collection ceiling. The operator file list marks tabular files with a dataset badge and total row count.

The access editor's Dataset hint reflects intent, not just ingest state. A collection reads as tabular when it holds a ready tabular file (`ready`) or when a dataset-kind source is configured whose first pull has not landed yet (`pending`), so a freshly installed open-data source counts immediately. With the default empty capability selection ("All capabilities", which includes `tabular` at serve time) the Dataset row confirms the tools are included instead of staying silent. A narrowed selection that leaves `tabular` out while tabular data is in scope gets a warning nudge. Source: `listCollectionTabularStates` in `src/lib/providers/collections.ts`.

Datasets can also arrive automatically: a [source-catalog](./source-catalog.md) dataset source (e.g. Kolada KPIs) pulls an open-data API on a schedule, and a crawl source with [Index linked datasets](./crawling.md#linked-datasets-csvxlsx) enabled ingests tabular files linked from crawled pages — both upsert through the same pipeline.

Source: `src/lib/mcp/tools/collection-tables/`, `src/lib/mcp/tools/tabular-shared.ts`, `src/lib/files/tabular/`.

## The file workbench (`file_workbench` capability)

Ad-hoc file Q&A and summarization for chat-style hosts. The workbench materializes on a service channel whose service declares the `file_workbench` capability. Its models are deployment defaults: the workbench appears only when a default **embedding model** is registered (uploaded files are chunked and embedded with it), and `qa` / `summarize` appear only when a default **completion model** is registered too. The channel's collection ceiling doubles as the pinned collections that blend into `qa` retrieval alongside the user's uploaded files.

**Tools exposed:** `ingest_urls`, `list_files`, `delete_file`, `inspect_table`, `query_table`, `assert_table`, plus `qa` and `summarize` when a default completion model exists.

CSV and XLSX files are queryable via DuckDB, so you analyze structured data with natural language prompts without a separate warehouse. Three tools cover the tabular flow:

- **`inspect_table`** returns the cached schema, row count, and sample rows (pure metadata read, no DuckDB roundtrip).
- **`query_table`** runs a single SELECT against the file (exposed as alias `t`) in a hardened, throwaway DuckDB instance. The result carries a **coverage envelope**: `parsed_rows` (the table size the query ran over) and `rejected_rows` (CSV lines skipped as unparseable, recorded via DuckDB `store_rejects`). A malformed line no longer fails the whole scan. It is skipped and counted, so the model can qualify an answer as covering the parsed subset instead of silently treating it as the whole file. `inspect_table` mirrors the same `rejected_rows` from ingest. Passing `explain: true` is a **dry run**: the server validates the SQL and returns DuckDB's `EXPLAIN` plan (with estimated cardinalities) instead of executing, so the model can sanity-check an expensive query before paying for it. User-written `EXPLAIN` statements remain rejected. Only the server-constructed wrapper plans.
- **`assert_table`** verifies declared invariants: each check is a SELECT whose first cell must evaluate to boolean `true` (e.g. `SELECT COUNT(*) = 0 FROM t WHERE salary IS NULL`, `SELECT COUNT(*) = COUNT(DISTINCT id) FROM t`). All checks run, and the result reports pass/fail per check with the failing value or error. It is the self-check oracle for quantitative claims: declare what must hold, assert it, then report. Same sandbox and limits as `query_table`.

Source: `src/lib/files/tabular/duckdb.ts`, `src/lib/mcp/tools/file-workbench/query-table.ts`, `src/lib/mcp/tools/file-workbench/assert-table.ts`.

These tools are one shared building block. `fileToolDefs` (`src/mcp-templates/shared/file-tools.ts`) emits the set from a consumers list, and `runtimeToolDefs` (`src/lib/runtime/surface.ts`) is its caller: intake, list, delete, and the table tools always (given a default embedding model), `qa` / `summarize` with a default completion model, and the audio tools (`transcribe`, `get_transcript`, `transcription_status`, `audio_metadata`) with a default transcription model. "Accepts file uploads" is derived from whether a surface exposes the `ingest_urls` intake tool. The upload gate accepts audio only when the intake tool carries a transcription model. See [Audio transcription](./audio-transcription.md) and [Runtime endpoints](./runtime-endpoint.md).

**File identifiers:** `file_id` is the composite `{name}#{uuid}` (e.g. `employees.docx#a1b2c3d4-...`). The LLM passes it verbatim from `ingest_urls` / `list_files` to `qa` / `summarize` / `delete_file`. The UUID suffix keeps it unguessable. The name prefix makes chat-UI tool-call traces legible (so a user reviewing `qa({file_ids: ["employees.docx#..."]})` sees which uploaded file the LLM picked). The server NFC-normalizes and validates the name part against `uploaded_file.name` on every call. Name mismatches surface as explicit errors (qa/summarize) or silent `{deleted: false}` (delete_file, to avoid leaking that the UUID exists under a different name).

**Two ways bytes get in:**

1. **External URL via `ingest_urls`**: the LLM is handed a URL (host's own bucket, signed S3 URL, public HTTPS, etc.) and calls `ingest_urls({ urls: [...] })`. The server fans out (parallel fetch, default 4 concurrent), SSRF-guards each, validates MIME + size, persists, indexes, and waits until every file reaches `status='ready'` (per-file 30 s timeout) before returning a `files: [...]` array, one entry per input URL, with `file_id` on success or `error` on failure (one bad URL doesn't fail the batch). Up to 20 URLs per call. This is the path Claude Workspace / Cursor / any "normal" host takes.
2. **Staging tier via `ingest_urls`** (for hosts without their own file storage): the host POSTs bytes to `POST /api/uploads` with `Authorization: Bearer <api_key>`. The response gives back `{ id, url, expires_at, ... }`. The host persists the `url` (against a chat attachment, etc.) and later injects it into the LLM's context. The LLM then calls `ingest_urls({ urls: [<staging URL>] })` exactly as in shape (1). The server recognizes its own staging URL, reads the bytes server-internally, and copies them into the calling workspace. The read is **non-destructive**: the staging row is left in place so the same URL remains available for re-ingestion (see "Reusing one file across channels" below). Staged rows are purged after `STAGED_FILE_TTL_HOURS` (default 24 h) by a recurring cleanup job.

`/api/uploads` accepts any non-revoked grant bearer. A chat host reuses the bearer it already holds for its channel. Staging is intentionally outside any MCP scope: the bearer authenticates the upstream host on its own terms, decoupled from which channel the ingest later lands on.

**Wait-for-ready:** `ingest_urls` blocks on `uploaded_file.status` for each file until the BullMQ file-ingest worker flips it to `ready` (default 30 s timeout per file). The LLM never observes `queued`/`processing` from a successful result, so a fast-following `qa`/`summarize` in the same turn always finds files ready.

**Workspace scoping:** uploaded files belong to a server-minted **workspace** (`workspace_id`, shape `ws_…`), not to the MCP protocol session. `ingest_urls` mints the workspace on first use and returns the handle in its result; every file tool accepts an optional `workspace_id` argument and echoes the handle back in its result, so a model that keeps passing it retains its files across turns, reconnects, and hosts that open a fresh MCP connection per completion (the MCP way to do cross-call state: an explicit server-minted handle passed as an ordinary tool argument). Resolution per call, in order: an explicit `workspace_id` argument (validated — a handle from another channel or another caller is refused); the caller's forwarded end-user identity, when the channel runs an identity-carrying credential mode (most recent workspace wins, which also covers hosts whose history truncation dropped the handle from context); the transport session that minted the workspace (implicit continuity for stable-session clients); otherwise `ingest_urls` mints fresh and read tools see only host-scoped files. A workspace handle alone never grants access: the server re-checks the channel and, when bindings exist, the caller identity or grant. Retention is the pipeline default (24-hour idle TTL on the workspace, 24-hour file TTL, cap of 20 concurrent files per workspace), with no per-surface knobs. Storage keys are `mcp/{channelId}/{workspaceId}/…` and `uploaded_file.mcp_server_id` holds the channel id. See "Two layers: bytes vs ingested file" below for why this ownership exists at all. Source: `src/lib/mcp/tools/session-files/workspace.ts`.

**Channel-scoped descriptions and file ids:** a client connected to two upload-capable channels sees two `ingest_urls` (and two `qa`, `summarize`, …). Each channel's file-tool descriptions carry a channel-scope suffix naming the surface and its collections, reminding the model to keep ingest and the follow-up `qa`/`summarize` on the same channel. A `file_id` is scoped to its `(channel, workspace)`: calling `qa` with a file id from another channel returns a corrective error that names _this_ channel and points at re-ingesting here, without confirming whether the id exists elsewhere. Source: `buildServerScopeSuffix` in `src/lib/mcp/templates/materialize.ts`, `src/lib/mcp/tools/session-files/authorize.ts`.

## Reusing one file across channels

A user often uploads a file once but wants more than one channel to use it, e.g. one service's channel for document Q&A and another service's channel that analyzes CSVs. The rule of thumb: **the URL is the contract, ingestion is per-channel.**

- **Upload the bytes once, reuse the URL.** The staging tier (`POST /api/uploads` returns `{ url }`) is deliberately MCP-scope-less. A staging URL is read non-destructively by `ingest_urls`, so the host hands the **same URL** to as many channels' `ingest_urls` calls as it likes, and each copies the bytes into its own scope and indexes them. The user never re-uploads. The URL stays valid until `STAGED_FILE_TTL_HOURS`.
- **Ingestion is per-channel by design.** The processed artifact (chunks, embeddings, DuckDB tabular metadata, transcript) is bound to the channel and session it was ingested on, so it is not shared between channels. Within one deployment this is cheap: identical bytes embedded with the same model hit the content-addressed `embedding_cache` (keyed by `(model_key, sha256(passagePrefix ‖ text))`), so only the inexpensive extraction reruns.
- **A workspace handle never crosses channels.** A `workspace_id` is minted by one channel and refused everywhere else (the server re-checks `mcp_server_id` on every call). File isolation depends on it (`uploaded_file.workspace_id`). Coupling two channels via a shared workspace would defeat the per-channel sovereignty this section describes.
- **A non-Ladan server consumes the file the same way:** it fetches the URL and ingests it itself. The only requirement is that it can dereference the URL. Note that `/api/uploads/{id}` is bearer-authed and TTL-bound, so cross-deployment reuse needs a valid credential and network reachability.
- **`ingest_urls` returns a `resource_link`.** Each successfully ingested file is echoed as a typed MCP `resource_link` content block (alongside the JSON result) whose `uri` is the reusable source URL. A host that surfaces resource links routes the file into another channel's `ingest_urls` without a human copy-pasting URLs.

Source: `src/lib/files/staged-files.ts`, `src/lib/files/mcp-upload.ts` (`performMcpUploadFromStaging`), `src/lib/mcp/tools/session-files/ingest-url.ts`.

## Two layers: bytes vs ingested file

The reuse story above reads as if session ownership is no longer needed: "if the URL is the shared handle, why does each channel still own a copy?" It is needed, because two different things both get called "the file", and they live on different layers:

|              | **Staging row** (`staged_file`)                        | **Ingested file** (`uploaded_file`)                                                                 |
| ------------ | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| What it is   | The raw bytes the user uploaded                        | The processed artifact: chunks, embeddings, extracted markdown, DuckDB tabular metadata, transcript |
| Scope        | MCP-scope-less (no channel, no session)                | Bound to the ingesting channel + workspace (`mcp_server_id` = the channel id, plus `workspace_id`)  |
| Role         | Portable **input** handle, the thing you ingest _from_ | The thing `qa` / `summarize` / `query_table` / `list_files` read                                    |
| Lifetime     | Short TTL (`STAGED_FILE_TTL_HOURS`)                    | The workspace's working set (24-hour TTL, pipeline default)                                         |
| Cost to make | Cheap (one S3 PUT)                                     | Expensive (extract + chunk + embed)                                                                 |

The cross-channel reuse pattern operates entirely on the **left** column. Ownership governs the **right**. A staging URL lets you _seed_ many ingested copies from one set of bytes. It is not itself an ingested copy, and it does not replace ownership. What ownership still buys, none of it replaceable by a URL:

- **Isolation.** One channel is reached by many conversations sharing one bearer. `workspace_id` is what stops conversation B's `list_files` / `qa` from seeing conversation A's uploads. Drop it and every conversation on that channel sees every other conversation's files.
- **The working set.** When the model calls `qa`, "which files are in scope?" is answered by "the ones owned by this workspace". Without ownership there is no notion of "the files in this conversation".
- **Lifecycle.** The chunks + embeddings are purged when the workspace-scoped `uploaded_file` expires. The staging row's TTL only reclaims the raw bytes. It knows nothing about the embeddings sitting in a channel's scope.
- **The per-workspace cap** (20 concurrent files, pipeline default): a resource guard that only makes sense relative to an owner.

Why the two cannot be collapsed: the ingested artifact is **per-channel by nature**, bound to the surface and purpose it was ingested for (a QA workspace's chunks are not a CSV workspace's DuckDB tables). Each channel that wants the file must hold its own derived copy. There is no single scope-less "ingested file" to share. So ownership is unavoidable, and its granularity is the workspace, which is exactly what `workspace_id` expresses.

Mental model: the staging URL is the **shared original**, the workspace-owned `uploaded_file` is **this conversation's indexed copy**. Sharing the original link means a second channel need not make the user re-upload to build _its own_ indexed copy. It does not mean copies are no longer needed. The cross-channel flow works _because_ ownership is per-channel: that is why channel B must ingest at all, and why it cannot peek into channel A's files.

One intended consequence: the bytes are stored twice, once in staging (ephemeral) and once per channel's `uploaded_file.storageKey` (kept for re-extraction, downloads, and tabular queries). That duplication is bounded by TTL and is the price of each channel being sovereign over its own copy.

Source: `src/lib/db/schema.ts` (`uploaded_file`, `staged_file`), `src/lib/files/uploaded-files.ts` (`listMcpFilesForWorkspace`, `listMcpFilesForServer`), `src/lib/files/mcp-upload.ts`.
