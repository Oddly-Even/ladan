import { z } from "@/lib/openapi/zod";
import { CollectionPublicSchema, CollectionSlugSchema } from "./collection";

/**
 * Discriminator for how `/mcp/{slug}` authenticates inbound requests:
 *   - `static_bearer` (default): argon2-hashed bearer minted at create time,
 *     returned once. Machine-to-machine; no caller identity flows to tools.
 *   - `oauth`: JWT validated against the deployment's OAUTH_ISSUER. The
 *     `requiredScopes` array gates access — `null` inherits the
 *     deployment-wide `OAUTH_DEFAULT_SCOPES`, `[]` is an explicit "no scope
 *     check" override, and a non-empty array fully replaces the default.
 */
export const McpServerAuthSchema = z
  .discriminatedUnion("mode", [
    z.object({ mode: z.literal("static_bearer") }),
    z.object({
      mode: z.literal("oauth"),
      requiredScopes: z.array(z.string().min(1).max(200)).max(50).nullable().optional(),
    }),
  ])
  .openapi("McpServerAuth");

export const McpServerCreateSchema = z
  .object({
    slug: CollectionSlugSchema,
    name: z.string().min(1).max(200),
    auth: McpServerAuthSchema.optional(),
  })
  .openapi("McpServerCreate");

/**
 * Generic creator for a template-backed MCP server. Used by
 * `POST /api/mcp-servers`. `templateId` selects a template registered in
 * `src/mcp-templates/`; `parameterValues` is validated against that
 * template's declared parameter schema. The collection-paired
 * `knowledge` server is provisioned implicitly via `POST /api/collections`
 * — this endpoint exists primarily for `file-workbench` provisioning.
 */
export const McpServerFromTemplateCreateSchema = z
  .object({
    slug: CollectionSlugSchema,
    name: z.string().min(1).max(200),
    templateId: z.string().min(1).max(120),
    parameterValues: z.record(z.string(), z.unknown()).openapi({
      description:
        "Operator-supplied values for the template's declared parameters. Shape is template-dependent.",
    }),
    auth: McpServerAuthSchema.optional(),
  })
  .openapi("McpServerFromTemplateCreate");

export const McpServerPublicSchema = z
  .object({
    id: z.uuid(),
    slug: z.string(),
    name: z.string(),
    authMode: z.enum(["static_bearer", "oauth"]).openapi({
      description:
        "How `/mcp/{slug}` authenticates callers. `static_bearer` carries `mcpTokenPreview`; `oauth` carries `requiredScopes` (null = inherit deployment defaults).",
    }),
    mcpTokenPreview: z.string().nullable().openapi({
      description:
        "First 4 characters of the argon2-hashed bearer, for operator-visible identification. `null` for oauth-mode servers.",
    }),
    requiredScopes: z.array(z.string()).nullable().openapi({
      description:
        "Per-server OAuth scope requirements. `null` inherits OAUTH_DEFAULT_SCOPES; `[]` explicitly disables scope checking; non-empty array replaces the default. Always `null` for static_bearer servers.",
    }),
    templateId: z.string().nullable(),
    externallyManaged: z.boolean().openapi({
      description:
        "`true` when an upstream integration (typically eneo) provisioned this server, or it was auto-spawned from a `POST /api/collections` call. Lifecycle hint, not an authorization gate.",
    }),
    createdAt: z.iso.datetime(),
    mcpEndpoint: z.string().url().openapi({
      description: "Public URL of this MCP server, derived from PUBLIC_BASE_URL + slug.",
    }),
  })
  .openapi("McpServerPublic");

export const McpServerCreatedSchema = McpServerPublicSchema.extend({
  mcpBearerToken: z.string().nullable().openapi({
    description:
      "Bearer token for this MCP server (static_bearer mode only — returned exactly once). `null` for oauth-mode servers, which carry no static bearer.",
  }),
}).openapi("McpServerCreated");

/**
 * Response shape for `POST /api/collections` — the collection row plus the
 * paired knowledge MCP server (bearer plaintext returned exactly once).
 * Lives here to avoid a circular import between `collection.ts` and
 * `mcp-server.ts`.
 */
export const CollectionWithPairedMcpSchema = z
  .object({
    collection: CollectionPublicSchema,
    mcpServer: McpServerCreatedSchema,
  })
  .openapi("CollectionWithPairedMcp");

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
    description: z.string().max(1000).default("").optional().openapi({
      description:
        "What the LLM reads when deciding whether to invoke this tool. Empty falls back to the kind's hardcoded default. Critical for disambiguating multiple instances of the same kind.",
    }),
    config: z.record(z.string(), z.unknown()).openapi({
      description: "Per-kind config. For `search_knowledge`, `{ collectionId: <uuid> }`.",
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
    /**
     * Edit per-server OAuth scope requirements (only meaningful when the
     * row is already authMode='oauth'). Pass `null` to inherit the
     * deployment defaults; an empty array to disable scope checking; a
     * non-empty array to replace the default. Omitting this field leaves
     * the existing value untouched.
     */
    requiredScopes: z.array(z.string().min(1).max(200)).max(50).nullable().optional(),
  })
  .openapi("McpServerUpdate");

export type McpServerCreate = z.infer<typeof McpServerCreateSchema>;
export type McpServerUpdate = z.infer<typeof McpServerUpdateSchema>;
export type McpServerToolAdd = z.infer<typeof McpServerToolAddSchema>;
export type McpServerToolUpdate = z.infer<typeof McpServerToolUpdateSchema>;
