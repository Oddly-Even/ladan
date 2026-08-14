/**
 * Shared in-memory MCP client for the operator playground (per-tool Test
 * dialog AND the chat preview). Both surfaces drive the real tool builders +
 * ctx wiring through an `InMemoryTransport` pair — same code as production,
 * different transport — so behaviour matches the wire (incl. server-side
 * tool discovery) without a bearer/OAuth handshake.
 *
 * The InMemoryTransport's `sessionId` is what the SDK exposes to tool
 * callbacks as `extra.sessionId`. The protocol's real session machinery
 * lives in the Streamable HTTP transport (initialize handshake → server
 * mints id → client echoes); for the in-process playground we skip the
 * handshake and set the id directly. The same value reaches the tools.
 */
import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import type { ElicitRequest, ElicitResult } from "@modelcontextprotocol/sdk/types.js";
import { loadConfig } from "@/lib/config";
import type { UserRole } from "@/lib/auth/rbac";
import { resolveApiKeyCeiling } from "@/lib/auth/api-keys";
import type { McpCallerAccess } from "@/lib/mcp/mcp-servers";
import type { ExposureMode, ExposureSettings } from "@/lib/mcp/exposure";
import {
  createMcpServerInstance,
  type CreateMcpServerOptions,
  type ToolDeps,
} from "@/lib/mcp/server";
import type { ToolContext } from "@/lib/mcp/templates/types";
import type { AppLocale } from "@/i18n/routing";

/** Handles a server-initiated `elicitation/create`, returning the user's answer. */
export type ElicitationHandler = (params: ElicitRequest["params"]) => Promise<ElicitResult>;

export type PlaygroundMcpConnection = {
  /** Connected MCP client — call `listTools()` / `callTool()` on it. */
  client: Client;
  /** The MCP server's stable id (for usage attribution). */
  mcpServerId: string;
  /** The session id threaded to tools as `extra.sessionId`. */
  sessionId: string;
  /** Tears down the client + transports. Always call when done. */
  close: () => Promise<void>;
};

export type ConnectPlaygroundMcpInput = {
  serverSlug: string;
  /**
   * Operator-supplied or synthesized session id. file-workbench tools
   * require it; search tools ignore it. Defaults to a random UUID so casual
   * test runs don't have to supply one.
   */
  sessionId?: string;
  /**
   * Tool exposure for the in-process surface (mirrors the wire's `?tools=`
   * param). Default `["flat"]` — the per-tool dialog and the
   * catalog-enumeration path want the full set directly callable. Pass `null`
   * for the server default (discovery templates keep their handshake), or an
   * explicit set (e.g. `["code"]`) to drive that surface in the chat.
   */
  exposure?: ExposureMode[] | null;
  /**
   * When set, the client advertises the `elicitation` capability and routes
   * server-initiated `elicitation/create` requests here (so `ask_user` can ask
   * the operator a question mid-stream). Omit it and the client declares no
   * elicitation capability — tools fall back to the card / text path. The
   * in-memory transport carries the roundtrip, so `ctx.supportsElicitation` is
   * set whenever a handler is provided.
   */
  onElicit?: ElicitationHandler;
  /**
   * The authenticated operator, threaded onto `ctx.actor` so privileged tools
   * (the management server) authorize against the real session + RBAC role.
   * The chat / per-tool-test routes resolve this via `requireCanApi`; omit it
   * for non-privileged servers (management tools then deny → fail safe).
   */
  operator?: { userId: string; role: UserRole };
  /**
   * Operator's active UI locale, used for the localized default tool *titles*
   * the playground surfaces (e.g. the code-mode `search_docs` / `run_code`
   * meta-tools). Falls back to `MCP_DEFAULT_LOCALE` when omitted — that default
   * is correct for a real wire client but wrong for the operator UI, where the
   * caller passes the page locale so titles match the rest of the chrome.
   */
  locale?: AppLocale;
  /**
   * Expose only read-only tools (for the chat's planning pass). On a code-mode
   * server this means `run_code` can research live state but reach no mutating
   * tool. Defaults to false — the normal playground exposes everything.
   */
  readOnlyToolsOnly?: boolean;
  /**
   * Plan-mode surface (the chat's planning pass): read-only tools run for
   * real, mutating tools keep their identity but defer instead of executing
   * (`withPlanStub`; code-mode members throw). See `planMode` in server.ts.
   */
  planMode?: boolean;
  /**
   * Strict human-in-the-loop mode (`ToolContext.confirmMutations`): every
   * mutating management op elicits an operator confirmation and a
   * model-supplied `confirm: true` is ignored. Set by the admin chat for
   * management-template servers; never by the Test dialog or the wire.
   */
  confirmMutations?: boolean;
  /**
   * Test under an Access grant's effective scope instead of the operator's full
   * view. When set, the grant's collection + capability ceiling
   * (`resolveApiKeyCeiling`) is threaded as `access.keyCeiling` — so the in-process
   * client exposes exactly what that bearer would see on the wire. Omit it for the
   * plain operator playground.
   */
  apiKeyId?: string;
  /** Per-tool-kind test-injection seams (deterministic embedders / chat fakes). */
  toolDeps?: ToolDeps;
};

/**
 * Transport-agnostic input for the in-process MCP client. The caller builds the
 * `ToolContext` + `McpCallerAccess` from whatever surface it represents
 * (operator playground, or the real request-resolved identity behind the
 * OpenAPI tool-server adapter) and owns the lifecycle.
 */
export type ConnectInProcessMcpInput = {
  mcpServerId: string;
  /** Per-call tool context (caller identity, actor, locale, elicitation flag). */
  ctx: ToolContext;
  /** Caller credential context — the resolved api_key ceiling (capabilities + collections) that narrows the tool surface per grant. */
  access?: McpCallerAccess;
  /** Session id threaded to tools as `extra.sessionId`. Defaults to a random UUID. */
  sessionId?: string;
  /** Tool exposure (mirrors the wire's `?tools=`). Default `["flat"]`; `null` = server default. */
  exposure?: ExposureMode[] | null;
  /** Expose only read-only tools — mutating tools are not even advertised. */
  readOnlyToolsOnly?: boolean;
  /** Plan-mode surface (mutating tools defer instead of executing). */
  planMode?: boolean;
  /** Restrict to tools projectable over REST/OpenAPI (drops `excluded`). OpenAPI adapter. */
  restProjectionOnly?: boolean;
  /** Within `restProjectionOnly`, also expose `session` (file-workbench) tools. */
  includeSessionTools?: boolean;
  /** Wire a server→client elicitation handler (advertises the `elicitation` capability). */
  onElicit?: ElicitationHandler;
  /** Per-tool-kind test-injection seams (deterministic embedders / chat fakes). */
  toolDeps?: ToolDeps;
  /**
   * Override the tool source (see `CreateMcpServerOptions.resolveTools`). The
   * runtime surfaces (a service channel's derived endpoint, the completion
   * chat) pass a grant-scoped resolver with no `mcp_server` row behind it.
   */
  resolveTools?: CreateMcpServerOptions["resolveTools"];
  /**
   * Pre-resolved exposure, short-circuiting the `mcp_server` template lookup.
   * Required alongside `resolveTools` when there is no row to read a
   * `discoveryConfig` from.
   */
  exposureSettings?: ExposureSettings;
};

/**
 * Open a connected in-memory MCP client against a server id, driving the real
 * tool builders + ctx wiring through an `InMemoryTransport` pair — same code as
 * the wire, different transport. The caller owns the lifecycle: invoke `close()`
 * once all tool calls are done (after a streaming response finishes, not before).
 */
export async function connectInProcessMcpClient(
  input: ConnectInProcessMcpInput,
): Promise<PlaygroundMcpConnection> {
  const sessionId = input.sessionId ?? randomUUID();
  const mcpServer = await createMcpServerInstance({
    mcpServerId: input.mcpServerId,
    ctx: input.ctx,
    toolDeps: input.toolDeps,
    access: input.access,
    exposure: input.exposure === undefined ? ["flat"] : input.exposure,
    readOnlyToolsOnly: input.readOnlyToolsOnly,
    planMode: input.planMode,
    restProjectionOnly: input.restProjectionOnly,
    includeSessionTools: input.includeSessionTools,
    resolveTools: input.resolveTools,
    ...(input.exposureSettings ? { exposureSettings: input.exposureSettings } : {}),
    // Discovery's per-session loaded set keys off this id (Redis restore).
    sessionId,
  });

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  // Set BEFORE connect: the SDK captures the transport reference at connect
  // time and reads `transport.sessionId` when populating `extra.sessionId`.
  serverTransport.sessionId = sessionId;
  await mcpServer.connect(serverTransport);

  const client = new Client(
    { name: "ladan-in-process", version: "1.0.0" },
    input.onElicit ? { capabilities: { elicitation: {} } } : undefined,
  );
  if (input.onElicit) {
    const handler = input.onElicit;
    client.setRequestHandler(ElicitRequestSchema, (req) => handler(req.params));
  }
  await client.connect(clientTransport);

  return {
    client,
    mcpServerId: input.mcpServerId,
    sessionId,
    close: async () => {
      await client.close().catch(() => {});
    },
  };
}

/**
 * Open a connected in-memory MCP client against a SERVICE CHANNEL's derived
 * runtime surface, identified by the channel grant's id. Same tool derivation
 * as `/mcp/runtime/{channelRef}` (`runtimeToolResolver` over the grant's
 * ceiling, deployment-default models, `service_channel.id` as the surface
 * identity) — the in-process counterpart the playground/tests use where the
 * legacy path connected to a configured endpoint by slug.
 */
export async function connectChannelMcpClient(
  input: Omit<ConnectPlaygroundMcpInput, "serverSlug"> & { apiKeyId: string },
): Promise<PlaygroundMcpConnection> {
  const [{ findChannelForGrant }, { resolveDeploymentRuntimeModels }, { runtimeToolResolver }] =
    await Promise.all([
      import("@/lib/runtime/resolve"),
      import("@/lib/runtime/policy"),
      import("@/lib/runtime/surface"),
    ]);
  const channel = await findChannelForGrant(input.apiKeyId);
  if (!channel) throw new Error(`grant ${input.apiKeyId} is not a service channel`);
  const models = await resolveDeploymentRuntimeModels();
  const keyCeiling = await resolveApiKeyCeiling(input.apiKeyId);

  const ctx: ToolContext = {
    mcpServerId: channel.channelId,
    mcpServerSlug: channel.serviceSlug,
    publicBaseUrl: loadConfig().PUBLIC_BASE_URL,
    caller: null,
    supportsElicitation: input.onElicit !== undefined,
    actor: input.operator
      ? { kind: "operator", userId: input.operator.userId, role: input.operator.role }
      : null,
    locale: input.locale ?? loadConfig().MCP_DEFAULT_LOCALE,
    confirmMutations: input.confirmMutations === true,
  };

  return connectInProcessMcpClient({
    mcpServerId: channel.channelId,
    ctx,
    access: { apiKeyId: input.apiKeyId, identity: null, keyCeiling },
    resolveTools: runtimeToolResolver(models),
    exposureSettings: {
      modes: input.exposure === undefined || input.exposure === null ? ["flat"] : input.exposure,
      pinned: [],
    },
    exposure: input.exposure === undefined ? ["flat"] : input.exposure,
    readOnlyToolsOnly: input.readOnlyToolsOnly,
    planMode: input.planMode,
    sessionId: input.sessionId,
    onElicit: input.onElicit,
    toolDeps: input.toolDeps,
  });
}

/**
 * Open a connected in-memory MCP client against the named server, with the
 * operator-playground context (no OAuth caller; operator actor; member access
 * bypassed so a gateway is fully testable). The caller owns the lifecycle —
 * invoke `close()` once all tool calls are done.
 */
export async function connectPlaygroundMcpClient(
  input: ConnectPlaygroundMcpInput,
): Promise<PlaygroundMcpConnection> {
  // Two target families. A SERVICE CHANNEL (`apiKeyId` belongs to one) is
  // tested against the surface it really serves: the service's runtime policy
  // over the channel's own grant ceiling, with `service_channel.id` as the
  // surface identity — the same three inputs `/mcp/runtime/{ref}` resolves. A
  // slug targets the code-registered system mounts (management, grounding);
  // the configured-endpoint generation is gone.
  const { findChannelForGrant } = await import("@/lib/runtime/resolve");
  const channel = input.apiKeyId ? await findChannelForGrant(input.apiKeyId) : null;
  const { getSystemMount } = await import("@/lib/mcp/system-mounts");
  const mount = channel ? null : getSystemMount(input.serverSlug);
  if (!channel && !mount) throw new Error(`MCP server "${input.serverSlug}" not found`);
  const server = channel
    ? { id: channel.channelId, slug: channel.serviceSlug }
    : { id: mount!.surfaceId, slug: mount!.slug };
  const channelResolveTools = channel
    ? await (async () => {
        const [{ runtimeToolResolver }, { resolveServiceRuntimePolicy }] = await Promise.all([
          import("@/lib/runtime/surface"),
          import("@/lib/services/runtime-policy"),
        ]);
        return runtimeToolResolver(await resolveServiceRuntimePolicy(channel.serviceId));
      })()
    : null;

  const ctx: ToolContext = {
    mcpServerId: server.id,
    mcpServerSlug: server.slug,
    publicBaseUrl: loadConfig().PUBLIC_BASE_URL,
    // Operator-facing playground: no real OAuth caller. Tools that read
    // `ctx.caller` (e.g. grounding) fall back to the no-caller variant.
    caller: null,
    // The in-memory transport carries a server→client roundtrip, so elicitation
    // works here whenever the caller wired a handler to surface it.
    supportsElicitation: input.onElicit !== undefined,
    // Privileged tools (management) authorize against the operator's session +
    // role. Absent for non-privileged test runs → those tools deny.
    actor: input.operator
      ? { kind: "operator", userId: input.operator.userId, role: input.operator.role }
      : null,
    locale: input.locale ?? loadConfig().MCP_DEFAULT_LOCALE,
    confirmMutations: input.confirmMutations === true,
  };

  // Grant-scoped run: thread the Access grant's collection + capability ceiling so
  // the in-process client exposes exactly what that bearer sees on the wire. Plain
  // operator run: no ceiling, so the full tool surface is testable.
  const grantScoped = input.apiKeyId !== undefined;
  const access: McpCallerAccess | undefined = grantScoped
    ? {
        apiKeyId: input.apiKeyId!,
        identity: null,
        keyCeiling: await resolveApiKeyCeiling(input.apiKeyId!),
      }
    : undefined;

  return connectInProcessMcpClient({
    mcpServerId: server.id,
    ctx,
    access,
    // A channel derives its tools from its service's policy; a mount has no row
    // to read a template `discoveryConfig` from, so its resolver + exposure
    // defaults come from the mount definition itself.
    ...(channelResolveTools
      ? {
          resolveTools: channelResolveTools,
          exposureSettings: { modes: input.exposure ?? ["flat"], pinned: [] },
        }
      : mount
        ? {
            resolveTools: mount.resolveTools,
            exposureSettings: mount.exposureFor(
              input.exposure === undefined ? ["flat"] : input.exposure,
            ),
          }
        : {}),
    // Operator playground: expose the full tool catalog flat (per-tool dialog /
    // catalog enumeration) — unless the caller picked another surface (the
    // chat's exposure selector, or `null` for the server default).
    exposure: input.exposure === undefined ? ["flat"] : input.exposure,
    // Planning pass: read-only tools only (a code-mode run_code then reaches no
    // mutating op).
    readOnlyToolsOnly: input.readOnlyToolsOnly,
    planMode: input.planMode,
    sessionId: input.sessionId,
    onElicit: input.onElicit,
    toolDeps: input.toolDeps,
  });
}
