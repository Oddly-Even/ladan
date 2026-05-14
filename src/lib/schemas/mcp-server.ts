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
    description: z
      .string()
      .max(1000)
      .default("")
      .optional()
      .openapi({
        description:
          "What the LLM reads when deciding whether to invoke this tool. Empty falls back to the kind's hardcoded default. Critical for disambiguating multiple instances of the same kind.",
      }),
    config: z.record(z.string(), z.unknown()).openapi({
      description:
        "Per-kind config. For `search_knowledge`, `{ collectionId: <uuid> }`.",
    }),
  })
  .openapi("McpServerToolAdd");

export const McpServerToolUpdateSchema = z
  .object({
    description: z.string().max(1000).optional(),
    config: z.record(z.string(), z.unknown()).optional(),
  })
  .openapi("McpServerToolUpdate");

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

/**
 * Patch shape for editing an existing MCP server. `slug` is intentionally
 * immutable — it's the URL identifier eneo's MCP-server config points at,
 * and renaming it would break every running integration. Bearer rotation
 * is a separate operation (not implemented yet); operators currently
 * "rotate" by deleting and recreating the server.
 */
export const McpServerUpdateSchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
  })
  .openapi("McpServerUpdate");

export type McpServerCreate = z.infer<typeof McpServerCreateSchema>;
export type McpServerUpdate = z.infer<typeof McpServerUpdateSchema>;
export type McpServerToolAdd = z.infer<typeof McpServerToolAddSchema>;
export type McpServerToolUpdate = z.infer<typeof McpServerToolUpdateSchema>;
