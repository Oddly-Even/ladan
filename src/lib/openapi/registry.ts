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
import {
  CollectionCreateSchema,
  CollectionCreatedSchema,
  CollectionPublicSchema,
} from "@/lib/schemas/collection";
import {
  CrawlSourceCreateSchema,
  CrawlSourcePublicSchema,
} from "@/lib/schemas/crawl-source";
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
  summary: "Create a Collection. Returns the MCP bearer exactly once.",
  security: adminAuth,
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: CollectionCreateSchema } },
    },
  },
  responses: {
    201: {
      description:
        "Collection created. `mcpBearerToken` is the **only** time you'll see the cleartext — record it now.",
      content: { "application/json": { schema: CollectionCreatedSchema } },
    },
    400: { description: "Validation error" },
    401: { description: "Missing or invalid admin bearer" },
    409: { description: "Slug already taken" },
  },
});

registry.registerPath({
  method: "get",
  path: "/api/collections",
  summary: "List Collections (preview only — never returns the cleartext bearer)",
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
  summary: "Register a crawl source within a Collection. `updateIntervalMinutes` schedules auto-recrawl.",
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
