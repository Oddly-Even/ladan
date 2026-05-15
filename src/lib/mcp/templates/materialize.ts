/**
 * Convert a template-backed `mcp_server` row into a `ToolDefinition[]` ready
 * to register on an `McpServer` instance.
 *
 * Steps:
 *   1. Look up the template by `server.templateId`.
 *   2. Resolve the parameter values: validate, decrypt secrets, resolve
 *      Collection slugs → ids.
 *   3. Call `template.materialize(resolvedParams)` to get a `TemplateToolDef[]`.
 *   4. Translate each tool def into a `ToolDefinition` via the existing
 *      kind builders.
 *
 * Slug → id resolution is cached on a per-server basis (keyed by a hash of
 * the parameter_values blob) so repeated requests with the same params
 * avoid re-querying the Collections table.
 */
import { createHash } from "node:crypto";
import { inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection } from "@/lib/db/schema";
import { logger } from "@/lib/logger";
import {
  SEARCH_KNOWLEDGE_KIND,
  SearchKnowledgeConfigSchema,
  buildSearchKnowledgeTool,
  type SearchKnowledgeConfig,
} from "@/lib/mcp/tools/search-knowledge";
import type { SearchDeps } from "@/lib/mcp/search-service";
import type { ToolDefinition } from "@/lib/mcp/types";
import { getMcpTemplate } from "./registry";
import { buildParameterSchema } from "./schema";
import type { McpTemplate, TemplateToolDef } from "./types";

type ResolvedParams = Record<string, unknown>;

type CacheEntry = {
  paramsHash: string;
  resolved: ResolvedParams;
};

const resolutionCache = new Map<string, CacheEntry>();

function hashParams(values: Record<string, unknown>): string {
  return createHash("sha1").update(JSON.stringify(values)).digest("hex");
}

/**
 * Resolve raw parameter_values for a template:
 *   - validate against the template's parameter schema
 *   - resolve `collection_list` / `collection_single` slugs → ids
 *   - (future) decrypt `secret` values
 *
 * Caches per (serverId, paramsHash) so the same server with unchanged
 * parameters skips the Collection lookup on subsequent requests.
 */
async function resolveParameters(
  serverId: string,
  template: McpTemplate,
  rawValues: Record<string, unknown>,
): Promise<ResolvedParams> {
  const validated = buildParameterSchema(template).parse(rawValues);
  const cacheKey = serverId;
  const paramsHash = hashParams(validated);
  const cached = resolutionCache.get(cacheKey);
  if (cached && cached.paramsHash === paramsHash) return cached.resolved;

  const resolved: ResolvedParams = { ...validated };

  // Resolve Collection slugs for collection_list + collection_single params.
  const slugsToResolve = new Set<string>();
  for (const [key, decl] of Object.entries(template.parameters)) {
    const value = validated[key];
    if (decl.type === "collection_list" && Array.isArray(value)) {
      for (const slug of value) if (typeof slug === "string") slugsToResolve.add(slug);
    } else if (decl.type === "collection_single" && typeof value === "string") {
      slugsToResolve.add(value);
    }
  }
  if (slugsToResolve.size > 0) {
    const rows = await db
      .select({ id: collection.id, slug: collection.slug })
      .from(collection)
      .where(inArray(collection.slug, [...slugsToResolve]));
    const slugToId = new Map(rows.map((r) => [r.slug, r.id]));
    const missing = [...slugsToResolve].filter((s) => !slugToId.has(s));
    if (missing.length > 0) {
      throw new Error(`unknown collection slug(s): ${missing.join(", ")}`);
    }

    for (const [key, decl] of Object.entries(template.parameters)) {
      const value = validated[key];
      if (decl.type === "collection_list" && Array.isArray(value)) {
        resolved[key] = (value as string[]).map((s) => slugToId.get(s)!);
      } else if (decl.type === "collection_single" && typeof value === "string") {
        resolved[key] = slugToId.get(value)!;
      }
    }
  }

  resolutionCache.set(cacheKey, { paramsHash, resolved });
  return resolved;
}

/**
 * (kind, name, config) tuple for a materialized tool. Used by the operator
 * playground action to dispatch a manual invocation through `runTool`
 * without spinning up the MCP transport. New kinds extend this union.
 */
export type MaterializedToolConfig = {
  kind: typeof SEARCH_KNOWLEDGE_KIND;
  name: string;
  config: SearchKnowledgeConfig;
  description: string | undefined;
};

/**
 * Single source of truth for translating a `TemplateToolDef` into its
 * (kind, config) tuple. Both `toToolDefinition` (live MCP binding) and
 * `materializeServerToolConfigs` (playground dispatch) call this so the
 * two paths can't drift on what a kind's config shape is.
 */
function toMaterializedConfig(toolDef: TemplateToolDef): MaterializedToolConfig {
  switch (toolDef.kind) {
    case "search_knowledge": {
      return {
        kind: SEARCH_KNOWLEDGE_KIND,
        name: toolDef.name ?? SEARCH_KNOWLEDGE_KIND,
        config: SearchKnowledgeConfigSchema.parse({ collectionIds: toolDef.collections }),
        description: toolDef.description,
      };
    }
  }
}

/**
 * Translate a `TemplateToolDef` into a `ToolDefinition`. New tool kinds
 * extend the switch as their builders land.
 */
function toToolDefinition(
  toolDef: TemplateToolDef,
  searchDeps: SearchDeps | undefined,
): ToolDefinition {
  const mat = toMaterializedConfig(toolDef);
  switch (mat.kind) {
    case SEARCH_KNOWLEDGE_KIND:
      return buildSearchKnowledgeTool({
        toolName: mat.name,
        config: mat.config,
        description: mat.description,
        searchDeps,
      });
  }
}

/** Server row shape accepted by `materializeServerTools`. */
export type TemplateBackedServerRow = {
  id: string;
  templateId: string;
  parameterValues: Record<string, unknown> | null;
};

/**
 * Main entry: produce the tools list for a template-backed server.
 * Throws with a clear message if the template is missing or params don't
 * validate — the caller (`toolsForMcpServer`) handles the error by logging
 * + returning an empty list so the route can respond with a clear failure.
 */
export async function materializeServerTools(
  server: TemplateBackedServerRow,
  searchDeps?: SearchDeps,
): Promise<ToolDefinition[]> {
  const template = getMcpTemplate(server.templateId);
  if (!template) {
    logger.error(
      { serverId: server.id, templateId: server.templateId },
      "mcp server references unknown template; serving empty tool list",
    );
    return [];
  }

  const resolved = await resolveParameters(server.id, template, server.parameterValues ?? {});
  const toolDefs = template.materialize(resolved);
  return toolDefs.map((td) => toToolDefinition(td, searchDeps));
}

/**
 * Sibling of `materializeServerTools` that returns (kind, name, config)
 * tuples instead of MCP-binding-ready closures. Used by the playground
 * action so it can dispatch through `runTool` without going through the
 * MCP transport.
 */
export async function materializeServerToolConfigs(
  server: TemplateBackedServerRow,
): Promise<MaterializedToolConfig[]> {
  const template = getMcpTemplate(server.templateId);
  if (!template) {
    throw new Error(`template ${server.templateId} is not registered`);
  }
  const resolved = await resolveParameters(server.id, template, server.parameterValues ?? {});
  return template.materialize(resolved).map(toMaterializedConfig);
}

/** Drop any cached resolution for a server — call after parameter updates. */
export function invalidateResolutionCache(serverId: string): void {
  resolutionCache.delete(serverId);
}
