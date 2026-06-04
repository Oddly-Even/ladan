/**
 * Per-MCP-server factory. Each request to `/mcp/{slug}` resolves the
 * `mcp_server` row via `proxy.ts` (bearer-auth + slug → server id), then
 * spins up a fresh McpServer instance with the server's configured tools.
 *
 * Phase 1 is stateless — no `sessionIdGenerator`, no event store. Sessions
 * become useful only for long-running streaming tools, which Phase 1's
 * `search_knowledge` is not.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { instrumentToolHandlers } from "./instrument";
import { toolsForMcpServer } from "./tool-registry";
import type { SearchDeps } from "./search-service";
import type { QaGraphDeps } from "@/lib/llm/graphs/qa";
import type { SummarizeGraphDeps } from "@/lib/llm/graphs/summarize";
import type { DeepRetrieveGraphDeps } from "@/lib/llm/graphs/deep-retrieve";
import type { OverviewGraphDeps } from "@/lib/llm/graphs/overview";
import type { RerankDeps } from "./rerank-service";
import type { IngestUrlDeps } from "./tools/file-workbench/ingest-url";
import type { ToolContext } from "./templates/types";
import type { McpCallerAccess } from "./mcp-servers";
import { loadDiscoverySettings, registerUnifiedServerWithDiscovery } from "./discovery";
import {
  codeModeInstructions,
  codeModeLimitsFromConfig,
  registerUnifiedServerWithCodeMode,
} from "./code-mode";

/**
 * Per-tool-kind test-injection seams. Production callers (the MCP route
 * handler) omit this — production tools use real provider factories. Tests
 * pass deterministic embedders / chat fakes here. Each future tool kind
 * with non-trivial dependencies extends this bag.
 */
export type ToolDeps = {
  searchDeps?: SearchDeps;
  qaGraphDeps?: QaGraphDeps;
  summarizeGraphDeps?: SummarizeGraphDeps;
  deepRetrieveGraphDeps?: DeepRetrieveGraphDeps;
  overviewGraphDeps?: OverviewGraphDeps;
  rerankDeps?: RerankDeps;
  ingestUrlDeps?: IngestUrlDeps;
};

export type CreateMcpServerOptions = {
  mcpServerId: string;
  /**
   * Per-request context built from the route handler's HTTP request. Carries
   * the client-supplied `Mcp-Session-Id` and other request-scoped fields so
   * tools registered in this McpServer instance close over them.
   */
  ctx: ToolContext;
  toolDeps?: ToolDeps;
  /**
   * Caller credential context. Only consulted for unified ("composite")
   * servers, where it decides which member servers' tools the caller may see.
   * Non-unified servers ignore it. Omit for tests / non-route callers — the
   * unified path then falls back to `ctx.caller` (api keys unknown).
   */
  access?: McpCallerAccess;
  /**
   * Client `Mcp-Session-Id` (build hint). Only used by unified servers in
   * discovery mode, to restore the session's previously-loaded tools from
   * Redis when the instance is rebuilt (the stateless reconstitute path).
   * Undefined at `initialize` (the id is minted during that request).
   */
  sessionId?: string;
  /**
   * Skip the unified-server discovery gating and register every member tool
   * flat. The operator playground sets this so a gateway is fully testable
   * in-process (the model / per-tool dialog can call any member tool directly,
   * without the `search_tools` / `load_tools` handshake — a wire optimization
   * that the in-process surface doesn't need). The real `/mcp/{slug}` endpoint
   * never sets it, so the wire still uses discovery.
   */
  flattenDiscovery?: boolean;
  /**
   * Skip the unified-server per-member access check and expose every member's
   * tools. Set by the operator playground (no bearer, but manage permission on
   * the gateway). The real `/mcp/{slug}` endpoint never sets it.
   */
  bypassMemberAccess?: boolean;
  /**
   * Expose only read-only tools (those whose `annotations.readOnlyHint` is true).
   * Used by the playground's planning pass so the model can research live state —
   * including via a code-mode gateway's `run_code`, which then can only reach
   * read-only members — without being able to mutate anything. The real
   * `/mcp/{slug}` endpoint never sets it.
   */
  readOnlyToolsOnly?: boolean;
  /** @deprecated Pass via `toolDeps.searchDeps` — kept for back-compat. */
  searchDeps?: SearchDeps;
};

export async function createMcpServerInstance(opts: CreateMcpServerOptions): Promise<McpServer> {
  const toolDeps: ToolDeps = {
    searchDeps: opts.toolDeps?.searchDeps ?? opts.searchDeps,
    qaGraphDeps: opts.toolDeps?.qaGraphDeps,
    summarizeGraphDeps: opts.toolDeps?.summarizeGraphDeps,
    deepRetrieveGraphDeps: opts.toolDeps?.deepRetrieveGraphDeps,
    overviewGraphDeps: opts.toolDeps?.overviewGraphDeps,
    rerankDeps: opts.toolDeps?.rerankDeps,
    ingestUrlDeps: opts.toolDeps?.ingestUrlDeps,
  };
  const allTools = await toolsForMcpServer(opts.mcpServerId, opts.ctx, toolDeps, {
    access: opts.access,
    bypassMemberAccess: opts.bypassMemberAccess,
  });
  // Planning pass: keep only read-only tools, so even a code-mode `run_code` can
  // reach nothing that mutates (the member ops are filtered out of the sandbox).
  const tools = opts.readOnlyToolsOnly
    ? allTools.filter((t) => t.annotations?.readOnlyHint === true)
    : allTools;
  // Unified servers pick a managed exposure: `discovery` hides member tools
  // behind search_tools / load_tools; `code` replaces them with search_docs /
  // run_code. Everything else registers flat. The operator playground opts out
  // of the discovery handshake (`flattenDiscovery`) so member tools are directly
  // testable — but code mode is the operator's chosen surface, so it still
  // applies in the playground (the chat exercises search_docs / run_code).
  const exposure = await loadDiscoverySettings(opts.mcpServerId);

  // Code-mode servers advertise a names-only index of the whole `codemode.*`
  // surface in `instructions`, so the model sees what exists at `initialize`
  // (the member tools aren't listed as wire tools). Computed before construction
  // because the SDK reads `instructions` only from the constructor options.
  const instructions = exposure?.mode === "code" ? codeModeInstructions(tools) : undefined;

  // Identify the server by slug so a client connected to several Ladan MCP
  // servers at once can tell them apart (a bare "ladan" collides). Tools are
  // still namespaced per-member on unified servers — this is the transport-
  // level server identity, not the tool names.
  const server = new McpServer(
    { name: `ladan-${opts.ctx.mcpServerSlug}`, version: "0.1.0" },
    instructions ? { instructions } : undefined,
  );
  // Patch registerTool so every tool handler runs inside a
  // `mcp.tool.handler` span. Must run before any `tool.register(server)`.
  instrumentToolHandlers(server);
  if (exposure?.mode === "code") {
    registerUnifiedServerWithCodeMode(server, tools, {
      sessionId: opts.sessionId,
      limits: codeModeLimitsFromConfig(),
      locale: opts.ctx.locale,
    });
  } else if (exposure && !opts.flattenDiscovery) {
    await registerUnifiedServerWithDiscovery(server, tools, {
      pinned: exposure.pinned,
      serverId: opts.mcpServerId,
      sessionId: opts.sessionId,
      locale: opts.ctx.locale,
    });
  } else {
    for (const tool of tools) tool.register(server);
  }
  return server;
}
