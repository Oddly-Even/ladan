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

**Citations in search results**: file-bound hits in `search_knowledge` carry an additional `pageRange` or `section` field plus a `source_url` pointing at `/api/collections/{slug}/files/{fileId}/download`. LLMs can cite "page 5 of contract.pdf" or "the 'Background' section of report.docx" with a working link.

**Three workers, three queues**: crawl jobs, file-ingest jobs, and derived-index reconciliation run on separate BullMQ queues (`crawl`, `file-ingest`, and `reconcile`) with separate worker processes (`worker:crawl:*`, `worker:files:*`, and `worker:reconcile:*` scripts). A long-running site crawl won't delay file-ingestion, and index-table reconciliation can catch up independently after content changes.

## file-workbench template

Ad-hoc file Q&A and summarization for chat-style hosts. Each `file-workbench` MCP server is configured with an embedding model, an LLM credential + model, and (optionally) pinned Collections that blend into `qa` retrieval alongside the user's uploaded files.

**Tools exposed:** `ingest_urls`, `qa`, `summarize`, `list_files`, `delete_file`.

CSV and XLSX files are queryable via DuckDB, so structured data can be analyzed with natural language prompts without a separate warehouse.

**File identifiers:** `file_id` is the composite `{name}#{uuid}` (e.g. `employees.docx#a1b2c3d4-...`). The LLM passes it verbatim from `ingest_urls` / `list_files` to `qa` / `summarize` / `delete_file`. The UUID suffix keeps it unguessable; the name prefix makes chat-UI tool-call traces legible (so a user reviewing `qa({file_ids: ["employees.docx#..."]})` can see which uploaded file the LLM picked). The server NFC-normalizes and validates the name part against `uploaded_file.name` on every call - name mismatches surface as explicit errors (qa/summarize) or silent `{deleted: false}` (delete_file, to avoid leaking that the UUID exists under a different name).

**Two ways bytes get in:**

1. **External URL -> `ingest_urls`** - the LLM is handed a URL (host's own bucket, signed S3 URL, public HTTPS, etc.) and calls `ingest_urls({ urls: [...] })`. The server fans out (parallel fetch, default 4 concurrent), SSRF-guards each, validates MIME + size, persists, indexes, and waits until every file reaches `status='ready'` (per-file 30 s timeout) before returning a `files: [...]` array - one entry per input URL, with `file_id` on success or `error` on failure (one bad URL doesn't fail the batch). Up to 20 URLs per call. This is the path Claude Workspace / Cursor / any "normal" host takes.
2. **Staging tier -> `ingest_urls`** (for hosts without their own file storage) - host POSTs bytes to `POST /api/uploads` with `Authorization: Bearer <api_key>`. The response gives back `{ id, url, expires_at, ... }`. The host persists the `url` (against a chat attachment, etc.) and later injects it into the LLM's context. The LLM then calls `ingest_urls({ urls: [<staging URL>] })` exactly as in shape (1); the server recognizes its own staging URL, reads the bytes server-internally, copies them into the calling MCP session, and **one-shot-deletes** the staging row. Staged rows that never get consumed are purged after `STAGED_FILE_TTL_HOURS` (default 24 h) by a recurring cleanup job.

`/api/uploads` accepts any operator-minted API key - provision one via the `/api-keys` UI or the `cli` (`bun run cli api-keys create ...`). Staging is intentionally outside any MCP scope; the API key authenticates the upstream host on its own terms, decoupled from whatever per-MCP-server bearer it holds for `/mcp/{slug}`.

**Wait-for-ready:** `ingest_urls` blocks on `uploaded_file.status` for each file until the BullMQ file-ingest worker flips it to `ready` (default 30 s timeout per file). The LLM never observes `queued`/`processing` from a successful result, so a fast-following `qa`/`summarize` in the same turn always finds files ready.

**LLM session scoping:** the MCP transport uses protocol-native sessions (server-minted `Mcp-Session-Id` on `initialize`). File-workbench tools refuse to run without an established MCP session. Every file ingested via `ingest_urls` is bound to the calling LLM's MCP session - there's no host-scoped tier anymore. Cross-session probing on session-scoped files is rejected.
