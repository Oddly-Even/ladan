/**
 * MCP-server commands — shared controller for the web actions
 * (`src/app/actions/mcp-servers.ts`) and the management MCP tools. Commands
 * take already-validated input; the view adapters parse with the shared
 * schemas (which live here, next to their commands).
 */

import { withAudit } from "@/lib/audit/audited";
import type { AuthzContext } from "@/lib/auth/authz-context";
import type {
  McpServerFromTemplateCreate,
  McpServerUpdate,
  McpToolOverrides,
} from "@/lib/schemas/mcp-server";
import {
  deleteMcpServerBySlug,
  listMcpServers,
  loadMcpServerBySlug,
  setMcpServerDcat,
  updateMcpServer,
  updateMcpServerParameters,
  updateMcpServerTemplate,
} from "@/lib/mcp/mcp-servers";
import { provisionMcpFromTemplate, resolveTemplateParameterValues } from "@/lib/mcp/provisioning";
import { buildParameterSchema, getMcpTemplate } from "@/lib/mcp/templates";
import { resolveServerParameterValues } from "@/lib/mcp/templates/materialize";
import { seedDcatChangelogForCollections } from "@/lib/dcat/changelog";
import { getSystemMount } from "@/lib/mcp/system-mounts";
import { setManagementDcat } from "@/lib/instance-settings/store";
import type { DcatEndpointConfig } from "@/lib/dcat/endpoint-config";
import { collectionParamKeys } from "@/lib/dcat/http";
import { actorFields } from "./audit";

export function listMcpServersCommand(authz: AuthzContext) {
  authz.require("manage", "McpServer");
  return listMcpServers();
}

export function loadMcpServerCommand(authz: AuthzContext, slug: string) {
  authz.require("manage", "McpServer");
  return loadMcpServerBySlug(slug);
}

/**
 * Create a template-backed MCP server (e.g. `knowledge`, `file-workbench`,
 * `open-eplatform`). The sibling of `createMcpServerCommand` for the
 * template creation path — `provisionMcpFromTemplate` validates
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
      // Same pipeline as provisioning: back-fill deployment-default models for
      // omitted picks, then derive collection-bound models, then validate.
      const resolved = await resolveTemplateParameterValues(template, parameterValues);
      const validated = buildParameterSchema(template).parse(resolved);
      const updated = await updateMcpServerParameters(slug, validated, toolOverrides);
      if (!updated) throw new Error(`mcp_server ${slug} not found`);
      return updated;
    },
  );
}

/**
 * Swap a template server's `templateId` (and parameter values) in place,
 * validating + deriving against the NEW template. Preserves the row id so
 * api-key scopes survive the change.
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
      const resolved = await resolveTemplateParameterValues(template, parameterValues);
      const validated = buildParameterSchema(template).parse(resolved);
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

/**
 * Enable, update, or disable (`config: null`) the endpoint's DCAT surface
 * (`/dcat/{slug}/…`). Enabling backfills the change log for the endpoint's
 * collections so the feed is complete from day one.
 */
export function setMcpServerDcatCommand(
  authz: AuthzContext,
  slug: string,
  config: DcatEndpointConfig | null,
) {
  authz.require("manage", "McpServer");
  return withAudit(
    {
      action: "admin.mcp_server.update",
      ...actorFields(authz),
      targetType: "mcp_server",
      resolveTargetId: (s) => s.id,
      params: { subtype: "dcat", slug, enabled: config !== null },
    },
    async () => {
      // The management system mount stores its DCAT config on
      // `instance_settings.management_dcat` — no `mcp_server` row exists.
      const mount = getSystemMount(slug);
      if (mount) {
        if (config && !getMcpTemplate(mount.slug)?.files) {
          throw new Error(`system mount ${slug} exposes no files — DCAT cannot be enabled`);
        }
        await setManagementDcat(config);
        return { id: mount.surfaceId, slug: mount.slug, dcat: config };
      }
      const server = await loadMcpServerBySlug(slug);
      if (!server) throw new Error(`mcp_server ${slug} not found`);
      const template = getMcpTemplate(server.templateId);
      if (config && !template?.files) {
        throw new Error(
          `template ${server.templateId} exposes no files — DCAT cannot be enabled on ${slug}`,
        );
      }
      const updated = await setMcpServerDcat(slug, config);
      if (!updated) throw new Error(`mcp_server ${slug} not found`);
      if (config && template) {
        const params = await resolveServerParameterValues(server);
        const collectionIds = new Set<string>();
        for (const key of collectionParamKeys(template)) {
          const value = params[key];
          if (Array.isArray(value)) {
            for (const v of value) if (typeof v === "string") collectionIds.add(v);
          } else if (typeof value === "string" && value.length > 0) {
            collectionIds.add(value);
          }
        }
        await seedDcatChangelogForCollections([...collectionIds]);
      }
      return updated;
    },
  );
}
