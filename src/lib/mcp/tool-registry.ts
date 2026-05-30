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
  DEEP_RETRIEVE_KIND,
  DeepRetrieveConfigSchema,
  buildDeepRetrieveTool,
} from "./tools/deep-retrieve";
import { listToolsForMcpServer } from "./mcp-servers";
import type { ToolDefinition } from "./types";
import { materializeServerTools } from "./templates/materialize";
import type { ToolContext } from "./templates/types";
import type { ToolDeps } from "./server";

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
};

export function isKnownToolKind(kind: string): boolean {
  return kind in TOOL_KIND_BUILDERS;
}

export async function toolsForMcpServer(
  mcpServerId: string,
  ctx: ToolContext,
  toolDeps: ToolDeps = {},
): Promise<ToolDefinition[]> {
  // Look the server up first so we can route by `templateId`. One round-trip
  // we'd be doing anyway for either path (template lookup or tool-row query).
  const [server] = await db
    .select({
      id: mcpServer.id,
      templateId: mcpServer.templateId,
      parameterValues: mcpServer.parameterValues,
      toolOverrides: mcpServer.toolOverrides,
    })
    .from(mcpServer)
    .where(eq(mcpServer.id, mcpServerId))
    .limit(1);
  if (!server) return [];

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
    tools.push(build(row.toolName, row.config, row.description, row.title, ctx, toolDeps));
  }
  return tools;
}
