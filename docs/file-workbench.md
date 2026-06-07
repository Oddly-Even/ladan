# File uploads and file-workbench

## Collection file uploads

Every Collection accepts file uploads alongside crawled pages. The two content sources share the embedding pipeline and the same two-tier embedding store (see [Architecture](./architecture.md)) - `search_knowledge` returns hits from both in one ranked list, with citations that point at the right page of a PDF or section of a DOCX.

**Supported MIME types** (v1): `application/pdf`, `application/vnd.openxmlformats-officedocument.wordprocessingml.document` (DOCX), `text/markdown`, `text/plain`.

**Pipeline** (per file):

1. Operator uploads via the Collection detail page -> `POST /api/collections/{slug}/files` (multipart) -> bytes streamed to S3 at `collections/{collectionId}/files/{fileId}/{filename}`.
2. `uploaded_file` row inserted with status `queued`, then a BullMQ job is enqueued on the `file-ingest` queue.
3. The file-ingest worker extracts text to **markdown** using a pluggable `FileExtractor` registry (`src/lib/files/extractors/`):
   - PDF -> `unpdf` (per-page text, pure JS, wraps each page as `## Page N`)
   - DOCX -> `mammoth` -> `turndown` (heading-aware HTML -> markdown, captures heading paths for `section` locators)
   - MD / TXT -> passthrough
4. Each segment is chunked independently (chunks never straddle page or heading boundaries - keeps citations unambiguous), embedded against the Collection's pinned embedding model, and persisted to the polymorphic `chunk` table with `pageRange` ("5" or "5-7") or `section` ("Introduction > Background") metadata.
5. Status flips to `ready`. The extracted markdown lives on `uploaded_file.extracted_markdown` so the operator UI can render a preview without re-extracting from S3.

**Swapping the parser** (e.g. LlamaParse, Mistral OCR, Marker, vision-model OCR) is a one-file change in `src/lib/files/extractors/index.ts` - every downstream consumer (worker, chunker, search) uses the same `FileExtractor` contract regardless of which library does the work.

**Listing, pagination, and bulk delete.** The Collection detail page → **Files** tab lists files newest-first, paginated client-side (20/page) with cross-page select-all. `GET /api/collections/{slug}/files` accepts `?limit` (clamped to 1-500, default 100) and `?offset` for the same paging. Single deletes go through `delete_file`; the operator UI and the management `bulk_delete_files` tool remove many at once in **one** request - either an explicit `ids` list or "all in the collection except a few" (the select-all-across-pages mode) - dropping the rows, their chunks/embeddings (FK cascade), and S3 objects, then enqueuing one reconcile per affected collection. The batch is a single audit entry (`file.bulk_delete`).

**Citations in search results**: file-bound hits in `search_knowledge` carry an additional `pageRange` or `section` field plus a `source_url` pointing at `/api/collections/{slug}/files/{fileId}/download`. LLMs can cite "page 5 of contract.pdf" or "the 'Background' section of report.docx" with a working link.

**Three workers, three queues**: crawl jobs, file-ingest jobs, and derived-index reconciliation run on separate BullMQ queues (`crawl`, `file-ingest`, and `reconcile`) with separate worker processes (`worker:crawl:*`, `worker:files:*`, and `worker:reconcile:*` scripts). A long-running site crawl won't delay file-ingestion, and index-table reconciliation can catch up independently after content changes.

### Durable ingest from a URL — the `ingest_documents` MCP tool

The `POST /api/collections/{slug}/files` multipart route above is the operator/REST path. The **MCP** equivalent is the `ingest_documents` tool (`src/lib/mcp/tools/ingest-documents.ts`): a client passes one or more (signed) HTTPS URLs, Ladan fetches the bytes server-side (SSRF-guarded via `fetchFileFromUrl`), and runs the **same** `performUpload` → file-ingest pipeline — so the file becomes a durable, searchable collection document. This is the tool an external knowledge host (e.g. [Eneo](./eneo.md)) calls to add a chat-attached file to a collection from its signed download URL; bytes never travel over MCP, only URLs.

It is gated by the **`ingest`** capability bundle (distinct from `file_workbench`), and exposed on the universal endpoint and via the `knowledge` template's **Expose ingest_documents** toggle. Do not confuse it with the file-workbench's `ingest_urls` below: that lands files in an **ephemeral, session-scoped** workbench for in-chat `qa`/`summarize`; `ingest_documents` adds them to the knowledge base **permanently**.

## file-workbench template

Ad-hoc file Q&A and summarization for chat-style hosts. Each `file-workbench` MCP server is configured with an embedding model, an LLM credential + model, and (optionally) pinned Collections that blend into `qa` retrieval alongside the user's uploaded files.

**Tools exposed:** `ingest_urls`, `qa`, `summarize`, `list_files`, `delete_file`.

CSV and XLSX files are queryable via DuckDB, so structured data can be analyzed with natural language prompts without a separate warehouse.

These tools are not exclusive to this template. File intake is a **shared, opt-in capability**: any template emits the same tool set via the `fileToolDefs` bundle (`src/mcp-templates/shared/file-tools.ts`), and "accepts file uploads" is derived from whether a server exposes the `ingest_urls` intake tool — not from the template id. `audio-transcription` is the same bundle with a transcription model and audio-specific copy; `knowledge` opts in via `enable_file_upload`. The upload endpoint accepts audio only when the server's intake tool carries a transcription model. See [MCP servers → File intake is a capability](./mcp-servers.md).

**File identifiers:** `file_id` is the composite `{name}#{uuid}` (e.g. `employees.docx#a1b2c3d4-...`). The LLM passes it verbatim from `ingest_urls` / `list_files` to `qa` / `summarize` / `delete_file`. The UUID suffix keeps it unguessable; the name prefix makes chat-UI tool-call traces legible (so a user reviewing `qa({file_ids: ["employees.docx#..."]})` can see which uploaded file the LLM picked). The server NFC-normalizes and validates the name part against `uploaded_file.name` on every call - name mismatches surface as explicit errors (qa/summarize) or silent `{deleted: false}` (delete_file, to avoid leaking that the UUID exists under a different name).

**Two ways bytes get in:**

1. **External URL -> `ingest_urls`** - the LLM is handed a URL (host's own bucket, signed S3 URL, public HTTPS, etc.) and calls `ingest_urls({ urls: [...] })`. The server fans out (parallel fetch, default 4 concurrent), SSRF-guards each, validates MIME + size, persists, indexes, and waits until every file reaches `status='ready'` (per-file 30 s timeout) before returning a `files: [...]` array - one entry per input URL, with `file_id` on success or `error` on failure (one bad URL doesn't fail the batch). Up to 20 URLs per call. This is the path Claude Workspace / Cursor / any "normal" host takes.
2. **Staging tier -> `ingest_urls`** (for hosts without their own file storage) - host POSTs bytes to `POST /api/uploads` with `Authorization: Bearer <api_key>`. The response gives back `{ id, url, expires_at, ... }`. The host persists the `url` (against a chat attachment, etc.) and later injects it into the LLM's context. The LLM then calls `ingest_urls({ urls: [<staging URL>] })` exactly as in shape (1); the server recognizes its own staging URL, reads the bytes server-internally, and copies them into the calling MCP session. The read is **non-destructive** - the staging row is left in place so the same URL can be re-ingested (see "Reusing one file across servers" below). Staged rows are purged after `STAGED_FILE_TTL_HOURS` (default 24 h) by a recurring cleanup job.

`/api/uploads` accepts any operator-minted API key - provision one via the `/api-keys` UI or the `cli` (`bun run cli api-keys create ...`). Staging is intentionally outside any MCP scope; the API key authenticates the upstream host on its own terms, decoupled from whatever per-MCP-server bearer it holds for `/mcp/{slug}`.

**Wait-for-ready:** `ingest_urls` blocks on `uploaded_file.status` for each file until the BullMQ file-ingest worker flips it to `ready` (default 30 s timeout per file). The LLM never observes `queued`/`processing` from a successful result, so a fast-following `qa`/`summarize` in the same turn always finds files ready.

**LLM session scoping:** the MCP transport uses protocol-native sessions (server-minted `Mcp-Session-Id` on `initialize`). File-workbench tools refuse to run without an established MCP session. By default every file ingested via `ingest_urls` is bound to the calling LLM's MCP session (`uploaded_file.mcpSessionId`), and cross-session probing on session-scoped files is rejected. A server configured with `skip_session_check` instead stores files **host-scoped** (`mcpServerId`, no session, no TTL) so they persist across sessions - the operator manages retention manually. See "Two layers: bytes vs ingested file" below for why this ownership exists at all.

## Reusing one file across servers

A user often uploads a file once but wants more than one server to use it - e.g. a `file-workbench` server for Q&A and a separate server that analyzes CSVs. The rule of thumb: **the URL is the contract, ingestion is per-server.**

- **Upload the bytes once; reuse the URL.** The staging tier (`POST /api/uploads` -> `{ url }`) is deliberately MCP-scope-less. A staging URL is read non-destructively by `ingest_urls`, so the host hands the **same URL** to as many servers' `ingest_urls` calls as it likes; each copies the bytes into its own MCP scope and indexes them. The user never re-uploads. The URL stays valid until `STAGED_FILE_TTL_HOURS`.
- **Ingestion is per-server by design.** The processed artifact (chunks, embeddings, DuckDB tabular metadata, transcript) is bound to that server's embedding model and tool purpose, so it is not shared between servers. Within one deployment this is cheap: identical bytes embedded with the same model hit the content-addressed `embedding_cache` (keyed by `(model_key, sha256(passagePrefix ‖ text))`), so only the inexpensive extraction reruns.
- **Never share `Mcp-Session-Id` across servers.** In MCP a session is a contract between one server and one client connection; it is server-issued and per-server. File isolation depends on it (`uploaded_file.mcpSessionId`). Coupling two servers via a shared session would be a proprietary extension that clients must know about - exactly what we avoid.
- **A non-Ladan server consumes the file the same way:** it fetches the URL and ingests it itself. The only requirement is that it can dereference the URL - note that `/api/uploads/{id}` is bearer-authed (an API key with API access) and TTL-bound, so cross-deployment reuse needs a valid credential and network reachability.
- **`ingest_urls` returns a `resource_link`.** Each successfully ingested file is echoed as a typed MCP `resource_link` content block (alongside the JSON result) whose `uri` is the reusable source URL. A host that surfaces resource links can route the file into another server's `ingest_urls` without a human copy-pasting URLs.

Source: `src/lib/files/staged-files.ts`, `src/lib/files/mcp-upload.ts` (`performMcpUploadFromStaging`), `src/lib/mcp/tools/file-workbench/ingest-url.ts`.

## Two layers: bytes vs ingested file

The reuse story above can read as if session ownership is no longer needed - "if the URL is the shared handle, why does each server still own a copy?" It is needed, because two different things both get called "the file", and they live on different layers:

|              | **Staging row** (`staged_file`)                         | **Ingested file** (`uploaded_file`)                                                                 |
| ------------ | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| What it is   | The raw bytes the user uploaded                         | The processed artifact: chunks, embeddings, extracted markdown, DuckDB tabular metadata, transcript |
| Scope        | MCP-scope-less (no server, no session)                  | Bound to `(mcpServerId, mcpSessionId)` - or host-scoped `(mcpServerId)` under `skip_session_check`  |
| Role         | Portable **input** handle - the thing you ingest _from_ | The thing `qa` / `summarize` / `query_table` / `list_files` actually read                           |
| Lifetime     | Short TTL (`STAGED_FILE_TTL_HOURS`)                     | The session's working set; TTL'd per `file_ttl_hours`                                               |
| Cost to make | Cheap (one S3 PUT)                                      | Expensive (extract + chunk + embed)                                                                 |

The cross-server reuse pattern operates entirely on the **left** column; ownership governs the **right**. A staging URL lets you _seed_ many ingested copies from one set of bytes - it is not itself an ingested copy, and it does not replace ownership. What ownership still buys, none of it replaceable by a URL:

- **Isolation.** One file-workbench server is reached by many chat sessions sharing one bearer. `mcpSessionId` is what stops session B's `list_files` / `qa` from seeing session A's uploads. Drop it and every conversation on that server sees every other conversation's files.
- **The working set.** When the model calls `qa`, "which files are in scope?" is answered by "the ones owned by this session". Without ownership there is no notion of "the files in this conversation".
- **Lifecycle.** The chunks + embeddings are purged when the session-scoped `uploaded_file` expires. The staging row's TTL only reclaims the raw bytes; it knows nothing about the embeddings sitting in a server's scope.
- **The per-session cap** (`max_files_per_session`) - a resource guard that only makes sense relative to an owner.

Why the two can't be collapsed: the ingested artifact is **per-server by nature** - bound to that server's embedding model and tool purpose (a QA server's chunks are not a CSV server's DuckDB tables). Each server that wants the file must hold its own derived copy; there is no single session-less "ingested file" to share. So ownership is unavoidable - the only question is its granularity (session vs host), which is exactly what `mcpSessionId` (or `skip_session_check`) expresses.

Mental model: the staging URL is the **shared original**; the session-owned `uploaded_file` is **this conversation's indexed copy**. Sharing the original link means a second server need not make the user re-upload to build _its own_ indexed copy - it does not mean copies are no longer needed. The cross-server flow works _because_ ownership is per-server: that is why server B must ingest at all, and why it cannot peek into server A's files.

One intended consequence: the bytes are stored twice - once in staging (ephemeral) and once per server's `uploaded_file.storageKey` (kept for re-extraction, downloads, and tabular queries). That duplication is bounded by TTL and is the price of each server being sovereign over its own copy.

Source: `src/lib/db/schema.ts` (`uploaded_file`, `staged_file`), `src/lib/files/uploaded-files.ts` (`listMcpFilesForSession`, `listMcpFilesForServer`), `src/lib/files/mcp-upload.ts`.
