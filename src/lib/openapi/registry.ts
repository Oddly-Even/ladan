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
import { CollectionCreateSchema, CollectionPublicSchema } from "@/lib/schemas/collection";
import { CrawlSourceCreateSchema, CrawlSourcePublicSchema } from "@/lib/schemas/crawl-source";
import { CrawlRunPublicSchema } from "@/lib/schemas/crawl-run";
import {
  CrawlSourcePreviewInputSchema,
  CrawlSourcePreviewSchema,
} from "@/lib/schemas/crawl-source-preview";

export const registry = new OpenAPIRegistry();

// Reusable bearer security scheme.
const bearerAuth = registry.registerComponent("securitySchemes", "AdminBearer", {
  type: "http",
  scheme: "bearer",
  bearerFormat: "ADMIN_SECRET",
  description: "Set `Authorization: Bearer <ADMIN_SECRET>` on every operator route.",
});

// Make every operator route require the AdminBearer security scheme.
const adminAuth = [{ [bearerAuth.name]: [] }];

// Per-MCP-server bearer (different scheme — token minted at server-create time).
const mcpBearerAuth = registry.registerComponent("securitySchemes", "McpServerBearer", {
  type: "http",
  scheme: "bearer",
  bearerFormat: "MCP_SERVER_TOKEN",
  description:
    "Per-MCP-server bearer minted at server-create time. Used by the MCP wire endpoint at `/mcp/{slug}` and by the file storage endpoints under `/api/files`.",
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
    401: { description: "Missing or invalid admin bearer" },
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
    401: { description: "Missing or invalid admin bearer" },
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
    401: { description: "Missing or invalid admin bearer" },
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
    401: { description: "Missing or invalid admin bearer" },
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
    401: { description: "Missing or invalid admin bearer" },
  },
});

// Collections
registry.registerPath({
  method: "post",
  path: "/api/collections",
  summary: "Create a Collection. MCP exposure is configured separately under /api/mcp-servers.",
  security: adminAuth,
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: CollectionCreateSchema } },
    },
  },
  responses: {
    201: {
      description: "Collection created",
      content: { "application/json": { schema: CollectionPublicSchema } },
    },
    400: { description: "Validation error" },
    401: { description: "Missing or invalid admin bearer" },
    409: { description: "Slug already taken" },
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
    401: { description: "Missing or invalid admin bearer" },
  },
});

registry.registerPath({
  method: "delete",
  path: "/api/collections/{slug}",
  summary:
    "Delete a Collection. Sources stay (they may be referenced by other Collections). To delete sources too, see DELETE /api/sources/{id}.",
  security: adminAuth,
  request: { params: z.object({ slug: z.string() }) },
  responses: {
    204: { description: "Deleted" },
    401: { description: "Missing or invalid admin bearer" },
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
    401: { description: "Missing or invalid admin bearer" },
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
    401: { description: "Missing or invalid admin bearer" },
  },
});

// Crawl sources
registry.registerPath({
  method: "post",
  path: "/api/collections/{slug}/sources",
  summary:
    "Register a crawl source within a Collection. `updateIntervalMinutes` schedules auto-recrawl.",
  security: adminAuth,
  request: {
    params: z.object({ slug: z.string() }),
    body: {
      required: true,
      content: { "application/json": { schema: CrawlSourceCreateSchema } },
    },
  },
  responses: {
    201: {
      description: "Source registered",
      content: { "application/json": { schema: CrawlSourcePublicSchema } },
    },
    400: { description: "Validation error" },
    401: { description: "Missing or invalid admin bearer" },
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
    401: { description: "Missing or invalid admin bearer" },
  },
});

// Crawl runs
registry.registerPath({
  method: "post",
  path: "/api/collections/{slug}/sources/{sourceId}/runs",
  summary: "Trigger a one-off crawl run for a source. Returns the queued run row.",
  security: adminAuth,
  request: { params: z.object({ slug: z.string(), sourceId: z.uuid() }) },
  responses: {
    202: {
      description: "Run accepted, queued for processing",
      content: { "application/json": { schema: CrawlRunPublicSchema } },
    },
    401: { description: "Missing or invalid admin bearer" },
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
    401: { description: "Missing or invalid admin bearer" },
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
    401: { description: "Missing or invalid admin bearer" },
    404: { description: "Run not found" },
  },
});

// ---------------------------------------------------------------------------
// file-workbench REST surface — service-to-service file storage for hosts
// that lack their own file backend (e.g. eneo). Auth uses the per-MCP-server
// bearer, NOT the admin bearer. The MCP wire endpoint at `/mcp/{slug}` shares
// the same bearer and is the LLM-facing surface.
// ---------------------------------------------------------------------------

const McpUploadResponseSchema = z
  .object({
    file_id: z.uuid(),
    url: z
      .url()
      .describe(
        "Canonical URL for the file's bytes — `{publicBaseUrl}/api/files/{file_id}`. Persist this host-side and pass to the MCP `ingest_url` tool later.",
      ),
    status: z.enum(["queued", "processing", "ready", "failed"]),
    name: z.string(),
    mime_type: z.string(),
    size_bytes: z.number().int().nonnegative(),
    expires_at: z.iso
      .datetime()
      .nullable()
      .describe(
        "Set for session-scoped uploads (TTL from template); null for host-scoped (permanent).",
      ),
  })
  .openapi("McpUploadResponse");

registry.registerPath({
  method: "post",
  path: "/api/files",
  summary:
    "Upload a file. Service-to-service storage path used by storage-less hosts (e.g. eneo). The response's `url` is what hosts persist and later hand to the file-workbench MCP `ingest_url` tool (where it short-circuits since it's our own URL).",
  description:
    "Auth — two accepted shapes:\n" +
    "1. **Per-MCP-server bearer** (pick `McpServerBearer` in the dropdown). The bearer alone identifies the owning server.\n" +
    "2. **ADMIN_SECRET**. The MCP server slug is resolved in this order: (a) `X-Mcp-Server: <slug>` request header (explicit override), (b) `FILE_STORAGE_DEFAULT_SERVER_SLUG` env, (c) auto-detect — when the deployment has exactly one file-workbench MCP server, that one is used. Single-tenant deployments thus get a truly slug-blind upload contract (eneo's pattern: just `Authorization` + `Mcp-Session-Id`).\n\n" +
    "Optional `Mcp-Session-Id` header:\n" +
    "- **Present** → session-scoped, ephemeral (TTL from the template's `file_ttl_hours` param).\n" +
    "- **Absent** → host-scoped, permanent. Visible from any session under this server; never auto-expires. This is the pattern for hosts that persist the returned `url` long-term.\n\n" +
    "Body: `multipart/form-data` with a `file` field. Accepted MIME types: `application/pdf`, `application/vnd.openxmlformats-officedocument.wordprocessingml.document`, `text/markdown`, `text/plain`.\n\n" +
    "Returns 202 with the upload metadata immediately; the worker chunks + embeds the file asynchronously. Use the MCP `qa`/`summarize` tools to read the indexed content (they 409 on `status != 'ready'` until ingest completes).",
  security: [{ [bearerAuth.name]: [] }, { [mcpBearerAuth.name]: [] }],
  request: {
    headers: z.object({
      "X-Mcp-Server": z
        .string()
        .optional()
        .describe(
          "Required when authenticating with ADMIN_SECRET; identifies the owning MCP server. Ignored when using a per-MCP-server bearer.",
        ),
      "Mcp-Session-Id": z
        .string()
        .optional()
        .describe("Optional — present ⇒ session-scoped ephemeral; absent ⇒ host-scoped permanent."),
    }),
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
      description: "Upload accepted; ingest queued.",
      content: { "application/json": { schema: McpUploadResponseSchema } },
    },
    400: { description: "Validation error (missing file, empty file, malformed multipart)." },
    401: { description: "Missing or invalid MCP server bearer." },
    409: { description: "Server is not bound to the `file-workbench` template." },
    413: { description: "File too large (over `MAX_UPLOAD_BYTES`)." },
    415: { description: "Unsupported MIME type." },
    429: {
      description: "Per-session file cap reached (session-scoped uploads only).",
    },
  },
});

registry.registerPath({
  method: "get",
  path: "/api/files/{fileId}",
  summary:
    "Download a file's original bytes. This is the endpoint the `url` field from the upload response points at — hosts hand the URL to the LLM, which passes it to the file-workbench MCP `ingest_url` tool, which short-circuits when the URL is one of ours.",
  description:
    "Auth — two accepted shapes (same as `POST /api/files`):\n" +
    "1. **Per-MCP-server bearer** — bearer identifies the server.\n" +
    "2. **ADMIN_SECRET + `X-Mcp-Server: <slug>` header**.\n\n" +
    "Cross-server isolation: a bearer (or admin+slug) for server A cannot fetch files belonging to server B even if the file_id is known — the response 404s.\n\n" +
    "Streams bytes with the file's recorded `Content-Type`, `Content-Length`, and `Content-Disposition: attachment; filename*=UTF-8''{encoded-name}`.",
  security: [{ [bearerAuth.name]: [] }, { [mcpBearerAuth.name]: [] }],
  request: {
    params: z.object({ fileId: z.uuid() }),
    headers: z.object({
      "X-Mcp-Server": z
        .string()
        .optional()
        .describe(
          "Required when authenticating with ADMIN_SECRET; identifies the owning MCP server.",
        ),
    }),
  },
  responses: {
    200: {
      description: "File bytes",
      content: {
        "application/octet-stream": {
          schema: z.string().describe("Binary file contents.") as never,
        },
      },
    },
    401: { description: "Missing or invalid MCP server bearer." },
    404: { description: "File not found for this server." },
    409: { description: "File exists but is not yet `ready` (still queued/processing/failed)." },
    502: { description: "Storage read failed." },
  },
});
