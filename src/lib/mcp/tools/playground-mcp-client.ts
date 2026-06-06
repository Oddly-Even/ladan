/**
 * Shared in-memory MCP client for the operator playground (per-tool Test
 * dialog AND the chat preview). Both surfaces drive the real tool builders +
 * ctx wiring through an `InMemoryTransport` pair — same code as production,
 * different transport — so behaviour matches the wire (incl. unified-server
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
import { loadMcpServerBySlug, type McpCallerAccess } from "@/lib/mcp/mcp-servers";
import { createMcpServerInstance } from "@/lib/mcp/server";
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
   * Flatten a gateway's discovery (expose every member tool directly). Default
   * `true` — the per-tool dialog and the catalog-enumeration path want the full
   * set. The chat passes `false` so it drives the real `search_tools` /
   * `load_tools` discovery flow (and surfaces those calls).
   */
  flatten?: boolean;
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
   * gateway this means `run_code` can research live state but reach no mutating
   * member op. Defaults to false — the normal playground exposes everything.
   */
  readOnlyToolsOnly?: boolean;
  /**
   * Test under an Access grant's effective scope instead of the operator's full
   * view. When set, the grant's collection + capability ceiling
   * (`resolveApiKeyCeiling`) is threaded as `access.keyCeiling` — so the in-process
   * client exposes exactly what that bearer would see on the wire — and member
   * access is enforced (not bypassed). Omit it for the plain operator playground.
   */
  apiKeyId?: string;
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
  /** Caller credential context — consulted by unified servers for member access. */
  access?: McpCallerAccess;
  /** Session id threaded to tools as `extra.sessionId`. Defaults to a random UUID. */
  sessionId?: string;
  /** Expose a gateway's full member tool list flat (skip discovery handshake). Default `true`. */
  flatten?: boolean;
  /** Skip the unified per-member access check. Playground-only — never set on the wire. */
  bypassMemberAccess?: boolean;
  /** Expose only read-only tools (planning pass). */
  readOnlyToolsOnly?: boolean;
  /** Restrict to tools projectable over REST/OpenAPI (drops `excluded`). OpenAPI adapter. */
  restProjectionOnly?: boolean;
  /** Within `restProjectionOnly`, also expose `session` (file-workbench) tools. */
  includeSessionTools?: boolean;
  /** Wire a server→client elicitation handler (advertises the `elicitation` capability). */
  onElicit?: ElicitationHandler;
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
    access: input.access,
    flattenDiscovery: input.flatten ?? true,
    bypassMemberAccess: input.bypassMemberAccess ?? false,
    readOnlyToolsOnly: input.readOnlyToolsOnly,
    restProjectionOnly: input.restProjectionOnly,
    includeSessionTools: input.includeSessionTools,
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
 * Open a connected in-memory MCP client against the named server, with the
 * operator-playground context (no OAuth caller; operator actor; member access
 * bypassed so a gateway is fully testable). The caller owns the lifecycle —
 * invoke `close()` once all tool calls are done.
 */
export async function connectPlaygroundMcpClient(
  input: ConnectPlaygroundMcpInput,
): Promise<PlaygroundMcpConnection> {
  const server = await loadMcpServerBySlug(input.serverSlug);
  if (!server) throw new Error(`MCP server "${input.serverSlug}" not found`);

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
  };

  // Grant-scoped run: thread the Access grant's collection + capability ceiling so
  // the in-process client exposes exactly what that bearer sees on the wire, and
  // enforce member access. Plain operator run: no ceiling, bypass member access so
  // a gateway is fully testable.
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
    // Operator playground: expose a gateway's full tool catalog flat (per-tool
    // dialog / catalog enumeration) — unless the caller wants the real discovery
    // surface (the chat, to exercise + show search_tools / load_tools).
    flatten: input.flatten ?? true,
    // Operator run (no key) bypasses member access so any gateway is testable; a
    // grant-scoped run enforces the grant's real reach.
    bypassMemberAccess: !grantScoped,
    // Planning pass: read-only tools only (a code-mode run_code then reaches no
    // mutating member op).
    readOnlyToolsOnly: input.readOnlyToolsOnly,
    sessionId: input.sessionId,
    onElicit: input.onElicit,
  });
}
