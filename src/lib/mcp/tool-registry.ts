/**
 * Tool registry — maps a `mcp_server_tool` row (kind + name + config) to a
 * concrete `ToolDefinition` ready to register on an McpServer instance.
 *
 * Two paths through `toolsForMcpServer`:
 *   - Template-backed server (`mcp_server.template_id` is set) → look up the
 *     template, resolve operator parameters, call `template.materialize(...)`,
 *     and translate each emitted tool def via this module's builders.
 *   - Legacy/freeform server (`template_id` is null) → enumerate
 *     `mcp_server_tool` rows and dispatch through `TOOL_KIND_BUILDERS` directly.
 *
 * Adding a new tool kind means:
 *   1. Add an entry to `TOOL_KIND_BUILDERS` below.
 *   2. Define the kind's config schema + handler in `src/lib/mcp/tools/...`.
 */
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { mcpServer } from "@/lib/db/schema";
import {
  SEARCH_KNOWLEDGE_KIND,
  SearchKnowledgeConfigSchema,
  buildSearchKnowledgeTool,
} from "./tools/search-knowledge";
import {
  SEARCH_ESERVICES_KIND,
  SearchEservicesConfigSchema,
  buildSearchEservicesTool,
} from "./tools/search-eservices";
import {
  SEARCH_FEEDS_KIND,
  SearchFeedsConfigSchema,
  buildSearchFeedsTool,
} from "./tools/search-feeds";
import {
  DEEP_RETRIEVE_KIND,
  DeepRetrieveConfigSchema,
  buildDeepRetrieveTool,
} from "./tools/deep-retrieve";
import {
  LIST_RECENT_CHANGES_KIND,
  ListRecentChangesConfigSchema,
  buildListRecentChangesTool,
} from "./tools/list-recent-changes";
import {
  BROWSE_DOCUMENTS_KIND,
  BrowseDocumentsConfigSchema,
  buildBrowseDocumentsTool,
} from "./tools/browse-documents";
import {
  GET_DOCUMENT_KIND,
  GetDocumentConfigSchema,
  buildGetDocumentTool,
} from "./tools/get-document";
import { OVERVIEW_KIND, OverviewConfigSchema, buildOverviewTool } from "./tools/overview";
import { restProjectionForKind } from "./tools/tool-metadata";
import { listToolsForMcpServer, type McpCallerAccess } from "./mcp-servers";
import type { ToolDefinition } from "./types";
import { materializeServerTools } from "./templates/materialize";
import { materializeUniversalServerTools } from "./templates/universal";
import { defaultToolTitle } from "@/lib/mcp/i18n/tool-titles";
import { loadConfig } from "@/lib/config";
import type { ToolContext } from "./templates/types";
import type { ToolDeps } from "./server";
import { getActiveConfigRegistry } from "@/lib/config-engine/active-registry";

// Side-effect import: registers every built-in MCP template. Must run before
// any request asks for a template-backed server's tools.
import "@/mcp-templates";

type ToolKindBuilder = (
  toolName: string,
  config: unknown,
  description: string,
  title: string | null,
  ctx: ToolContext,
  toolDeps: ToolDeps,
) => ToolDefinition;

const TOOL_KIND_BUILDERS: Record<string, ToolKindBuilder> = {
  [SEARCH_KNOWLEDGE_KIND]: (toolName, config, description, title, ctx, toolDeps) =>
    buildSearchKnowledgeTool({
      toolName,
      config: SearchKnowledgeConfigSchema.parse(config),
      title: title || undefined,
      description: description || undefined,
      searchDeps: toolDeps.searchDeps,
      rerankDeps: toolDeps.rerankDeps,
      ctx,
    }),
  [SEARCH_ESERVICES_KIND]: (toolName, config, description, title, _ctx, toolDeps) =>
    buildSearchEservicesTool({
      toolName,
      config: SearchEservicesConfigSchema.parse(config),
      title: title || undefined,
      description: description || undefined,
      searchDeps: toolDeps.searchDeps,
    }),
  [SEARCH_FEEDS_KIND]: (toolName, config, description, title, _ctx, toolDeps) =>
    buildSearchFeedsTool({
      toolName,
      config: SearchFeedsConfigSchema.parse(config),
      title: title || undefined,
      description: description || undefined,
      searchDeps: toolDeps.searchDeps,
    }),
  [LIST_RECENT_CHANGES_KIND]: (toolName, config, description, title) =>
    buildListRecentChangesTool({
      toolName,
      config: ListRecentChangesConfigSchema.parse(config),
      title: title || undefined,
      description: description || undefined,
    }),
  [BROWSE_DOCUMENTS_KIND]: (toolName, config, description, title) =>
    buildBrowseDocumentsTool({
      toolName,
      config: BrowseDocumentsConfigSchema.parse(config),
      title: title || undefined,
      description: description || undefined,
    }),
  [GET_DOCUMENT_KIND]: (toolName, config, description, title) =>
    buildGetDocumentTool({
      toolName,
      config: GetDocumentConfigSchema.parse(config),
      title: title || undefined,
      description: description || undefined,
    }),
  [DEEP_RETRIEVE_KIND]: (toolName, config, description, title, ctx, toolDeps) => {
    const mergedGraphDeps = toolDeps.deepRetrieveGraphDeps ?? {};
    const graphDeps =
      toolDeps.searchDeps && !mergedGraphDeps.searchDeps
        ? { ...mergedGraphDeps, searchDeps: toolDeps.searchDeps }
        : mergedGraphDeps;
    return buildDeepRetrieveTool({
      toolName,
      config: DeepRetrieveConfigSchema.parse(config),
      title: title || undefined,
      description: description || undefined,
      ctx,
      graphDeps,
      rerankDeps: toolDeps.rerankDeps,
    });
  },
  [OVERVIEW_KIND]: (toolName, config, description, title, ctx, toolDeps) => {
    const mergedGraphDeps = toolDeps.overviewGraphDeps ?? {};
    const graphDeps =
      toolDeps.searchDeps && !mergedGraphDeps.searchDeps
        ? { ...mergedGraphDeps, searchDeps: toolDeps.searchDeps }
        : mergedGraphDeps;
    return buildOverviewTool({
      toolName,
      config: OverviewConfigSchema.parse(config),
      title: title || undefined,
      description: description || undefined,
      ctx,
      graphDeps,
      rerankDeps: toolDeps.rerankDeps,
    });
  },
};

export function isKnownToolKind(kind: string): boolean {
  return kind in TOOL_KIND_BUILDERS;
}

export type ToolsForServerOptions = {
  /**
   * Namespace prefix applied to every emitted wire tool name. Set by the
   * unified-server path when materializing a member's tools.
   */
  namePrefix?: string;
  /**
   * Caller credential context, used by the unified path to decide which
   * member servers' tools the caller may see. Omitted for non-unified servers.
   */
  access?: McpCallerAccess;
  /**
   * Skip the per-member access check on a unified server and expose every
   * member's tools. Set by the operator playground (which has no bearer/api key
   * but does have manage permission on the gateway) so a gateway is fully
   * testable in-process. The real `/mcp/{slug}` endpoint never sets it.
   */
  bypassMemberAccess?: boolean;
  /**
   * The resolved api_key's collection ceiling. When non-null, every retrieval
   * tool's `collectionIds` (and qa's `pinnedCollectionIds`) is intersected with
   * this set at build time, and a retrieval tool clamped to zero collections is
   * dropped. Null/absent ⇒ no clamp (unscoped/legacy key, oauth/none, playground).
   */
  collectionCeiling?: string[] | null;
};

export async function toolsForMcpServer(
  mcpServerId: string,
  ctx: ToolContext,
  toolDeps: ToolDeps = {},
  opts: ToolsForServerOptions = {},
): Promise<ToolDefinition[]> {
  const registry = await getActiveConfigRegistry();
  const configured = registry.mcpServers.byId.get(mcpServerId);
  if (configured) {
    if (configured.kind === "template") {
      return materializeServerTools(
        {
          id: configured.id,
          templateId: configured.templateId,
          parameterValues: configured.resolvedParameterValues,
          toolOverrides: configured.toolOverrides,
        },
        ctx,
        toolDeps,
        { namePrefix: opts.namePrefix, collectionCeiling: opts.collectionCeiling ?? null },
      );
    }

    const tools: ToolDefinition[] = [];
    for (const row of configured.resolvedTools) {
      const build = TOOL_KIND_BUILDERS[row.toolKind];
      if (!build) continue;
      const clamp = clampLegacyConfig(
        row.toolKind,
        { collectionIds: row.collectionIds },
        opts.collectionCeiling ?? null,
      );
      if (clamp.drop) continue;
      const wireName = opts.namePrefix ? `${opts.namePrefix}__${row.toolName}` : row.toolName;
      const title =
        defaultToolTitle(row.toolKind, ctx.locale ?? loadConfig().MCP_DEFAULT_LOCALE) ?? null;
      const def = build(wireName, clamp.config, row.description ?? "", title, ctx, toolDeps);
      def.restProjection = restProjectionForKind(row.toolKind);
      def.kind = row.toolKind;
      tools.push(def);
    }
    return tools;
  }

  if (registry.activeVersion) return [];

  // Look the server up first so we can route by shape. One round-trip we'd be
  // doing anyway for any path (template lookup or tool rows).
  const [server] = await db
    .select({
      id: mcpServer.id,
      kind: mcpServer.kind,
      embeddingModelId: mcpServer.embeddingModelId,
      templateId: mcpServer.templateId,
      parameterValues: mcpServer.parameterValues,
      toolOverrides: mcpServer.toolOverrides,
    })
    .from(mcpServer)
    .where(eq(mcpServer.id, mcpServerId))
    .limit(1);
  if (!server) return [];

  // Universal endpoint: full tool surface over all collections of its embedding
  // model, resolved dynamically. The api_key ceiling does the per-consumer
  // narrowing. (No template/tool rows on these.)
  if (server.kind === "universal" && server.embeddingModelId) {
    return materializeUniversalServerTools(
      { id: server.id, embeddingModelId: server.embeddingModelId },
      ctx,
      toolDeps,
      { namePrefix: opts.namePrefix, collectionCeiling: opts.collectionCeiling ?? null },
    );
  }

  if (server.templateId) {
    return materializeServerTools(
      {
        id: server.id,
        templateId: server.templateId,
        parameterValues: server.parameterValues,
        toolOverrides: server.toolOverrides,
      },
      ctx,
      toolDeps,
      { namePrefix: opts.namePrefix, collectionCeiling: opts.collectionCeiling ?? null },
    );
  }

  // Legacy / freeform path.
  const rows = await listToolsForMcpServer(mcpServerId);
  const tools: ToolDefinition[] = [];
  for (const row of rows) {
    const build = TOOL_KIND_BUILDERS[row.toolKind];
    if (!build) {
      console.warn(`Unknown MCP tool kind "${row.toolKind}" on server ${mcpServerId}; skipping.`);
      continue;
    }
    // Clamp the legacy row's collectionIds to the key's ceiling before building;
    // a retrieval tool clamped to zero collections is dropped (mirrors the
    // template path in materialize.ts).
    const clamp = clampLegacyConfig(row.toolKind, row.config, opts.collectionCeiling ?? null);
    if (clamp.drop) continue;
    const wireName = opts.namePrefix ? `${opts.namePrefix}__${row.toolName}` : row.toolName;
    // Localize the default title from the deployment locale; an explicit row title wins.
    const title =
      row.title ??
      defaultToolTitle(row.toolKind, ctx.locale ?? loadConfig().MCP_DEFAULT_LOCALE) ??
      null;
    const def = build(wireName, clamp.config, row.description, title, ctx, toolDeps);
    def.restProjection = restProjectionForKind(row.toolKind);
    def.kind = row.toolKind;
    tools.push(def);
  }
  return tools;
}

/**
 * Intersect a legacy `mcp_server_tool` row's `config.collectionIds` with the
 * key's collection ceiling. Returns `{ drop: true }` when a collection-bearing
 * tool clamps to zero (so the caller skips it). A `null` ceiling (unscoped key)
 * passes the config through untouched.
 */
function clampLegacyConfig(
  toolKind: string,
  config: Record<string, unknown>,
  ceiling: string[] | null,
): { drop: false; config: Record<string, unknown> } | { drop: true } {
  if (ceiling === null) return { drop: false, config };
  const raw = config.collectionIds;
  if (!Array.isArray(raw)) return { drop: false, config };
  const allowed = new Set(ceiling);
  const clamped = raw.filter((id): id is string => typeof id === "string" && allowed.has(id));
  if (clamped.length === 0) return { drop: true };
  return { drop: false, config: { ...config, collectionIds: clamped } };
}
