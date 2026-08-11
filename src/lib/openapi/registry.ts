/**
 * One OpenAPI registry per process. Each `app/api/.../route.ts` doesn't
 * register anything — instead we keep the path declarations centralized
 * here so the spec stays in sync with the route layout. If a route is
 * added without a matching entry below, the spec just won't document it
 * (no runtime impact).
 */
import { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";
import { z } from "@/lib/openapi/zod";
import {
  ProviderCredentialCreateSchema,
  ProviderCredentialPublicSchema,
} from "@/lib/schemas/provider-credential";
import {
  EmbeddingModelCreateSchema,
  EmbeddingModelPublicSchema,
} from "@/lib/schemas/embedding-model";
import { CompletionModelPublicSchema } from "@/lib/schemas/completion-model";
import { CollectionCreateSchema, CollectionPublicSchema } from "@/lib/schemas/collection";
import {
  CollectionWithPairedMcpSchema,
  McpServerFromTemplateCreateSchema,
  McpServerPublicSchema,
} from "@/lib/schemas/mcp-server";
import { CrawlSourcePublicSchema, CrawlSourceUpdateSchema } from "@/lib/schemas/crawl-source";
import { CrawlRunPublicSchema } from "@/lib/schemas/crawl-run";
import {
  CrawlSourcePreviewInputSchema,
  CrawlSourcePreviewSchema,
} from "@/lib/schemas/crawl-source-preview";
import {
  ApiKeyDataSourcesUpdateSchema,
  CollectionSourceCreateSchema,
  SourceDocumentBulkUpsertSchema,
  SourceDocumentFileResponseSchema,
  SourceDocumentUpsertSchema,
  SyncCompleteSchema,
} from "@/lib/schemas/data-source";

export const registry = new OpenAPIRegistry();

// Operator routes are gated by the session cookie set by
// POST /api/auth/login (or /api/auth/oidc/callback). Scripts authenticate
// by calling /api/auth/login first, then carrying the returned cookie on
// follow-up requests.
const sessionCookie = registry.registerComponent("securitySchemes", "OperatorSession", {
  type: "apiKey",
  in: "cookie",
  name: "ladan_session",
  description:
    "Encrypted session cookie set by POST /api/auth/login or the OIDC callback. Required on every operator route.",
});

const adminAuth = [{ [sessionCookie.name]: [] }];

// Per-MCP-server bearer (different scheme — token minted at server-create time).
const mcpBearerAuth = registry.registerComponent("securitySchemes", "McpServerBearer", {
  type: "http",
  scheme: "bearer",
  bearerFormat: "LADAN_API_KEY",
  description:
    "Operator-minted API key bearer. Used by api_key-mode MCP servers and service-to-service API routes such as upload/push ingestion.",
});

// Health
registry.registerPath({
  method: "get",
  path: "/api/healthz",
  summary: "Liveness check",
  responses: {
    200: {
      description: "Service is up",
      content: {
        "application/json": {
          schema: z.object({
            status: z.literal("ok"),
            service: z.string(),
            uptimeMs: z.number().int(),
          }),
        },
      },
    },
  },
});

registry.registerPath({
  method: "get",
  path: "/api/readyz",
  summary: "Readiness check (pings DB + Redis)",
  responses: {
    200: { description: "Dependencies reachable" },
    503: { description: "One or more dependencies are unreachable" },
  },
});

// Provider credentials
registry.registerPath({
  method: "post",
  path: "/api/provider-credentials",
  summary: "Register an LLM provider credential",
  security: adminAuth,
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: ProviderCredentialCreateSchema } },
    },
  },
  responses: {
    201: {
      description: "Credential registered (API key encrypted at rest)",
      content: { "application/json": { schema: ProviderCredentialPublicSchema } },
    },
    400: { description: "Validation error" },
    401: { description: "Missing or invalid operator session" },
  },
});

registry.registerPath({
  method: "get",
  path: "/api/provider-credentials",
  summary: "List provider credentials (preview only — never returns the key)",
  security: adminAuth,
  responses: {
    200: {
      description: "Credentials list",
      content: {
        "application/json": {
          schema: z.object({ items: z.array(ProviderCredentialPublicSchema) }),
        },
      },
    },
    401: { description: "Missing or invalid operator session" },
  },
});

registry.registerPath({
  method: "delete",
  path: "/api/provider-credentials/{id}",
  summary: "Delete a provider credential",
  security: adminAuth,
  request: { params: z.object({ id: z.uuid() }) },
  responses: {
    204: { description: "Deleted" },
    401: { description: "Missing or invalid operator session" },
    404: { description: "Not found" },
  },
});

// Embedding models
registry.registerPath({
  method: "post",
  path: "/api/embedding-models",
  summary:
    "Register an embedding model. Lazily creates `chunk_embedding_{dim}` if no model with that dim exists yet.",
  security: adminAuth,
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: EmbeddingModelCreateSchema } },
    },
  },
  responses: {
    201: {
      description: "Model registered",
      content: { "application/json": { schema: EmbeddingModelPublicSchema } },
    },
    400: { description: "Validation error" },
    401: { description: "Missing or invalid operator session" },
  },
});

registry.registerPath({
  method: "get",
  path: "/api/embedding-models",
  summary: "List embedding models",
  security: adminAuth,
  responses: {
    200: {
      description: "Embedding models list",
      content: {
        "application/json": {
          schema: z.object({ items: z.array(EmbeddingModelPublicSchema) }),
        },
      },
    },
    401: { description: "Missing or invalid operator session" },
  },
});

registry.registerPath({
  method: "post",
  path: "/api/embedding-models/{id}/set-default",
  summary:
    "Mark an embedding model as the deployment-wide default (used to pre-fill the operator's collection-create + template-pick dialogs). The previous default is cleared in the same transaction.",
  security: adminAuth,
  request: { params: z.object({ id: z.uuid() }) },
  responses: {
    200: {
      description: "Default updated",
      content: { "application/json": { schema: EmbeddingModelPublicSchema } },
    },
    400: { description: "Invalid id" },
    401: { description: "Missing or invalid operator session" },
    404: { description: "Not found" },
  },
});

registry.registerPath({
  method: "post",
  path: "/api/completion-models/{id}/set-default",
  summary:
    "Mark a completion model as the deployment-wide default (used to pre-fill the operator's file-workbench template parameter form). The previous default is cleared in the same transaction.",
  security: adminAuth,
  request: { params: z.object({ id: z.uuid() }) },
  responses: {
    200: {
      description: "Default updated",
      content: { "application/json": { schema: CompletionModelPublicSchema } },
    },
    400: { description: "Invalid id" },
    401: { description: "Missing or invalid operator session" },
    404: { description: "Not found" },
  },
});

// Collections
registry.registerPath({
  method: "post",
  path: "/api/collections",
  summary:
    "Create a Collection together with its paired `knowledge` MCP server (1:1 by slug). The MCP bearer is returned in plaintext exactly once.",
  security: adminAuth,
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: CollectionCreateSchema } },
    },
  },
  responses: {
    201: {
      description: "Collection + paired MCP server created",
      content: { "application/json": { schema: CollectionWithPairedMcpSchema } },
    },
    400: { description: "Validation error" },
    401: { description: "Missing or invalid operator session" },
    404: { description: "Embedding model not found" },
    409: { description: "Slug already taken (collection or paired MCP)" },
  },
});

registry.registerPath({
  method: "get",
  path: "/api/collections",
  summary: "List Collections",
  security: adminAuth,
  responses: {
    200: {
      description: "Collections list",
      content: {
        "application/json": {
          schema: z.object({ items: z.array(CollectionPublicSchema) }),
        },
      },
    },
    401: { description: "Missing or invalid operator session" },
  },
});

registry.registerPath({
  method: "delete",
  path: "/api/collections/{slug}",
  summary:
    "Delete a Collection AND cascade its paired MCP server (matched by slug). Sources stay (they may be referenced by other Collections). To delete sources too, see DELETE /api/sources/{id}.",
  security: adminAuth,
  request: { params: z.object({ slug: z.string() }) },
  responses: {
    204: { description: "Deleted" },
    401: { description: "Missing or invalid operator session" },
    404: { description: "Not found" },
  },
});

// MCP servers
registry.registerPath({
  method: "get",
  path: "/api/mcp-servers",
  summary:
    "List every MCP server in this deployment. Returns metadata only (preview, template, endpoint) — never the bearer plaintext.",
  security: adminAuth,
  responses: {
    200: {
      description: "MCP server list",
      content: {
        "application/json": {
          schema: z.object({ items: z.array(McpServerPublicSchema) }),
        },
      },
    },
    401: { description: "Missing or invalid operator session" },
  },
});

registry.registerPath({
  method: "post",
  path: "/api/mcp-servers",
  summary:
    "Provision a template-backed MCP server. Used by upstream hosts to mint a per-tenant `file-workbench` server; the paired `knowledge` server is auto-spawned via POST /api/collections instead. Bearer is returned in plaintext exactly once.",
  security: adminAuth,
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: McpServerFromTemplateCreateSchema } },
    },
  },
  responses: {
    201: {
      description: "MCP server created",
      content: { "application/json": { schema: McpServerPublicSchema } },
    },
    400: { description: "Validation error or unknown template" },
    401: { description: "Missing or invalid operator session" },
    409: { description: "Slug already taken" },
  },
});

registry.registerPath({
  method: "post",
  path: "/api/mcp-servers/{id}/rotate-bearer",
  summary:
    "Mint a fresh bearer for an existing MCP server. The new plaintext is returned exactly once; the old bearer is rejected immediately on /mcp/{slug}.",
  security: adminAuth,
  request: { params: z.object({ id: z.uuid() }) },
  responses: {
    200: {
      description: "Bearer rotated",
      content: { "application/json": { schema: McpServerPublicSchema } },
    },
    400: { description: "Invalid id" },
    401: { description: "Missing or invalid operator session" },
    404: { description: "Not found" },
  },
});

registry.registerPath({
  method: "delete",
  path: "/api/sources/{id}",
  summary:
    "Delete a CrawlSource and cascade-remove its runs/pages/chunks/embeddings. Only allowed when no Collection still references the source; otherwise returns 409 with the list of referencing Collection ids.",
  security: adminAuth,
  request: { params: z.object({ id: z.uuid() }) },
  responses: {
    204: { description: "Deleted" },
    401: { description: "Missing or invalid operator session" },
    404: { description: "Not found" },
    409: {
      description: "Source still linked to one or more Collections; unlink first",
      content: {
        "application/json": {
          schema: z.object({
            error: z.string(),
            linkedCollectionIds: z.array(z.uuid()),
            hint: z.string(),
          }),
        },
      },
    },
  },
});

// Crawl-source dry-run preview — Collection-independent
registry.registerPath({
  method: "post",
  path: "/api/preview/crawl-source",
  summary:
    "Dry-run probe of a candidate URL — sitemap probe, capped sample-crawl, robots.txt analysis, and a seed-reachability HEAD. No Collection required; creates no rows. Operators use this to decide whether a site is worth ingesting before registering a CrawlSource.",
  security: adminAuth,
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: CrawlSourcePreviewInputSchema } },
    },
  },
  responses: {
    200: {
      description: "Preview result",
      content: { "application/json": { schema: CrawlSourcePreviewSchema } },
    },
    400: { description: "Validation error" },
    401: { description: "Missing or invalid operator session" },
  },
});

// Crawl sources
registry.registerPath({
  method: "post",
  path: "/api/collections/{slug}/sources",
  summary:
    "Register a data source within a Collection. `kind: web` creates a crawl source; `kind: push` creates a webhook/API-fed source.",
  security: adminAuth,
  request: {
    params: z.object({ slug: z.string() }),
    body: {
      required: true,
      content: { "application/json": { schema: CollectionSourceCreateSchema } },
    },
  },
  responses: {
    201: {
      description: "Source registered",
      content: { "application/json": { schema: CrawlSourcePublicSchema } },
    },
    400: { description: "Validation error" },
    401: { description: "Missing or invalid operator session" },
    404: { description: "Collection not found" },
  },
});

registry.registerPath({
  method: "get",
  path: "/api/collections/{slug}/sources",
  summary: "List crawl sources in a Collection",
  security: adminAuth,
  request: { params: z.object({ slug: z.string() }) },
  responses: {
    200: {
      description: "Sources list",
      content: {
        "application/json": {
          schema: z.object({ items: z.array(CrawlSourcePublicSchema) }),
        },
      },
    },
    401: { description: "Missing or invalid operator session" },
  },
});

registry.registerPath({
  method: "patch",
  path: "/api/collections/{slug}/sources/{sourceId}",
  summary:
    "Patch-update a crawl source. Every body field is optional; absent fields are unchanged. The `slug` segment scopes the call — a 404 is returned when the source isn't linked to this Collection.",
  security: adminAuth,
  request: {
    params: z.object({ slug: z.string(), sourceId: z.uuid() }),
    body: {
      required: true,
      content: { "application/json": { schema: CrawlSourceUpdateSchema } },
    },
  },
  responses: {
    200: {
      description: "Source updated",
      content: { "application/json": { schema: CrawlSourcePublicSchema } },
    },
    400: { description: "Validation error" },
    401: { description: "Missing or invalid operator session" },
    404: { description: "Source not found in this collection" },
  },
});

const UnlinkSourceResponseSchema = z
  .object({
    unlinked: z.literal(true),
    deleted: z
      .boolean()
      .describe(
        "True when the unlink dropped the source's last collection link and the source row (with all its runs/pages/embeddings) was cascade-deleted.",
      ),
    remainingLinkCount: z
      .number()
      .int()
      .nonnegative()
      .describe("Number of Collections still referencing the source after the unlink."),
  })
  .openapi("UnlinkSourceResponse");

registry.registerPath({
  method: "delete",
  path: "/api/collections/{slug}/sources/{sourceId}",
  summary:
    "Unlink a crawl source from this Collection. If no other Collection references the source afterwards, the source row is cascade-deleted (runs, pages, embeddings, scheduler all go with it). Otherwise the source stays alive for the remaining Collections. To force-delete regardless of links, see DELETE /api/sources/{id}.",
  security: adminAuth,
  request: { params: z.object({ slug: z.string(), sourceId: z.uuid() }) },
  responses: {
    200: {
      description: "Source unlinked (and maybe cascade-deleted)",
      content: { "application/json": { schema: UnlinkSourceResponseSchema } },
    },
    401: { description: "Missing or invalid operator session" },
    404: { description: "Source not linked to this collection" },
  },
});

// Crawl runs
registry.registerPath({
  method: "post",
  path: "/api/collections/{slug}/sources/{sourceId}/runs",
  summary:
    'Trigger a one-off crawl run ("crawl now"). Body is optional; set `{force: true}` to skip the conditional-GET cache and re-download every page — useful when debugging stale CDN responses. Returns the queued run row.',
  security: adminAuth,
  request: {
    params: z.object({ slug: z.string(), sourceId: z.uuid() }),
    body: {
      required: false,
      content: {
        "application/json": {
          schema: z
            .object({
              force: z
                .boolean()
                .optional()
                .describe(
                  "When true, skip If-None-Match / If-Modified-Since headers and re-download every page.",
                ),
            })
            .openapi("CrawlRunTriggerBody"),
        },
      },
    },
  },
  responses: {
    202: {
      description: "Run accepted, queued for processing",
      content: { "application/json": { schema: CrawlRunPublicSchema } },
    },
    400: { description: "Validation error" },
    401: { description: "Missing or invalid operator session" },
    404: { description: "Source not found in this collection" },
  },
});

registry.registerPath({
  method: "get",
  path: "/api/collections/{slug}/sources/{sourceId}/runs",
  summary: "List the most recent crawl runs for a source",
  security: adminAuth,
  request: { params: z.object({ slug: z.string(), sourceId: z.uuid() }) },
  responses: {
    200: {
      description: "Run list (newest first)",
      content: {
        "application/json": {
          schema: z.object({ items: z.array(CrawlRunPublicSchema) }),
        },
      },
    },
    401: { description: "Missing or invalid operator session" },
    404: { description: "Source not found in this collection" },
  },
});

registry.registerPath({
  method: "get",
  path: "/api/collections/{slug}/sources/{sourceId}/runs/{runId}",
  summary: "Fetch one crawl run",
  security: adminAuth,
  request: {
    params: z.object({ slug: z.string(), sourceId: z.uuid(), runId: z.uuid() }),
  },
  responses: {
    200: {
      description: "Run row",
      content: { "application/json": { schema: CrawlRunPublicSchema } },
    },
    401: { description: "Missing or invalid operator session" },
    404: { description: "Run not found" },
  },
});

// ---------------------------------------------------------------------------
// Staging tier — generic byte storage for hosts that don't have their own
// file backend. Admin-bearer only. The LLM's MCP `ingest_urls` tool
// consumes staged URLs server-internally; the staging tier itself has no
// MCP scope.
// ---------------------------------------------------------------------------

const StagedUploadResponseSchema = z
  .object({
    id: z.uuid().describe("Opaque staging id (also embedded in `url`)."),
    url: z
      .url()
      .describe(
        "Self-URL handle — `{publicBaseUrl}/api/uploads/{id}`. Persist this host-side and pass to the LLM; the LLM calls `ingest_urls(url)` and the server short-circuits to consume the staged bytes.",
      ),
    name: z.string(),
    mime_type: z.string(),
    size_bytes: z.number().int().nonnegative(),
    expires_at: z.iso
      .datetime()
      .describe("ISO timestamp; the cleanup job purges rows past this (default 24h)."),
  })
  .openapi("StagedUploadResponse");

registry.registerPath({
  method: "post",
  path: "/api/uploads",
  summary:
    "Upload bytes to the generic staging tier. The response's `url` is what hosts persist (e.g. against a chat attachment) and later inject into the LLM's context. The LLM passes it to the MCP `ingest_urls` tool, which recognizes the self-URL, reads the bytes server-side, copies them into the calling MCP session, and one-shot-deletes the staging row.",
  description:
    "Auth: any non-revoked api_key bearer. Hosts already hold an api_key to call `/mcp/{slug}` and reuse it here. Staging doesn't bind to any specific MCP server, so any global or restricted key works.\n\n" +
    "Body: `multipart/form-data` with a `file` field. Accepted MIME types: `application/pdf`, `application/vnd.openxmlformats-officedocument.wordprocessingml.document`, `text/markdown`, `text/plain`.\n\n" +
    "Lifecycle: staged rows persist until the TTL (`STAGED_FILE_TTL_HOURS`, default 24) elapses (cleanup job purges). `ingest_urls` copies the bytes without consuming the staged row, so the same staging URL can be re-ingested until it expires.",
  security: [{ [mcpBearerAuth.name]: [] }],
  request: {
    body: {
      required: true,
      content: {
        "multipart/form-data": {
          schema: z.object({
            file: z.string().describe("Binary file contents (multipart field).") as never,
          }),
        },
      },
    },
  },
  responses: {
    202: {
      description: "Upload accepted; bytes staged.",
      content: { "application/json": { schema: StagedUploadResponseSchema } },
    },
    400: { description: "Validation error (missing file, empty file, malformed multipart)." },
    401: { description: "Missing or invalid operator session." },
    413: { description: "File too large (over `MAX_UPLOAD_BYTES`)." },
    415: { description: "Unsupported MIME type." },
    502: { description: "Storage write failed." },
  },
});

registry.registerPath({
  method: "post",
  path: "/api/sources/{id}/documents",
  summary:
    "Upsert one document into a push data source. Accepted immediately (202) and indexed asynchronously: the document is chunked, embedded, and reconciled into the owning Collection out of band, then becomes searchable through MCP tools that expose that Collection.",
  description:
    "Auth: api_key bearer with API access and the `ingest` capability (keys without a capability scope pass; a capability-scoped key missing `ingest` gets 403). Global keys can call any push source; restricted keys need an explicit data-source grant.\n\n" +
    "Body: send `externalId` plus exactly one content field (`text`, `markdown`, or `json`). Reusing the same `externalId` updates the existing document and replaces its chunks. An unchanged re-push (same content hash) is a no-op and returns `status: unchanged`.\n\n" +
    "Returns 409 when the source is paused. Poll `GET /api/sources/{id}/documents/status` for indexing progress.",
  security: [{ [mcpBearerAuth.name]: [] }],
  request: {
    params: z.object({ id: z.uuid() }),
    body: {
      required: true,
      content: { "application/json": { schema: SourceDocumentUpsertSchema } },
    },
  },
  responses: {
    202: {
      description: "Document accepted for asynchronous indexing.",
      content: {
        "application/json": {
          schema: z.object({
            id: z.uuid(),
            externalId: z.string(),
            status: z.enum(["pending", "unchanged"]),
            ignoredTags: z
              .array(z.string())
              .optional()
              .describe(
                "Present when the request carried `tags`: the keys dropped for not being approved vocabulary entries (`[]` = all applied).",
              ),
          }),
        },
      },
    },
    400: { description: "Validation error." },
    401: { description: "Missing, invalid, or out-of-scope bearer." },
    403: { description: "Bearer lacks the `ingest` capability." },
    404: { description: "Push data source not found." },
    409: { description: "Source is paused." },
    413: { description: "Request body too large." },
  },
});

registry.registerPath({
  method: "post",
  path: "/api/sources/{id}/documents/bulk",
  summary:
    "Upsert a batch of documents into a push data source in one request. Each item is accepted cheaply and indexed asynchronously; per-item outcomes are reported in `results` without aborting the batch.",
  description:
    "Auth: api_key bearer with API access (same scoping as the single-document endpoint).\n\n" +
    "Send `documents`, an array of the single-document payload. Duplicate `externalId`s within one batch are rejected per-item. Returns 413 when the batch exceeds the configured `PUSH_MAX_BATCH`, and 429 (with `Retry-After`) when the global pending backlog exceeds `PUSH_MAX_QUEUE_DEPTH` — a streaming client should honor it and back off.",
  security: [{ [mcpBearerAuth.name]: [] }],
  request: {
    params: z.object({ id: z.uuid() }),
    body: {
      required: true,
      content: { "application/json": { schema: SourceDocumentBulkUpsertSchema } },
    },
  },
  responses: {
    202: {
      description: "Batch accepted; see per-item results.",
      content: {
        "application/json": {
          schema: z.object({
            counts: z.object({
              accepted: z.number(),
              unchanged: z.number(),
              rejected: z.number(),
              total: z.number(),
            }),
            results: z.array(
              z.object({
                externalId: z.string(),
                status: z.enum(["accepted", "unchanged", "rejected"]),
                id: z.uuid().optional(),
                error: z.string().optional(),
                ignoredTags: z
                  .array(z.string())
                  .optional()
                  .describe(
                    "Present when the item carried `tags`: the keys dropped for not being approved vocabulary entries.",
                  ),
              }),
            ),
          }),
        },
      },
    },
    400: { description: "Validation error." },
    401: { description: "Missing, invalid, or out-of-scope bearer." },
    403: { description: "Bearer lacks the `ingest` capability." },
    404: { description: "Push data source not found." },
    409: { description: "Source is paused." },
    413: { description: "Batch exceeds PUSH_MAX_BATCH, or the request body is too large." },
    429: { description: "Pending backlog saturated; retry after the indicated delay." },
  },
});

registry.registerPath({
  method: "post",
  path: "/api/sources/{id}/documents/file",
  summary:
    "Push a binary document (PDF, DOCX, …) into a push data source. The bytes route through the file extractor and are indexed asynchronously as a `file`-typed document under the same source.",
  description:
    "Auth: api_key bearer with API access (same scoping as the JSON endpoints).\n\n" +
    "Send `multipart/form-data` with a single `file` field, plus an optional `externalId` field (1-500 chars) — the binary counterpart of the JSON documents' stable identity. With an `externalId`, re-sending identical bytes is a no-op (`kind: unchanged`), changed bytes replace the previous document and its chunks, and `DELETE /documents/{externalId}` removes it. Returns 409 when the source is paused, 413/415 for oversize/unsupported files.",
  security: [{ [mcpBearerAuth.name]: [] }],
  request: {
    params: z.object({ id: z.uuid() }),
    body: {
      required: true,
      content: {
        "multipart/form-data": {
          schema: z.object({
            file: z.string().describe("Binary file contents (multipart field).") as never,
            externalId: z
              .string()
              .min(1)
              .max(500)
              .optional()
              .describe(
                "Stable document identity within the source — enables upsert-in-place and delete.",
              ),
          }),
        },
      },
    },
  },
  responses: {
    202: {
      description: "File accepted for asynchronous extraction + indexing.",
      content: { "application/json": { schema: SourceDocumentFileResponseSchema } },
    },
    400: { description: "Missing or malformed multipart body." },
    401: { description: "Missing, invalid, or out-of-scope bearer." },
    403: { description: "Bearer lacks the `ingest` capability." },
    404: { description: "Push data source not found." },
    409: { description: "Source is paused." },
    413: { description: "File too large." },
    415: { description: "Unsupported file type." },
  },
});

registry.registerPath({
  method: "get",
  path: "/api/sources/{id}/documents/status",
  summary:
    "Indexing progress for a push data source: per-status document counts for this source plus the global pending backlog.",
  security: [{ [mcpBearerAuth.name]: [] }],
  request: {
    params: z.object({ id: z.uuid() }),
  },
  responses: {
    200: {
      description: "Progress snapshot.",
      content: {
        "application/json": {
          schema: z.object({
            dataSourceId: z.uuid(),
            counts: z.object({
              pending: z.number(),
              indexing: z.number(),
              ready: z.number(),
              failed: z.number(),
            }),
            pendingTotal: z.number(),
          }),
        },
      },
    },
    401: { description: "Missing, invalid, or out-of-scope bearer." },
  },
});

registry.registerPath({
  method: "delete",
  path: "/api/sources/{id}/documents/{externalId}",
  summary:
    "Delete one document from a push data source by external id — JSON documents and binary files (pushed via /documents/file with that `externalId`) alike. Chunks and derived search rows are removed through cascade + reconcile.",
  security: [{ [mcpBearerAuth.name]: [] }],
  request: {
    params: z.object({ id: z.uuid(), externalId: z.string() }),
  },
  responses: {
    204: { description: "Deleted." },
    401: { description: "Missing, invalid, or out-of-scope bearer." },
    403: { description: "Bearer lacks the `ingest` capability." },
    404: { description: "Document not found." },
  },
});

registry.registerPath({
  method: "post",
  path: "/api/sources/{id}/sync/complete",
  summary:
    "Close out a full re-sync of a push data source: delete every document not seen since `since`. Use this to reconcile deletions a pusher can't detect incrementally — record a timestamp before the sync, re-push everything that still exists, then call this with that timestamp.",
  description:
    "Auth: api_key bearer with API access (same scoping as the document endpoints).\n\n" +
    "Every push (including an unchanged no-op) bumps the document's `last_seen_at`, so after a full re-sync the documents with `last_seen_at < since` are exactly the ones removed upstream. They are deleted and their chunks reconciled out of band. `since` is required — there is no 'delete everything' mode. Pass `dryRun: true` to get the count without deleting.",
  security: [{ [mcpBearerAuth.name]: [] }],
  request: {
    params: z.object({ id: z.uuid() }),
    body: {
      required: true,
      content: { "application/json": { schema: SyncCompleteSchema } },
    },
  },
  responses: {
    202: {
      description: "Sweep accepted; reports how many documents were deleted (or would be).",
      content: {
        "application/json": {
          schema: z.object({
            dataSourceId: z.uuid(),
            deleted: z.number(),
            dryRun: z.boolean(),
          }),
        },
      },
    },
    400: { description: "Validation error (e.g. missing or malformed `since`)." },
    401: { description: "Missing, invalid, or out-of-scope bearer." },
    403: { description: "Bearer lacks the `ingest` capability." },
    404: { description: "Push data source not found." },
  },
});

registry.registerPath({
  method: "put",
  path: "/api/api-keys/{id}/data-sources",
  summary:
    "Replace an API key's push-source grants. Scopes which push data sources the key may write to. A key with no grants reaches every source; a non-empty set restricts it to exactly those.",
  description:
    "Auth: operator session (this is an admin route, not an api_key bearer call). Send the full grant set in `dataSourceIds` — it is a replace, not a merge, so an empty array clears all grants.",
  security: [{ [sessionCookie.name]: [] }],
  request: {
    params: z.object({ id: z.uuid() }),
    body: {
      required: true,
      content: { "application/json": { schema: ApiKeyDataSourcesUpdateSchema } },
    },
  },
  responses: {
    200: {
      description: "Grants replaced; echoes the stored set.",
      content: { "application/json": { schema: ApiKeyDataSourcesUpdateSchema } },
    },
    400: { description: "Invalid id or body." },
    401: { description: "Missing or invalid operator session." },
    404: { description: "API key not found." },
  },
});

registry.registerPath({
  method: "get",
  path: "/api/uploads/{id}",
  summary:
    "Download the bytes of a staged file. Mostly for parity / ops debug — the production consume path (LLM-driven `ingest_urls`) reads from S3 server-internally, not through this HTTP endpoint.",
  description:
    "Auth: any non-revoked api_key bearer. Returns the original bytes with `Content-Type`, `Content-Length`, and `Content-Disposition: attachment; filename*=UTF-8''{encoded-name}`.",
  security: [{ [mcpBearerAuth.name]: [] }],
  request: {
    params: z.object({ id: z.uuid() }),
  },
  responses: {
    200: {
      description: "Staged file bytes.",
      content: {
        "application/octet-stream": {
          schema: z.string().describe("Binary file contents.") as never,
        },
      },
    },
    401: { description: "Missing or invalid operator session." },
    404: { description: "Staged file not found (consumed, expired, or never existed)." },
    502: { description: "Storage read failed." },
  },
});
