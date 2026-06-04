/**
 * MCP-server commands — shared controller for the web actions
 * (`src/app/actions/mcp-servers.ts`, `mcp-unified.ts`) and the management MCP
 * tools. Covers freeform servers, their tool lists, and unified gateways.
 * Commands take already-validated input; the view adapters parse with the
 * shared schemas (the unified schemas live here, next to their commands).
 */
import { z } from "@/lib/openapi/zod";
import { withAudit } from "@/lib/audit/audited";
import type { AuthzContext } from "@/lib/auth/authz-context";
import { CollectionSlugSchema } from "@/lib/schemas/collection";
import { McpServerAuthSchema } from "@/lib/schemas/mcp-server";
import type {
  McpServerCreate,
  McpServerFromTemplateCreate,
  McpServerToolAdd,
  McpServerToolUpdate,
  McpServerUpdate,
  McpToolOverrides,
} from "@/lib/schemas/mcp-server";
import {
  addToolToMcpServer,
  createMcpServer,
  createUnifiedMcpServer,
  deleteMcpServerBySlug,
  deleteMcpServerTool,
  listMcpServers,
  listToolsForMcpServer,
  loadMcpServerBySlug,
  updateMcpServer,
  updateMcpServerParameters,
  updateMcpServerTemplate,
  updateMcpServerTool,
  updateUnifiedMembers,
} from "@/lib/mcp/mcp-servers";
import { provisionMcpFromTemplate } from "@/lib/mcp/provisioning";
import { buildParameterSchema, getMcpTemplate } from "@/lib/mcp/templates";
import { deriveCollectionBoundModels } from "@/lib/mcp/templates/collection-derived-models";
import { actorFields } from "./audit";

export function listMcpServersCommand(authz: AuthzContext) {
  authz.require("manage", "McpServer");
  return listMcpServers();
}

export function loadMcpServerCommand(authz: AuthzContext, slug: string) {
  authz.require("manage", "McpServer");
  return loadMcpServerBySlug(slug);
}

export function createMcpServerCommand(authz: AuthzContext, input: McpServerCreate) {
  authz.require("manage", "McpServer");
  return withAudit(
    {
      action: "admin.mcp_server.create",
      ...actorFields(authz),
      targetType: "mcp_server",
      resolveTargetId: (c) => c.id,
      params: input,
    },
    () => createMcpServer({ slug: input.slug, name: input.name, auth: input.auth }),
  );
}

/**
 * Create a template-backed MCP server (e.g. `knowledge`, `file-workbench`,
 * `open-eplatform`). The sibling of `createMcpServerCommand`/`createUnifiedServerCommand`
 * for the third creation path — `provisionMcpFromTemplate` validates
 * `parameterValues` against the template's parameter schema. `params` logs only
 * slug + templateId (parameterValues may carry secrets).
 */
export function createTemplateServerCommand(
  authz: AuthzContext,
  input: McpServerFromTemplateCreate & { externallyManaged?: boolean },
) {
  authz.require("manage", "McpServer");
  return withAudit(
    {
      action: "admin.mcp_server.create",
      ...actorFields(authz),
      targetType: "mcp_server",
      resolveTargetId: (s) => s.id,
      params: { subtype: "template", slug: input.slug, templateId: input.templateId },
    },
    () => provisionMcpFromTemplate(input),
  );
}

/**
 * Update a template-backed server's `parameterValues` (e.g. the collections a
 * knowledge server searches). Validates + derives against the template the same
 * way provisioning does, so the stored values stay consistent. The sibling of
 * `updateMcpServerCommand` for the one field that command can't touch.
 */
export function updateMcpServerParametersCommand(
  authz: AuthzContext,
  slug: string,
  parameterValues: Record<string, unknown>,
  toolOverrides?: McpToolOverrides,
) {
  authz.require("manage", "McpServer");
  return withAudit(
    {
      action: "admin.mcp_server.update",
      ...actorFields(authz),
      targetType: "mcp_server",
      resolveTargetId: (s) => s.id,
      params: { subtype: "parameters", slug },
    },
    async () => {
      const server = await loadMcpServerBySlug(slug);
      if (!server) throw new Error(`mcp_server ${slug} not found`);
      if (!server.templateId) {
        throw new Error(`mcp_server ${slug} is not template-backed`);
      }
      const template = getMcpTemplate(server.templateId);
      if (!template) throw new Error(`template ${server.templateId} not registered`);
      const derived = await deriveCollectionBoundModels(template, parameterValues);
      const validated = buildParameterSchema(template).parse(derived);
      const updated = await updateMcpServerParameters(slug, validated, toolOverrides);
      if (!updated) throw new Error(`mcp_server ${slug} not found`);
      return updated;
    },
  );
}

/**
 * Swap a template server's `templateId` (and parameter values) in place,
 * validating + deriving against the NEW template. Preserves the row id so
 * api-key scopes and gateway memberships survive the change.
 */
export function updateMcpServerTemplateCommand(
  authz: AuthzContext,
  slug: string,
  templateId: string,
  parameterValues: Record<string, unknown>,
  toolOverrides?: McpToolOverrides,
) {
  authz.require("manage", "McpServer");
  return withAudit(
    {
      action: "admin.mcp_server.update",
      ...actorFields(authz),
      targetType: "mcp_server",
      resolveTargetId: (s) => s.id,
      params: { subtype: "template", slug, templateId },
    },
    async () => {
      const template = getMcpTemplate(templateId);
      if (!template) throw new Error(`template ${templateId} not registered`);
      const derived = await deriveCollectionBoundModels(template, parameterValues);
      const validated = buildParameterSchema(template).parse(derived);
      const updated = await updateMcpServerTemplate(slug, templateId, validated, toolOverrides);
      if (!updated) throw new Error(`mcp_server ${slug} not found`);
      return updated;
    },
  );
}

export function updateMcpServerCommand(authz: AuthzContext, slug: string, input: McpServerUpdate) {
  authz.require("manage", "McpServer");
  return withAudit(
    {
      action: "admin.mcp_server.update",
      ...actorFields(authz),
      targetType: "mcp_server",
      resolveTargetId: (s) => s.id,
      params: input,
    },
    async () => {
      const updated = await updateMcpServer(slug, input);
      if (!updated) throw new Error(`mcp_server ${slug} not found`);
      return updated;
    },
  );
}

export function deleteMcpServerCommand(authz: AuthzContext, slug: string) {
  authz.require("manage", "McpServer");
  return withAudit(
    {
      action: "admin.mcp_server.delete",
      ...actorFields(authz),
      targetType: "mcp_server",
      resolveTargetId: (r) => r.id,
      params: { slug },
    },
    async () => {
      const id = await deleteMcpServerBySlug(slug);
      return { found: id !== null, id };
    },
  );
}

export function listToolsCommand(authz: AuthzContext, mcpServerId: string) {
  authz.require("manage", "McpServer");
  return listToolsForMcpServer(mcpServerId);
}

export function addToolCommand(authz: AuthzContext, mcpServerId: string, input: McpServerToolAdd) {
  authz.require("manage", "McpServer");
  return withAudit(
    {
      // Tool-list edits are bundled under mcp_server.update; the params
      // carry a subtype tag so reporting can split them out.
      action: "admin.mcp_server.update",
      ...actorFields(authz),
      targetType: "mcp_server",
      targetId: mcpServerId,
      params: { subtype: "tool.add", ...input },
    },
    () => addToolToMcpServer({ mcpServerId, ...input }),
  );
}

export function updateToolCommand(authz: AuthzContext, toolId: string, input: McpServerToolUpdate) {
  authz.require("manage", "McpServer");
  return withAudit(
    {
      action: "admin.mcp_server.update",
      ...actorFields(authz),
      targetType: "mcp_server_tool",
      targetId: toolId,
      params: { subtype: "tool.update", ...input },
    },
    async () => {
      const updated = await updateMcpServerTool(toolId, input);
      if (!updated) throw new Error(`mcp_server_tool ${toolId} not found`);
      return updated;
    },
  );
}

export function deleteToolCommand(authz: AuthzContext, toolId: string) {
  authz.require("manage", "McpServer");
  return withAudit(
    {
      action: "admin.mcp_server.update",
      ...actorFields(authz),
      targetType: "mcp_server_tool",
      targetId: toolId,
      params: { subtype: "tool.delete", toolId },
    },
    async () => {
      const found = await deleteMcpServerTool(toolId);
      return { found };
    },
  );
}

// ---------------------------------------------------------------------------
// Unified ("composite") gateways
// ---------------------------------------------------------------------------

const MemberSchema = z.object({
  serverId: z.uuid(),
  prefix: z.string().regex(/^[a-z0-9_]{1,32}$/, "prefix must be a-z, 0-9 or _ (max 32 chars)"),
});

const DiscoveryConfigSchema = z.object({
  enabled: z.boolean(),
  pinned: z.array(z.string()).default([]),
  mode: z.enum(["discovery", "code"]).optional(),
});

export const CreateUnifiedInputShape = {
  slug: CollectionSlugSchema,
  name: z.string().min(1).max(200),
  members: z.array(MemberSchema).min(1),
  discoveryConfig: DiscoveryConfigSchema.nullable().optional(),
  auth: McpServerAuthSchema.optional(),
};
export const CreateUnifiedInputSchema = z.object(CreateUnifiedInputShape);
export type CreateUnifiedInput = z.infer<typeof CreateUnifiedInputSchema>;

export const UpdateUnifiedInputShape = {
  members: z.array(MemberSchema).min(1),
  discoveryConfig: DiscoveryConfigSchema.nullable().optional(),
};
export const UpdateUnifiedInputSchema = z.object(UpdateUnifiedInputShape);
export type UpdateUnifiedInput = z.infer<typeof UpdateUnifiedInputSchema>;

export function createUnifiedServerCommand(authz: AuthzContext, input: CreateUnifiedInput) {
  authz.require("manage", "McpServer");
  return withAudit(
    {
      action: "admin.mcp_server.create",
      ...actorFields(authz),
      targetType: "mcp_server",
      resolveTargetId: (c) => c.id,
      params: { subtype: "unified", ...input },
    },
    () =>
      createUnifiedMcpServer({
        slug: input.slug,
        name: input.name,
        members: input.members,
        discoveryConfig: input.discoveryConfig ?? null,
        auth: input.auth,
      }),
  );
}

export async function updateUnifiedMembersCommand(
  authz: AuthzContext,
  slug: string,
  input: UpdateUnifiedInput,
) {
  authz.require("manage", "McpServer");
  const server = await loadMcpServerBySlug(slug);
  if (!server) throw new Error(`mcp_server ${slug} not found`);
  return withAudit(
    {
      action: "admin.mcp_server.update",
      ...actorFields(authz),
      targetType: "mcp_server",
      targetId: server.id,
      params: { slug, subtype: "unified", ...input },
    },
    async () => {
      // `undefined` ⇒ leave discovery config untouched; `null` ⇒ clear it.
      const updated = await updateUnifiedMembers(
        slug,
        input.members,
        input.discoveryConfig === undefined ? undefined : input.discoveryConfig,
      );
      if (!updated) throw new Error(`mcp_server ${slug} not found`);
      return updated;
    },
  );
}
