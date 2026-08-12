# Push ingestion (the indexing API)

Ladan does not ship a connector per source system. There is no SharePoint connector, no Google Drive connector, no FTP connector. Instead Ladan exposes one generic **push API**: any external system POSTs documents to a collection, and the system that owns the data owns the extraction. This is the same model Glean (Indexing API), Vectara (Index Document API), and Azure AI Search (push model) use. You point a source at the endpoint. Ladan never grows a per-vendor adapter.

Use it to feed a collection from an in-house application, a case-management system, an FTP drop folder, an event webhook, or a generic ETL tool. For pull-based web sources (crawl a site on a schedule) use [crawl sources](./crawling.md) instead.

Source: `src/app/api/sources/[id]/documents/**`, `src/lib/data-sources/documents.ts`, `src/lib/data-sources/process-push-ingest.ts`.

## Model

A **push source** is a `data_source` of kind `push` inside a collection. Create one in the operator UI (Sources > Add source > Push API, or a collection's Sources tab) or over the [management MCP](./management-mcp.md). Creating it gives you the source id used in every endpoint path. Documents pushed to it become searchable through every MCP tool that exposes the owning collection.

**Push is disabled by default.** It is a poweruser feature: an admin enables it under Settings > Sources (`set_source_type_enabled` over the management MCP) before push sources can be created. The switch gates creation only — existing push sources keep ingesting when the type is later disabled. Source: `src/lib/instance-settings/source-types.ts`.

Authentication is an **API key bearer** whose surfaces include `rest` (the REST data plane). Data-source scoping is per key: a key with no `api_key_data_source` rows reaches every push source, and a key with rows reaches exactly those sources (the `set_api_key_data_sources` management op, or `PUT /api/api-keys/{id}/data-sources`). The mutating endpoints (upsert, bulk, file, delete, sync) also require the **`ingest` capability** in the key's capability ceiling: a capability-scoped key without `ingest` gets `403` on writes. A key with no capability scope passes (every implicit bundle). The status endpoint is read-only and needs no capability, so a monitoring-only grant can poll progress. The grant the push source page mints comes pre-seeded with `ingest`.

A service channel can also take push intake directly: **REST intake** on an `api_key`
channel (`set_service_channel_rest_intake`) adds the `rest` surface to the channel's
grant and assigns the chosen push sources, so one credential both serves the MCP tools
and receives pushed content. The sources must feed collections the service declares.
See [Services](./services.md).

## Ingestion is asynchronous

A push request does a cheap write only. It validates the payload, computes a content hash, upserts a `source_document` row as `pending`, and returns `202` immediately. The chunking and embedding happen out of band on the **file-ingest worker** (the same worker that ingests uploaded files, so there is no separate worker to run). A document is searchable once it reaches `ready`.

Status lifecycle: `pending` to `indexing` to `ready`, or `failed` when chunk or embed throws. Poll `GET /api/sources/{id}/documents/status` to watch progress.

## Size limits

Every push request is bounded server-side. A document's `text` or `markdown` is capped at 500,000 characters (`json` at the same serialized size) — `413`/`400` over it; push bigger artifacts as binaries via `/documents/file`, which routes through the extractor pipeline and the `MAX_UPLOAD_BYTES` cap. Request bodies are rejected up front past the route ceiling (8 MB single document, 64 MB bulk), so an oversized body never buffers into server memory. Source: `src/lib/schemas/data-source.ts`, `src/lib/api/body-limit.ts`.

This is what makes a large initial load practical. A 100k-document first sync does not block any request on an embedding call, the worker batches embeddings across documents to saturate the provider, and a re-sync of a mostly-unchanged corpus is nearly free (see dedup below).

## Endpoints

All paths are under `/api/sources/{id}/documents`, where `{id}` is the push source id. Every endpoint returns `409` when the source is paused. Full request and response schemas are in the [OpenAPI document](../src/app/api-docs) at `/api-docs`.

### Single document

`POST /api/sources/{id}/documents`

```sh
curl -X POST "$LADAN/api/sources/$SOURCE_ID/documents" \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"externalId":"case-4711","title":"Case 4711","uri":"crm://case/4711","text":"..."}'
```

Body: `externalId` plus exactly one content field (`text`, `markdown`, or `json`). Optional `title`, `uri`, `mimeType`, a `path` array (folder breadcrumb, see [Folder hierarchy](#folder-hierarchy)), a free-form `metadata` object (article or Dublin Core dates in `metadata` set the document's sortable effective date; other keys become searchable via the `filters.metadata` containment filter, see [rag-retrieval-modes.md](rag-retrieval-modes.md)), and a `tags` array of controlled-vocabulary keys ([tagging](tagging.md)). Tags are replaced wholesale on every push that includes the field and applied even on an unchanged re-push (they live outside the content hash, so retagging never re-embeds); keys not in the approved vocabulary are dropped and echoed back as `ignoredTags`. Returns `202` with `{ id, externalId, status }` (plus `ignoredTags` when `tags` was sent) where status is `pending` or `unchanged`.

### Bulk

`POST /api/sources/{id}/documents/bulk`

Send `{ "documents": [ ... ] }`, an array of the single-document payload, up to `PUSH_MAX_BATCH` (default 500) per request. Each item is reported in `results` without aborting the batch. Duplicate `externalId`s within one batch are rejected per item. This is the endpoint for streaming a whole corpus.

Backpressure: the endpoint returns `413` when the batch exceeds the cap, and `429` with `Retry-After: 30` when the global pending backlog exceeds `PUSH_MAX_QUEUE_DEPTH` (default 10000). A streaming client should honor `429` and back off.

### Binary file

`POST /api/sources/{id}/documents/file`

Send `multipart/form-data` with one `file` field and an optional `externalId` field (1 to 500 characters). The bytes route through Ladan's existing file extractor (PDF, DOCX, and the other [supported types](./file-workbench.md)) and are indexed as a `file`-typed document tagged to the same source. Use this for Office and PDF items alongside the JSON endpoints for text.

With an `externalId` the upload follows the same identity model as the JSON documents. Re-sending identical bytes for the same `externalId` is a true no-op: nothing is stored or re-ingested and the `202` response carries `kind: "unchanged"`. Changed bytes replace the previous document and its chunks (`kind: "accepted"`), and `DELETE /documents/{externalId}` removes it. Without an `externalId` every upload creates a new document that can only be removed in the operator UI.

### Status

`GET /api/sources/{id}/documents/status`

Returns per-status counts for the source (`pending`, `indexing`, `ready`, `failed`) plus `pendingTotal`, the global backlog the bulk endpoint enforces. The counts include the source's binary documents: a queued file counts as `pending` and an extracting one as `indexing`, so a file-only sync is observable here too.

### Delete

`DELETE /api/sources/{id}/documents/{externalId}`

Removes the document and its chunks, whether it was pushed as JSON or as a binary file with that `externalId`. Derived search rows clear on the next reconcile.

### Sync complete (orphan sweep)

`POST /api/sources/{id}/sync/complete`

Deletes every document in the source not seen since a watermark, the way to reconcile deletions a pusher cannot detect incrementally. Record a timestamp before a full sync, re-push everything that still exists, then call this with that timestamp:

```sh
SINCE=$(date -u +%Y-%m-%dT%H:%M:%SZ)
# ... push every current document (bulk + file) ...
curl -X POST "$LADAN/api/sources/$SOURCE_ID/sync/complete" \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d "{\"since\":\"$SINCE\"}"
```

Every push (including an unchanged no-op) stamps the document's last-seen time, so after a full re-sync the documents older than `since` are exactly the ones removed upstream. They are deleted and their chunks reconciled out of band. `since` is required, there is no "delete everything" mode, so a partial sync can never wipe the source. Pass `"dryRun": true` to get the count without deleting. Returns `202` with `{ dataSourceId, deleted, dryRun }`.

The sweep covers JSON documents only. Binary files pushed via `/documents/file` are not swept; propagate their deletions explicitly with `DELETE /documents/{externalId}`.

## Upsert and dedup semantics

`externalId` is the document's stable identity within the source. Re-pushing the same `externalId` updates the existing document and replaces its chunks. Use the source system's native id (a SharePoint item id, a CRM case number) so a re-sync upserts in place and never duplicates. Binary files follow the same model with a simpler fingerprint: a hash of the raw bytes gates the no-op, and any byte change replaces the document outright. The [source catalog](./source-catalog.md)'s dataset sources reuse exactly this binary contract for their scheduled open-data pulls.

Every write carries two fingerprints. A row hash over `externalId`, title, uri, path, mimeType, text, and metadata gates whether anything changed at all: an identical re-push is a true no-op, the row is not rewritten, and the response is `status: unchanged`. A separate index hash over only mimeType and text gates re-embedding: a re-push that changes only presentational fields (title, uri, path, metadata) updates the row in place and keeps its `ready` status, so a folder move or rename costs no re-chunking and no re-embedding. Only a content change flips the document back to `pending`. A re-sync of a corpus where most documents are unchanged does almost no work.

Every accepted write also runs the [personal-data scan](./personal-data.md): the document row records which PII kinds the text contains (personnummer, samordningsnummer, emails) as counts, surfaced on the push source's document panel. The kinds in `PII_MASK_KINDS` (default: identity numbers) are masked in the variant the drain job chunks from, so they never become searchable. The pushed original is kept on the row, which makes masking rebuildable when the setting changes.

## Folder hierarchy

Hierarchical sources (a SharePoint library, a file share) have a multi-level folder tree. Ladan does not nest collections. Instead, each pushed document carries an optional `path`: its ancestor folder chain, root-first, excluding the document's own title.

```json
{
  "externalId": "sp-item-8842",
  "title": "Benefits 2026.pdf",
  "uri": "https://contoso.sharepoint.com/.../Benefits%202026.pdf",
  "path": ["Shared Documents", "HR", "Benefits"],
  "text": "..."
}
```

`path` is the breadcrumb, not the document URL. Keep the real URL in `uri`. Omit `path` (or send `[]`/`null`) for a root document. The tree is stored flat and reconstructed at read time, so reorganizing folders never re-embeds: `path` is excluded from the index hash (see above), and a move is a cheap in-place update visible to search immediately.

Three places use the path:

- **Operator UI.** The push source detail page has a Folders view that groups the documents into a collapsible tree with per-folder counts, alongside the flat list.
- **Retrieval.** `search_knowledge` accepts `filters.path_prefix` (an ancestor chain) to scope a query to one subtree, e.g. `["Shared Documents","HR"]` returns everything in HR and below. Hits carry the folder breadcrumb in their citation header and in `_meta["ladan.folderPath"]`.
- **Browsing.** `browse_documents` accepts `path_prefix` to navigate the tree like `ls`: it returns the immediate child folders (with recursive document counts) plus the documents in the subtree. Omit it to browse from the root.

Documents without a path (crawled pages, uploaded files) never match a `path_prefix`, so a folder-scoped query is implicitly push-document only.

## Pushing from a source system

The integrator owns the part that knows the source system. That is the deliberate boundary: Ladan holds no third-party credentials and runs no vendor-specific crawl. A watcher or a scheduled job enumerates the source, then POSTs to the bulk and file endpoints.

A minimal folder or FTP watcher is a few lines:

```ts
import { readdir, readFile } from "node:fs/promises";

const LADAN = process.env.LADAN_URL!;
const SOURCE_ID = process.env.PUSH_SOURCE_ID!;
const KEY = process.env.PUSH_API_KEY!;

const files = await readdir("/data/dropbox");
const documents = await Promise.all(
  files.map(async (name) => ({
    externalId: name, // stable id → re-runs upsert in place
    title: name,
    text: await readFile(`/data/dropbox/${name}`, "utf8"),
  })),
);

await fetch(`${LADAN}/api/sources/${SOURCE_ID}/documents/bulk`, {
  method: "POST",
  headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" },
  body: JSON.stringify({ documents }),
});
```

Run it on a cron. Because pushes upsert and dedup, re-running the whole set is safe and cheap.

## As an ETL destination

For SaaS sources with established connectors, do not write the connector. Point an ETL tool that already maintains it at the push endpoints. The push API is a plain REST destination.

- **[dlt](https://github.com/dlt-hub/dlt)** is the lowest-friction direct path. A dlt destination is a Python function, so a `@dlt.destination` that POSTs to the bulk and file endpoints lands a [REST API source](https://dlthub.com/docs/tutorial/rest-api) (SharePoint via Microsoft Graph, any bearer API) straight into Ladan with no intermediate store.
- **[Airbyte](https://docs.airbyte.com/integrations/sources/microsoft-sharepoint)** has mature, maintained source connectors (SharePoint with OAuth and incremental delta sync, and hundreds more). Its destinations target warehouses and vector stores rather than arbitrary REST, so reach the push API with a custom destination via the CDK, or land to Postgres and run a thin push job.
- **[Unstructured](https://docs.unstructured.io/open-source/ingestion/source-connectors/sharepoint)** is purpose-built for RAG and does the partitioning and chunking itself. Use it for the extraction half, then push its output.

The pattern is always the same: the tool owns source auth and change detection, Ladan owns indexing and retrieval.

## What push does not carry

Document-level source permissions (a SharePoint item's ACL, for example) are not propagated. Everything pushed into a collection is retrievable by any caller authorized for that collection. If per-document permission trimming matters, that is a separate capability (identity-filtered retrieval), not part of the push API.

## Operating

Push drain runs on the `file-ingest` worker. No extra role or queue to deploy. See [Deploy](./deploy.md) for worker roles and [Configuration](./configuration.md) for the `PUSH_*` tuning knobs.

### Drain scheduling

Pending documents are drained two ways. A write path enqueues a drain for its source as soon as it accepts a document, and a recurring **push-sweep** (every 30s) re-enqueues every source that still has pending rows, so a source recovers even if its inline enqueue was lost. Both go through `enqueuePushDrain`, which coalesces a burst of writes plus the sweep tick onto one queued drain under the fixed jobId `push-drain-<dataSourceId>` instead of one job per document. This relies on the coalescing-jobId convention (the re-fired job sets `removeOnComplete: true`); see [Background queues](./architecture.md#other-design-choices-worth-knowing) for why that flag is load-bearing. Source: `src/lib/queue/file-ingest-queue.ts`.

### Troubleshooting: documents stuck in `pending`

Symptom: a source's `pending` count never falls, the status endpoint stays non-zero, and browse/search show nothing for it. The worker log shows `push sweep re-enqueued pending sources` ticking every 30s but no matching `draining push source` / `push drain done` for that source.

Cause: a stale drain job is sitting in Redis under `push-drain-<dataSourceId>`, blocking the coalesced re-add (see [Background queues](./architecture.md#other-design-choices-worth-knowing)). This can happen to a source whose drain finished before a deploy that introduced the `removeOnComplete: true` behavior, since that fix only stops new jobs from lingering, it cannot evict one already stranded.

Recover by removing the stale job so the next sweep tick can re-add it:

```sh
JID="push-drain-<dataSourceId>"   # or dataset-pull-<dataSourceId>
redis-cli ZREM bull:file-ingest:completed "$JID"
redis-cli DEL  "bull:file-ingest:$JID"
```

Within one sweep interval the worker logs `draining push source` and the documents reach `ready`. To find every affected source, scan `bull:file-ingest:push-drain-*` / `bull:file-ingest:dataset-pull-*` and cross-check against sources with non-`ready` documents.
