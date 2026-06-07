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
import { toolKindAllowedByCapabilities } from "./tools/capabilities";
import { buildAssistantSteeringPrompt } from "./steering-prompt";
import { promptDefsForToolKinds } from "./prompts";
import { loadRecipeOverrides } from "@/lib/recipes/store";
import { loadConfig } from "@/lib/config";
import type { SearchDeps } from "./search-service";
import type { QaGraphDeps } from "@/lib/llm/graphs/qa";
import type { SummarizeGraphDeps } from "@/lib/llm/graphs/summarize";
import type { DeepRetrieveGraphDeps } from "@/lib/llm/graphs/deep-retrieve";
import type { OverviewGraphDeps } from "@/lib/llm/graphs/overview";
import type { DeepResearchGraphDeps } from "@/lib/llm/graphs/deep-research";
import type { RerankDeps } from "./rerank-service";
import type { IngestUrlDeps } from "./tools/file-workbench/ingest-url";
import type { IngestDocumentsDeps } from "./tools/ingest-documents";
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
  deepResearchGraphDeps?: DeepResearchGraphDeps;
  rerankDeps?: RerankDeps;
  ingestUrlDeps?: IngestUrlDeps;
  ingestDocumentsDeps?: IngestDocumentsDeps;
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
  /**
   * Restrict to tools projectable onto the REST/OpenAPI surface (the OpenWebUI
   * tool-server adapter, `/mcp/{slug}/openapi.json` + `/tools/{name}`). Drops
   * `restProjection === "excluded"` tools (elicitation, management, curated-out
   * heavy tools) and, unless `includeSessionTools`, `"session"` tools too. Also
   * suppresses gateway code/discovery exposure (those are MCP-only affordances).
   * The real `/mcp/{slug}` MCP endpoint never sets it.
   */
  restProjectionOnly?: boolean;
  /**
   * Within `restProjectionOnly`, also expose `"session"` tools (file-workbench).
   * Set by the REST adapter only for `api_key` servers, where a per-caller
   * session id can be derived from OpenWebUI's `X-Session-Id`. `none` servers
   * leave it false (no accountable identity to namespace uploads).
   */
  includeSessionTools?: boolean;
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
    deepResearchGraphDeps: opts.toolDeps?.deepResearchGraphDeps,
    rerankDeps: opts.toolDeps?.rerankDeps,
    ingestUrlDeps: opts.toolDeps?.ingestUrlDeps,
    ingestDocumentsDeps: opts.toolDeps?.ingestDocumentsDeps,
  };
  // The resolved api_key's ceiling (api_key callers only). `collectionIds`
  // clamps retrieval at build time inside toolsForMcpServer; `capabilities`
  // filters the built tool list below. Both null ⇒ unscoped/legacy key, oauth/
  // none, or a non-route caller (playground) → no narrowing.
  const keyCapabilities = opts.access?.keyCeiling?.capabilities ?? null;
  const allTools = await toolsForMcpServer(opts.mcpServerId, opts.ctx, toolDeps, {
    access: opts.access,
    bypassMemberAccess: opts.bypassMemberAccess,
    collectionCeiling: opts.access?.keyCeiling?.collectionIds ?? null,
  });
  // Capability scope: drop any tool whose kind's bundle the key wasn't granted.
  // Un-bundled kinds (grounding, ask_user, the privileged op surfaces) pass
  // through; a null ceiling allows everything. Disallowed tools are never
  // registered ⇒ tools/list, tools/call, and the REST projection all reject
  // them automatically.
  // Planning pass: keep only read-only tools, so even a code-mode `run_code` can
  // reach nothing that mutates (the member ops are filtered out of the sandbox).
  // REST/OpenAPI projection: drop excluded tools, and session tools unless the
  // caller (an api_key server) can derive a session id.
  const tools = allTools.filter((t) => {
    if (!toolKindAllowedByCapabilities(t.kind ?? "", keyCapabilities)) return false;
    if (opts.readOnlyToolsOnly && t.annotations?.readOnlyHint !== true) return false;
    if (opts.restProjectionOnly) {
      const proj = t.restProjection ?? "stateless";
      if (proj === "excluded") return false;
      if (proj === "session" && !opts.includeSessionTools) return false;
    }
    return true;
  });
  // A managed exposure hides the flat tool list behind a handshake: `discovery`
  // (search_tools / load_tools) or `code` (search_docs / run_code). It's chosen
  // by the endpoint (management template, code-mode gateway) OR opted into by
  // the calling grant (`toolExposure='discovery'`, resolved just below).
  // Everything else registers flat. The operator playground opts out of the
  // discovery handshake (`flattenDiscovery`) so tools are directly testable —
  // but code mode is the operator's chosen surface, so it still applies there.
  // The grant's tool-exposure preference (api_key callers only) can put an
  // otherwise-flat endpoint behind the discovery handshake; a server-forced
  // surface (management template, code-mode gateway) still wins. Null for
  // oauth/none/playground ⇒ server config decides.
  const exposure = await loadDiscoverySettings(
    opts.mcpServerId,
    opts.access?.keyCeiling?.toolExposure ?? null,
  );

  // Code-mode servers advertise a names-only index of the whole `codemode.*`
  // surface in `instructions`, so the model sees what exists at `initialize`
  // (the member tools aren't listed as wire tools). Computed before construction
  // because the SDK reads `instructions` only from the constructor options.
  // The REST/OpenAPI projection always registers the filtered flat tool list:
  // code mode's `run_code` and discovery's `load_tools` are stateful, MCP-only
  // affordances (and run_code could reach non-rest-safe members), so they are
  // suppressed when projecting over REST.
  const managedExposure = opts.restProjectionOnly ? undefined : exposure;
  // Steer the host LLM to USE the grant's tools (the single most important
  // instruction for a grounded assistant — see steering-prompt.ts). Generated
  // from the same capability-filtered `tools` + exposure mode, so it is grant-
  // specific and reflects discovery mode. A code-mode server keeps its names-only
  // index and gains the steering after it. Hosts that read `instructions` (the
  // playground, likely Eneo) get this with no copy-paste.
  const steering = buildAssistantSteeringPrompt({
    toolKinds: tools.map((t) => t.kind ?? "").filter(Boolean),
    exposureMode: managedExposure?.mode,
  });
  const codeIndex = managedExposure?.mode === "code" ? codeModeInstructions(tools) : undefined;
  const instructions = [codeIndex, steering].filter(Boolean).join("\n\n") || undefined;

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
  if (managedExposure?.mode === "code") {
    registerUnifiedServerWithCodeMode(server, tools, {
      sessionId: opts.sessionId,
      limits: codeModeLimitsFromConfig(),
      locale: opts.ctx.locale,
    });
  } else if (managedExposure && !opts.flattenDiscovery) {
    await registerUnifiedServerWithDiscovery(server, tools, {
      pinned: managedExposure.pinned,
      serverId: opts.mcpServerId,
      sessionId: opts.sessionId,
      locale: opts.ctx.locale,
    });
  } else {
    for (const tool of tools) tool.register(server);
  }

  // MCP `prompts` primitive — curated recipes derived from the effective tool
  // kinds (capability/collection scoping already applied to `tools`). A separate
  // primitive from the tool-exposure mode, so it rides alongside flat/discovery/
  // code. Skipped for the REST/OpenAPI projection, which has no prompts concept.
  if (!opts.restProjectionOnly) {
    const recipeOverrides = await loadRecipeOverrides();
    const locale = opts.ctx.locale ?? loadConfig().MCP_DEFAULT_LOCALE;
    const promptDefs = promptDefsForToolKinds(
      tools.map((t) => t.kind ?? "").filter(Boolean),
      locale,
      recipeOverrides,
    );
    for (const prompt of promptDefs) prompt.register(server);
  }
  return server;
}
