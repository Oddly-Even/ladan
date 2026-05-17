/**
 * Resolve a (server, tool name) pair into a `runTool` invocation, handling
 * both legacy/freeform servers (one `mcp_server_tool` row per tool) and
 * template-backed servers (tools materialized at request time from the
 * template's `parameter_values`).
 *
 * Kept separate from the server action wrapper (`src/app/actions/tool-
 * playground.ts`) so tests can exercise the dispatch logic without standing
 * up a session cookie. The action does `requireSession()` + delegates here.
 */
import { listToolsForMcpServer, loadMcpServerBySlug } from "@/lib/mcp/mcp-servers";
import { materializeServerToolConfigs } from "@/lib/mcp/templates/materialize";
import type { SearchDeps } from "@/lib/mcp/search-service";
import { runTool, type ToolRunResult } from "./run-tool";

export async function runToolOnServer(
  serverSlug: string,
  toolName: string,
  params: Record<string, unknown>,
  searchDeps?: SearchDeps,
): Promise<ToolRunResult> {
  const server = await loadMcpServerBySlug(serverSlug);
  if (!server) {
    throw new Error(`MCP server "${serverSlug}" not found`);
  }

  if (server.templateId) {
    const tools = await materializeServerToolConfigs({
      id: server.id,
      templateId: server.templateId,
      parameterValues: server.parameterValues,
    });
    const match = tools.find((t) => t.name === toolName);
    if (!match) {
      throw new Error(`tool "${toolName}" not found on template-backed server "${serverSlug}"`);
    }
    // Some materialized tool variants carry no config (e.g. file-workbench
    // instruction tools). runTool's dispatch will route by `kind`, so passing
    // `null` for variants without a config is fine — those kinds either
    // ignore the field or aren't yet supported in the playground.
    const config = "config" in match ? match.config : null;
    return runTool({ kind: match.kind, config, params }, searchDeps);
  }

  const legacyTools = await listToolsForMcpServer(server.id);
  const match = legacyTools.find((t) => t.toolName === toolName);
  if (!match) {
    throw new Error(`tool "${toolName}" not found on server "${serverSlug}"`);
  }
  return runTool({ kind: match.toolKind, config: match.config, params }, searchDeps);
}
