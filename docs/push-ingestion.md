# Push ingestion (the indexing API)

Ladan does not ship a connector per source system. There is no SharePoint connector, no Google Drive connector, no FTP connector. Instead Ladan exposes one generic **push API**: any external system POSTs documents to a collection, and the system that owns the data owns the extraction. This is the same model Glean (Indexing API), Vectara (Index Document API), and Azure AI Search (push model) use. You point a source at the endpoint. Ladan never grows a per-vendor adapter.

Use it to feed a collection from an in-house application, a case-management system, an FTP drop folder, an event webhook, or a generic ETL tool. For pull-based web sources (crawl a site on a schedule) use [crawl sources](./crawling.md) instead.

Source: `src/app/api/sources/[id]/documents/**`, `src/lib/data-sources/documents.ts`, `src/lib/data-sources/process-push-ingest.ts`.

## Model

A **push source** is a `data_source` of kind `push` inside a collection. Create one in the operator UI (Sources > Add source > Push API, or a collection's Sources tab) or over the [management MCP](./management-mcp.md). Creating it gives you the source id used in every endpoint path. Documents pushed to it become searchable through every MCP tool that exposes the owning collection.

Authentication is an **API key bearer** whose surfaces include `rest` (the REST data plane). Data-source scoping is per key: a key with no `api_key_data_source` rows reaches every push source, and a key with rows reaches exactly those sources (operator UI: the key's detail page, or `PUT /api/api-keys/{id}/data-sources`).

## Ingestion is asynchronous

A push request does a cheap write only. It validates the payload, computes a content hash, upserts a `source_document` row as `pending`, and returns `202` immediately. The chunking and embedding happen out of band on the **file-ingest worker** (the same worker that ingests uploaded files, so there is no separate worker to run). A document is searchable once it reaches `ready`.

Status lifecycle: `pending` to `indexing` to `ready`, or `failed` when chunk or embed throws. Poll `GET /api/sources/{id}/documents/status` to watch progress.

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

Body: `externalId` plus exactly one content field (`text`, `markdown`, or `json`). Optional `title`, `uri`, `mimeType`, and a free-form `metadata` object (article or Dublin Core dates in `metadata` set the document's sortable effective date). Returns `202` with `{ id, externalId, status }` where status is `pending` or `unchanged`.

### Bulk

`POST /api/sources/{id}/documents/bulk`

Send `{ "documents": [ ... ] }`, an array of the single-document payload, up to `PUSH_MAX_BATCH` (default 500) per request. Each item is reported in `results` without aborting the batch. Duplicate `externalId`s within one batch are rejected per item. This is the endpoint for streaming a whole corpus.

Backpressure: the endpoint returns `413` when the batch exceeds the cap, and `429` with `Retry-After: 30` when the global pending backlog exceeds `PUSH_MAX_QUEUE_DEPTH` (default 10000). A streaming client should honor `429` and back off.

### Binary file

`POST /api/sources/{id}/documents/file`

Send `multipart/form-data` with one `file` field. The bytes route through Ladan's existing file extractor (PDF, DOCX, and the other [supported types](./file-workbench.md)) and are indexed as a `file`-typed document tagged to the same source. Use this for Office and PDF items alongside the JSON endpoints for text.

### Status

`GET /api/sources/{id}/documents/status`

Returns per-status counts for the source (`pending`, `indexing`, `ready`, `failed`) plus `pendingTotal`, the global backlog the bulk endpoint enforces.

### Delete

`DELETE /api/sources/{id}/documents/{externalId}`

Removes the document and its chunks. Derived search rows clear on the next reconcile.

## Upsert and dedup semantics

`externalId` is the document's stable identity within the source. Re-pushing the same `externalId` updates the existing document and replaces its chunks. Use the source system's native id (a SharePoint item id, a CRM case number) so a re-sync upserts in place and never duplicates.

Every write is content-hashed over `externalId`, title, uri, mimeType, text, and metadata. An identical re-push is a true no-op: the row is not rewritten, nothing is re-embedded, and the response is `status: unchanged`. A re-sync of a corpus where most documents are unchanged does almost no work.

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
