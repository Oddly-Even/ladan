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
    embeddingModelId: z.uuid(),
  })
  .openapi("CollectionCreate");

export const CollectionPublicSchema = z
  .object({
    id: z.uuid(),
    slug: z.string(),
    name: z.string(),
    embeddingModelId: z.uuid(),
    mcpTokenPreview: z.string(),
    mcpEndpoint: z.string().url().optional(),
    createdAt: z.iso.datetime(),
  })
  .openapi("CollectionPublic");

export const CollectionCreatedSchema = CollectionPublicSchema.extend({
  mcpBearerToken: z.string().openapi({
    description:
      "The Bearer token to register in eneo's MCP-server config. Returned exactly once at creation; only its 4-char preview is persisted.",
  }),
  mcpEndpoint: z.string().url(),
}).openapi("CollectionCreated");

export type CollectionCreate = z.infer<typeof CollectionCreateSchema>;
export type CollectionPublicSerialized = z.infer<typeof CollectionPublicSchema>;
export type CollectionCreatedSerialized = z.infer<typeof CollectionCreatedSchema>;
