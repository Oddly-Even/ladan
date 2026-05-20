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

export const CollectionPublicSchema = z
  .object({
    id: z.uuid(),
    slug: z.string(),
    name: z.string(),
    embeddingModelId: z.uuid(),
    externallyManaged: z.boolean().openapi({
      description:
        "`true` when an upstream integration (typically eneo) provisioned this collection. Lifecycle hint, not an authorization gate — the operator UI still allows edits + deletes but collapses these rows into an accordion.",
    }),
    createdAt: z.iso.datetime(),
  })
  .openapi("CollectionPublic");

/**
 * Patch shape for editing an existing Collection. Only `name` is editable —
 * `slug` is intentionally immutable (eneo + MCP tools store the URL or the
 * collection id, but operators who paste `/mcp/{slug}` into eneo's config
 * shouldn't have their links broken by an in-place rename), and
 * `embeddingModelId` swaps are deferred to Phase 2 (the embedding migration
 * job — `[[project-eneo-knowledge-stack]]` memory has the design).
 */
export const CollectionUpdateSchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
  })
  .openapi("CollectionUpdate");

export type CollectionCreate = z.infer<typeof CollectionCreateSchema>;
export type CollectionUpdate = z.infer<typeof CollectionUpdateSchema>;
export type CollectionPublicSerialized = z.infer<typeof CollectionPublicSchema>;
