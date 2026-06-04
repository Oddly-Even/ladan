import { z } from "@/lib/openapi/zod";
import { CollectionPublicSchema, CollectionSlugSchema } from "./collection";

/**
 * Discriminator for how `/mcp/{slug}` authenticates inbound requests:
 *   - `api_key` (default): caller presents an `api_key` row's cleartext
 *     token as a bearer. Keys are managed at `/api-keys`; each key has its
 *     own scope (global or restricted to specific MCP servers).
 *   - `oauth`: JWT validated against the deployment's OAUTH_ISSUER. The
 *     `requiredScopes` array gates access — `null` inherits the
 *     deployment-wide `OAUTH_DEFAULT_SCOPES`, `[]` is an explicit "no scope
 *     check" override, and a non-empty array fully replaces the default.
 *   - `none`: no authentication. The endpoint is publicly callable; intended
 *     for local development and intentionally-open tool surfaces. Caller
 *     identity is null on every request.
 */
export const McpServerAuthSchema = z
  .discriminatedUnion("mode", [
    z.object({ mode: z.literal("api_key") }),
    z.object({
      mode: z.literal("oauth"),
      requiredScopes: z.array(z.string().min(1).max(200)).max(50).nullable().optional(),
    }),
    z.object({ mode: z.literal("none") }),
  ])
  .openapi("McpServerAuth");

export const McpToolOverrideSchema = z
  .object({
    description: z.string().max(1000).optional(),
    source: z.enum(["generated", "manual"]).optional(),
    generatedAt: z.iso.datetime().optional(),
    modelId: z.uuid().optional(),
  })
  .openapi("McpToolOverride");

export const McpToolOverridesSchema = z
  .record(
    z
      .string()
      .min(1)
      .max(120)
      .regex(/^[a-z0-9_]+$/, "lowercase letters, digits, underscores"),
    McpToolOverrideSchema,
  )
  .default({})
  .openapi("McpToolOverrides");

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
    toolOverrides: McpToolOverridesSchema.optional().openapi({
      description:
        "Optional per-materialized-tool metadata overrides keyed by MCP wire tool name. Template-backed servers use this for LLM-facing descriptions.",
    }),
    auth: McpServerAuthSchema.optional(),
  })
  .openapi("McpServerFromTemplateCreate");

export const McpServerPublicSchema = z
  .object({
    id: z.uuid(),
    slug: z.string(),
    name: z.string(),
    description: z.string().openapi({
      description:
        "Operator-facing free-text summary, shown in the admin UI listing/detail and used for filtering. Never sent over the MCP wire. Empty string when unset.",
    }),
    authMode: z.enum(["api_key", "oauth", "none"]).openapi({
      description:
        "How `/mcp/{slug}` authenticates callers. `api_key` accepts `api_key` rows; `oauth` validates JWTs and honours `requiredScopes` (null = inherit deployment defaults); `none` is publicly callable with no auth.",
    }),
    requiredScopes: z.array(z.string()).nullable().openapi({
      description:
        "Per-server OAuth scope requirements. `null` inherits OAUTH_DEFAULT_SCOPES; `[]` explicitly disables scope checking; non-empty array replaces the default. Always `null` for api_key servers.",
    }),
    templateId: z.string().nullable(),
    toolOverrides: McpToolOverridesSchema,
    externallyManaged: z.boolean().openapi({
      description:
        "`true` when an upstream integration provisioned this server, or it was auto-spawned from a `POST /api/collections` call. Lifecycle hint, not an authorization gate.",
    }),
    createdAt: z.iso.datetime(),
    mcpEndpoint: z.string().url().openapi({
      description: "Public URL of this MCP server, derived from PUBLIC_BASE_URL + slug.",
    }),
  })
  .openapi("McpServerPublic");

/**
 * Response shape for `POST /api/collections` — the collection row plus the
 * paired knowledge MCP server. No inline bearer; operators grant access by
 * minting an `api_key` from `/api-keys` and scoping it to this server.
 * Lives here to avoid a circular import between `collection.ts` and
 * `mcp-server.ts`.
 */
export const CollectionWithPairedMcpSchema = z
  .object({
    collection: CollectionPublicSchema,
    mcpServer: McpServerPublicSchema,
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
 * immutable — it's the URL identifier an upstream host's MCP-server config
 * points at, and renaming it would break every running integration. Bearer
 * rotation is a separate operation (not implemented yet); operators
 * currently "rotate" by deleting and recreating the server.
 */
export const McpServerUpdateSchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
    /**
     * Operator-facing free-text summary. Empty string clears it. Admin-UI
     * only — never reaches the `/mcp/{slug}` wire.
     */
    description: z.string().max(2000).optional(),
    /**
     * Edit per-server OAuth scope requirements (only meaningful when the
     * row is already authMode='oauth'). Pass `null` to inherit the
     * deployment defaults; an empty array to disable scope checking; a
     * non-empty array to replace the default. Omitting this field leaves
     * the existing value untouched.
     */
    requiredScopes: z.array(z.string().min(1).max(200)).max(50).nullable().optional(),
    /**
     * Change how `/mcp/{slug}` authenticates callers (api_key | oauth | none).
     * Omitting it leaves the mode unchanged. Switching to `api_key` leaves any
     * existing scoped keys in place; switching to `none` makes the server
     * publicly callable.
     */
    auth: McpServerAuthSchema.optional(),
  })
  .openapi("McpServerUpdate");

export type McpServerCreate = z.infer<typeof McpServerCreateSchema>;
export type McpServerFromTemplateCreate = z.infer<typeof McpServerFromTemplateCreateSchema>;
export type McpServerUpdate = z.infer<typeof McpServerUpdateSchema>;
export type McpServerToolAdd = z.infer<typeof McpServerToolAddSchema>;
export type McpServerToolUpdate = z.infer<typeof McpServerToolUpdateSchema>;
export type McpToolOverride = z.infer<typeof McpToolOverrideSchema>;
export type McpToolOverrides = z.infer<typeof McpToolOverridesSchema>;
