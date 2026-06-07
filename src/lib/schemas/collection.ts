import { z } from "@/lib/openapi/zod";

export const CollectionSlugSchema = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/, {
    message: "slug must be lowercase letters, digits, and hyphens (no leading/trailing hyphen)",
  });

export const CollectionCreateSchema = z
  .object({
    slug: CollectionSlugSchema,
    name: z.string().min(1).max(200),
    /**
     * Optional. When omitted, the server uses the embedding model flagged
     * `is_default = true` (see `POST /api/embedding-models/{id}/set-default`).
     * Returns 400 if omitted AND no default has been set on the deployment.
     */
    embeddingModelId: z.uuid().optional(),
  })
  .openapi("CollectionCreate");

const CollectionMcpAuthSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("api_key") }),
  z.object({
    mode: z.literal("oauth"),
    requiredScopes: z.array(z.string().min(1).max(200)).max(50).nullable().optional(),
  }),
  z.object({ mode: z.literal("none") }),
]);

export const CollectionMcpExposureSchema = z.discriminatedUnion("enabled", [
  z.object({ enabled: z.literal(false) }),
  z.object({
    enabled: z.literal(true),
    slug: CollectionSlugSchema.optional(),
    name: z.string().min(1).max(200).optional(),
    auth: CollectionMcpAuthSchema.optional(),
  }),
]);

export const CollectionCreateWithMcpSchema = CollectionCreateSchema.extend({
  mcpExposure: CollectionMcpExposureSchema.optional(),
}).openapi("CollectionCreateWithMcp");

/**
 * Body an external knowledge provider (e.g. Eneo) sends to the
 * provisioning-bearer path of `POST /api/collections`. Only `name` is required —
 * the slug is derived server-side when absent (the usual case; the provider
 * sends just a name).
 */
export const ExternalKnowledgeCollectionCreateSchema = z
  .object({
    name: z.string().min(1).max(200),
    slug: CollectionSlugSchema.optional(),
    embeddingModelId: z.uuid().optional(),
    group: z.string().min(1).max(200).optional().openapi({
      description:
        "Grouping bucket for the minted grant (the provider's parent object, e.g. an assistant or space). Surfaces in the operator grant list.",
    }),
    tags: z
      .array(z.string().min(1).max(60))
      .max(50)
      .optional()
      .openapi({ description: "Freeform tag labels applied to the minted grant." }),
    origin: z.string().min(1).max(120).optional().openapi({
      description:
        "Navigation origin recorded on the minted grant. Defaults to 'external-knowledge'; a named provider can pass its own constant (e.g. 'eneo').",
    }),
  })
  .openapi("ExternalKnowledgeCollectionCreate");

export const ExternalKnowledgeCollectionRegroupSchema = z
  .object({
    group: z
      .string()
      .min(1)
      .max(200)
      .nullable()
      .optional()
      .openapi({ description: "New grouping bucket. Pass null to move the grant to Ungrouped." }),
    tags: z
      .array(z.string().min(1).max(60))
      .max(50)
      .optional()
      .openapi({ description: "Replacement set of tag labels (omit to leave tags unchanged)." }),
  })
  .openapi("ExternalKnowledgeCollectionRegroup");

export const CollectionPublicSchema = z
  .object({
    id: z.uuid(),
    slug: z.string(),
    name: z.string(),
    embeddingModelId: z.uuid(),
    externallyManaged: z.boolean().openapi({
      description:
        "`true` when an upstream integration provisioned this collection. Lifecycle hint, not an authorization gate — the operator UI still allows edits + deletes but collapses these rows into an accordion.",
    }),
    createdAt: z.iso.datetime(),
  })
  .openapi("CollectionPublic");

/**
 * Patch shape for editing an existing Collection. Only `name` is editable —
 * `slug` is intentionally immutable (upstream hosts + MCP tools store the
 * URL or the collection id, and operators who paste `/mcp/{slug}` into a
 * host config shouldn't have their links broken by an in-place rename),
 * and `embeddingModelId` swaps are deferred to Phase 2 (the embedding
 * migration job — `[[project-ladan-stack]]` memory has the design).
 */
export const CollectionUpdateSchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
  })
  .openapi("CollectionUpdate");

export type CollectionCreate = z.infer<typeof CollectionCreateSchema>;
export type CollectionCreateWithMcp = z.infer<typeof CollectionCreateWithMcpSchema>;
export type CollectionUpdate = z.infer<typeof CollectionUpdateSchema>;
export type CollectionPublicSerialized = z.infer<typeof CollectionPublicSchema>;
