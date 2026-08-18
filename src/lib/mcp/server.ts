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
import { instrumentedToolSurface } from "./instrument";
/**
 * Build-time narrowing handed to a `resolveTools` implementation. Lived in
 * the row-backed tool registry before the deletion; the shape is unchanged.
 */
export type ToolsForServerOptions = {
  /**
   * The resolved api_key's collection ceiling. When non-null, every retrieval
   * tool's `collectionIds` (and qa's `pinnedCollectionIds`) is built from the
   * intersection with this set. Null/absent ⇒ no clamp (unscoped key,
   * oauth/none, playground).
   */
  collectionCeiling?: string[] | null;
  /**
   * The grant's content-tag slice (`api_key.knowledge_tags`). When non-null,
   * every tag-capable retrieval tool is built with it as its `tags` ceiling.
   */
  tagCeiling?: string[] | null;
};
import type { ToolDefinition } from "./types";
import { toolKindAllowedByCapabilities } from "./tools/capabilities";
import { buildAssistantSteeringPrompt } from "./steering-prompt";
import { promptDefsForToolKinds } from "./prompts";
import { loadRecipeRows } from "@/lib/recipes/store";
import { loadConfig } from "@/lib/config";
import type { SearchDeps } from "./search-service";
import type { QaGraphDeps } from "@/lib/llm/graphs/qa";
import type { SummarizeGraphDeps } from "@/lib/llm/graphs/summarize";
import type { DeepRetrieveGraphDeps } from "@/lib/llm/graphs/deep-retrieve";
import type { OverviewGraphDeps } from "@/lib/llm/graphs/overview";
import type { DeepResearchGraphDeps } from "@/lib/llm/graphs/deep-research";
import type { RerankDeps } from "./rerank-service";
import type { IngestUrlDeps } from "./tools/session-files/ingest-url";
import type { IngestDocumentsDeps } from "./tools/ingest-documents";
import type { ToolContext } from "./templates/types";
import type { McpCallerAccess } from "./mcp-servers";
import { registerDiscoveryMetaTools } from "./discovery";
import {
  codeModeInstructions,
  codeModeLimitsFromConfig,
  registerCodeModeMetaTools,
} from "./code-mode";
import {
  captureMemberTools,
  resolveExposureSettings,
  type ExposureMode,
  type ExposureSettings,
} from "./exposure";
import { withPlanStub } from "./plan-stub";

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
   * Caller credential context — the resolved api_key ceiling (capabilities +
   * collections) that narrows the tool surface per grant. Omit for tests /
   * non-route callers (oauth/none/playground) → no narrowing.
   */
  access?: McpCallerAccess;
  /**
   * Client `Mcp-Session-Id` (build hint). Only used by endpoints in discovery
   * mode, to restore the session's previously-loaded tools from Redis when the
   * instance is rebuilt (the stateless reconstitute path). Undefined at
   * `initialize` (the id is minted during that request).
   */
  sessionId?: string;
  /**
   * The connect-time exposure choice, parsed from the endpoint URL's `?tools=`
   * param (`parseToolsParam`). Null/undefined → the server default (template
   * `discoveryConfig` → discovery, else flat). In-process callers pass an
   * explicit value: the operator playground and per-tool dialog use
   * `["flat"]` so every tool is directly testable.
   */
  exposure?: ExposureMode[] | null;
  /**
   * Pre-resolved exposure, short-circuiting the `mcp_server` template lookup
   * that `resolveExposureSettings` would otherwise do. Supplied by derived
   * surfaces (runtime channels), which have no `mcp_server` row to read a
   * `discoveryConfig` from — so `exposure` alone can't be turned into
   * modes + pins. Ignored under `restProjectionOnly`, which always flattens.
   */
  exposureSettings?: ExposureSettings;
  /**
   * Expose only read-only tools (those whose `annotations.readOnlyHint` is true).
   * A hard filter for callers that must not even advertise mutating tools (the
   * playground's read-only mode). The real `/mcp/{slug}` endpoint never sets it.
   */
  readOnlyToolsOnly?: boolean;
  /**
   * Plan-mode surface (the playground chat's planning pass). Read-only tools
   * run for real; every other tool keeps its identity — name, schema,
   * annotations, discoverability — but its callback is a deferral stub
   * (`withPlanStub`), and code-mode sandbox members throw instead of running.
   * Unlike `readOnlyToolsOnly`, the model can still find and "call" mutating
   * tools, so it can confirm exact argument shapes while planning. The real
   * `/mcp/{slug}` endpoint never sets it.
   */
  planMode?: boolean;
  /**
   * Restrict to tools projectable onto the REST/OpenAPI surface (the OpenWebUI
   * tool-server adapter, `/mcp/{slug}/openapi.json` + `/tools/{name}`). Drops
   * `restProjection === "excluded"` tools (elicitation, management, curated-out
   * heavy tools) and, unless `includeSessionTools`, `"session"` tools too. Also
   * suppresses code/discovery exposure (those are MCP-only affordances). The
   * real `/mcp/{slug}` MCP endpoint never sets it.
   */
  restProjectionOnly?: boolean;
  /**
   * Within `restProjectionOnly`, also expose `"session"` tools (file-workbench).
   * Set by the REST adapter only for `api_key` servers, where a per-caller
   * session id can be derived from OpenWebUI's `X-Session-Id`. `none` servers
   * leave it false (no accountable identity to namespace uploads).
   */
  includeSessionTools?: boolean;
  /**
   * The tool source. Every served surface passes one: the system mounts their
   * code-registered resolvers, runtime channels `runtimeToolResolver` over the
   * grant ceiling. Everything downstream (capability filter, read-only
   * filter, exposure, steering prompt, instrumentation) applies unchanged.
   * Absent ⇒ the surface serves no tools (fail-safe).
   */
  resolveTools?: (
    ctx: ToolContext,
    toolDeps: ToolDeps,
    opts: ToolsForServerOptions,
  ) => Promise<ToolDefinition[]>;
};

export async function createMcpServerInstance(opts: CreateMcpServerOptions): Promise<McpServer> {
  // Stamp the authenticating grant onto the context so every tool that records
  // LLM usage attributes its serving cost to the grant (`api_key.id`). One
  // place covers the wire and the grant-scoped chat surface alike.
  if (opts.access?.apiKeyId && opts.ctx.apiKeyId == null) {
    opts.ctx.apiKeyId = opts.access.apiKeyId;
  }
  const toolDeps: ToolDeps = {
    searchDeps: opts.toolDeps?.searchDeps,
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
  // filters the built tool list below. The filter applies only to key callers:
  // a `null` key scope covers every implicit bundle but never the explicit-only
  // control planes (management / openwebui_admin), while a keyless caller
  // (operator playground, oauth, none) is not capability-gated at all — the
  // privileged builders authorize the actor themselves.
  const hasKeyCaller = Boolean(opts.access?.apiKeyId);
  const keyCapabilities = opts.access?.keyCeiling?.capabilities ?? null;
  const resolveTools = opts.resolveTools ?? (async () => []);
  const allTools = await resolveTools(opts.ctx, toolDeps, {
    collectionCeiling: opts.access?.keyCeiling?.collectionIds ?? null,
    tagCeiling: opts.access?.keyCeiling?.knowledgeTags ?? null,
  });
  // Capability scope: drop any tool whose kind's bundle the key wasn't granted.
  // Un-bundled kinds (grounding, ask_user) pass through; a null ceiling allows
  // every implicit bundle but no explicit-only one. Disallowed tools are never
  // registered ⇒ tools/list, tools/call, and the REST projection all reject
  // them automatically.
  // Planning pass: keep only read-only tools, so even a code-mode `run_code` can
  // reach nothing that mutates (the member ops are filtered out of the sandbox).
  // REST/OpenAPI projection: drop excluded tools, and session tools unless the
  // caller (an api_key server) can derive a session id.
  // Plan mode: mutating tools stay in the catalog (discoverable, schemas intact)
  // but their callbacks become deferral stubs — the annotation predicate runs
  // over member tools only, BEFORE the un-annotated meta-tools (search_tools /
  // load_tools / search_docs / run_code) are registered below.
  const tools = allTools
    .filter((t) => {
      if (hasKeyCaller && !toolKindAllowedByCapabilities(t.kind ?? "", keyCapabilities))
        return false;
      if (opts.readOnlyToolsOnly && t.annotations?.readOnlyHint !== true) return false;
      if (opts.restProjectionOnly) {
        const proj = t.restProjection ?? "stateless";
        if (proj === "excluded") return false;
        if (proj === "session" && !opts.includeSessionTools) return false;
      }
      return true;
    })
    .map((t) => (opts.planMode && t.annotations?.readOnlyHint !== true ? withPlanStub(t) : t));
  // Exposure is the connect-time client choice from the endpoint URL
  // (`?tools=flat,code`), or the server default when no param was given
  // (template `discoveryConfig` → discovery + pins, else flat). The
  // REST/OpenAPI projection always registers the filtered flat tool list:
  // code mode's `run_code` and discovery's `load_tools` are stateful, MCP-only
  // affordances (and run_code could reach non-rest-safe members), so they are
  // suppressed when projecting over REST.
  const settings = opts.restProjectionOnly
    ? { modes: ["flat" as const], pinned: [] }
    : (opts.exposureSettings ??
      (await resolveExposureSettings(opts.mcpServerId, opts.exposure ?? null)));
  const modes = new Set<ExposureMode>(settings.modes);
  // Code-mode servers advertise a names-only index of the whole `codemode.*`
  // surface in `instructions`, so the model sees what exists at `initialize`.
  // Computed before construction because the SDK reads `instructions` only from
  // the constructor options.
  // Steer the host LLM to USE the grant's tools (the single most important
  // instruction for a grounded assistant — see steering-prompt.ts). Generated
  // from the same capability-filtered `tools` + exposure mode, so it is grant-
  // specific and reflects discovery mode. A code-mode server keeps its names-only
  // index and gains the steering after it. Hosts that read `instructions` (the
  // playground, likely Eneo) get this with no copy-paste.
  const steering = buildAssistantSteeringPrompt({
    toolKinds: tools.map((t) => t.kind ?? "").filter(Boolean),
    exposureMode: modes.has("discovery") ? "discovery" : modes.has("code") ? "code" : "flat",
  });
  const codeIndex = modes.has("code")
    ? codeModeInstructions(tools, {
        wireSurface: modes.has("flat") ? "flat" : modes.has("discovery") ? "discovery" : "none",
      })
    : undefined;
  const instructions = [codeIndex, steering].filter(Boolean).join("\n\n") || undefined;

  // Identify the server by slug so a client connected to several Ladan MCP
  // servers at once can tell them apart (a bare "ladan" collides). This is the
  // transport-level server identity, not the tool names.
  const server = new McpServer(
    { name: `ladan-${opts.ctx.mcpServerSlug}`, version: "0.1.0" },
    instructions ? { instructions } : undefined,
  );
  // Every registration path goes through the instrumented surface so each
  // tool handler runs inside a `mcp.tool.handler` span. The surface is a
  // proxy — the McpServer object itself is never mutated (see register.ts).
  const surface = instrumentedToolSurface(server, {
    apiKeyId: opts.access?.apiKeyId ?? null,
  });
  // Union registration over the resolved modes. Flat-only registers members
  // directly; any managed mode goes through one capture pass — members land on
  // the wire when flat or discovery is present (code-only keeps them off), and
  // the same captured handler map backs the code-mode sandbox.
  if (modes.has("discovery") || modes.has("code")) {
    const captured = captureMemberTools(surface, tools, {
      onWire: modes.has("flat") || modes.has("discovery"),
    });
    if (modes.has("discovery")) {
      await registerDiscoveryMetaTools(surface, tools, captured.handles, {
        pinned: settings.pinned,
        serverId: opts.mcpServerId,
        sessionId: opts.sessionId,
        locale: opts.ctx.locale,
      });
    }
    if (modes.has("code")) {
      registerCodeModeMetaTools(surface, tools, captured.handlers, {
        sessionId: opts.sessionId,
        limits: codeModeLimitsFromConfig(),
        locale: opts.ctx.locale,
        planMode: opts.planMode,
      });
    }
  } else {
    for (const tool of tools) tool.register(surface);
  }

  // MCP `prompts` primitive — curated recipes derived from the effective tool
  // kinds (capability/collection scoping already applied to `tools`). A separate
  // primitive from the tool-exposure mode, so it rides alongside flat/discovery/
  // code. Skipped for the REST/OpenAPI projection, which has no prompts concept.
  if (!opts.restProjectionOnly) {
    const recipeRows = await loadRecipeRows();
    const locale = opts.ctx.locale ?? loadConfig().MCP_DEFAULT_LOCALE;
    const promptDefs = promptDefsForToolKinds(
      tools.map((t) => t.kind ?? "").filter(Boolean),
      locale,
      recipeRows,
    );
    for (const prompt of promptDefs) prompt.register(server);
  }
  return server;
}
