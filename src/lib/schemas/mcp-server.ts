import { z } from "@/lib/openapi/zod";
import { CollectionSlugSchema } from "./collection";

export const McpServerCreateSchema = z
  .object({
    slug: CollectionSlugSchema,
    name: z.string().min(1).max(200),
  })
  .openapi("McpServerCreate");

export const McpServerPublicSchema = z
  .object({
    id: z.uuid(),
    slug: z.string(),
    name: z.string(),
    mcpTokenPreview: z.string(),
    createdAt: z.iso.datetime(),
  })
  .openapi("McpServerPublic");

export const McpServerCreatedSchema = McpServerPublicSchema.extend({
  mcpBearerToken: z.string().openapi({
    description:
      "Bearer token for this MCP server. Returned exactly once at creation; only its 4-char preview is persisted.",
  }),
  mcpEndpoint: z.string().url(),
}).openapi("McpServerCreated");

export const McpServerToolAddSchema = z
  .object({
    toolKind: z.enum(["search_knowledge"]).openapi({
      description: "Implementation kind. Phase 1 only ships `search_knowledge`.",
    }),
    toolName: z
      .string()
      .min(1)
      .max(120)
      .regex(/^[a-z0-9_]+$/, "lowercase letters, digits, underscores"),
    config: z.record(z.string(), z.unknown()).openapi({
      description:
        "Per-kind config. For `search_knowledge`, `{ collectionId: <uuid> }`.",
    }),
  })
  .openapi("McpServerToolAdd");

export const McpServerToolPublicSchema = z
  .object({
    id: z.uuid(),
    mcpServerId: z.uuid(),
    toolKind: z.string(),
    toolName: z.string(),
    config: z.record(z.string(), z.unknown()),
    createdAt: z.iso.datetime(),
  })
  .openapi("McpServerToolPublic");

export type McpServerCreate = z.infer<typeof McpServerCreateSchema>;
export type McpServerToolAdd = z.infer<typeof McpServerToolAddSchema>;
