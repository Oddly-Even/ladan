/**
 * Shared auth + in-process-client orchestration for the REST/OpenAPI projection
 * of an MCP surface (the OpenWebUI tool-server surface). Four routes go through
 * here — `/mcp/{slug}/openapi.json`, `/mcp/{slug}/tools/{toolName}`, and the
 * `/mcp/runtime/{channelRef}` siblings — so they resolve auth, gate the
 * projected auth modes, and spin the in-process MCP client identically.
 *
 * Projection gate: only static-bearer surfaces project. An OAuth-mode
 * `mcp_server` row, an `enterprise_oauth` channel, and an unknown slug/ref all
 * return 404 *before* any auth attempt, so an OAuth surface is
 * indistinguishable from "no such surface" to a REST caller — it can't be
 * probed by presenting a token. `api_key` surfaces require the operator-minted
 * bearer exactly as the MCP wire does.
 *
 * Source: src/lib/mcp/streamable-http-handler.ts (the MCP wire this mirrors).
 */
import { createHash } from "node:crypto";
import { httpStatusForCode } from "@/lib/auth/oauth/types";
import { loadConfig } from "@/lib/config";
import { mcpJsonError, withMcpCors } from "@/lib/mcp/cors";
import { loadMcpServerBySlug, resolveMcpServerForRequest } from "@/lib/mcp/mcp-servers";
import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  connectInProcessMcpClient,
  type PlaygroundMcpConnection,
} from "@/lib/mcp/tools/playground-mcp-client";
import { toolsForMcpServer } from "@/lib/mcp/tool-registry";
import { loadRuntimeChannelByRef, resolveRuntimeChannelForRequest } from "@/lib/runtime/resolve";
import { runtimeToolResolver } from "@/lib/runtime/surface";
import { runtimeEndpointFor } from "@/lib/runtime/urls";
import { mcpEndpointFor } from "@/lib/mcp/mcp-servers";
import type { CreateMcpServerOptions } from "@/lib/mcp/server";
import type { ApiKeyCeiling } from "@/lib/auth/api-keys";
import type { CallerIdentity } from "@/lib/auth/oauth/types";
import type { ToolContext } from "@/lib/mcp/templates/types";
import type { ToolCallerActor } from "@/lib/auth/authz-context";
import type { ActorKind } from "@/lib/audit/types";
import { callerAuditParams } from "@/lib/audit/caller-params";
import { recordAudit } from "@/lib/audit/recorder";
import { auditSourceIp } from "@/lib/audit/source-ip";
import {
  buildMcpToolServerSpec,
  toRestToolText,
  type ListedMcpTool,
} from "@/lib/openapi/mcp-tool-spec";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

/** Header OpenWebUI sends per chat on browser-side tool calls (verified v0.9.6). */
export const SESSION_HEADER = "x-session-id";

/**
 * Fallback per-chat header OpenWebUI sends on **server-side** tool calls (global/
 * admin tool servers) when `ENABLE_FORWARD_USER_INFO_HEADERS=true`. Its default
 * OpenWebUI name (`FORWARD_SESSION_INFO_HEADER_CHAT_ID`) carries the chat id.
 * Browser-side Direct tool servers send `X-Session-Id`; the server-side path
 * never does — so supporting this lets a file-workbench server be registered
 * globally and bound to a model (default-on in every chat) while keeping per-chat
 * session continuity. Verified against OpenWebUI v0.9.6 (`utils/tools.py`).
 */
export const CHAT_ID_HEADER = "x-openwebui-chat-id";

/**
 * A resolved, authorized surface for the REST projection — surface-agnostic, so
 * a configured `mcp_server` row and a derived service channel share every
 * helper below.
 */
export type RestProjectionContext = {
  /** `mcp_server.id` OR `service_channel.id`. Owns storage keys + the audit target. */
  surfaceId: string;
  slug: string;
  /** OpenAPI `info.title` / `info.description`. */
  name: string;
  description: string;
  /** Absolute base URL the operations hang off (`servers[0].url`). */
  basePath: string;
  /** Only static-bearer surfaces reach here; OAuth ones 404 upstream. */
  authMode: "api_key" | "none";
  apiKeyId: string | null;
  identity: CallerIdentity | null;
  keyCeiling: ApiKeyCeiling | null;
  /** Omit for the template path; runtime channels pass their derived resolver. */
  resolveTools?: CreateMcpServerOptions["resolveTools"];
  /** `audit_log.target_type` for calls on this surface. */
  auditTargetType: string;
};

export type RestProjectionResolution =
  | { ok: true; ctx: RestProjectionContext }
  | { ok: false; response: Response };

/**
 * Resolve + authorize a slug for the REST projection. Returns an error
 * `Response` (already CORS-wrapped) for unknown / oauth / unauthorized, or the
 * resolved context on success.
 */
export async function resolveRestProjection(
  slug: string,
  request: Request,
): Promise<RestProjectionResolution> {
  const server = await loadMcpServerBySlug(slug);
  // Unknown slug or oauth-mode server (external or enterprise): not part of
  // the REST surface. 404 (no auth attempt) so oauth servers can't be probed
  // with a bearer.
  if (!server || server.authMode === "oauth" || server.authMode === "enterprise_oauth") {
    return { ok: false, response: mcpJsonError(404, { error: "not_found" }) };
  }

  const resolved = await resolveMcpServerForRequest(slug, request);
  if (!resolved.ok) return { ok: false, response: authFailure(resolved.code) };
  return {
    ok: true,
    ctx: {
      surfaceId: resolved.id,
      slug: resolved.slug,
      name: server.name || slug,
      description: server.description,
      basePath: mcpEndpointFor(slug),
      authMode: server.authMode === "none" ? "none" : "api_key",
      apiKeyId: resolved.apiKeyId,
      identity: resolved.identity,
      keyCeiling: resolved.keyCeiling,
      auditTargetType: "mcp_server",
    },
  };
}

/**
 * The runtime sibling: resolve + authorize a channel ref. `enterprise_oauth`
 * channels 404 here for the same reason oauth-mode rows do — a per-user SSO
 * surface must not be reachable with a static bearer, and must not confirm its
 * own existence to one.
 */
export async function resolveRuntimeRestProjection(
  channelRef: string,
  request: Request,
): Promise<RestProjectionResolution> {
  // Gate on the channel's credential mode BEFORE attempting auth, exactly as
  // the slug path gates on `authMode`: an SSO channel must 404 rather than 401,
  // or a caller could tell "this ref exists but needs SSO" from "no such ref".
  // Static-bearer channels project, and so do anonymous `none` channels —
  // matching the slug rule where `none` servers always projected.
  const channel = await loadRuntimeChannelByRef(channelRef);
  if (!channel || channel.credentialMode === "enterprise_oauth") {
    return { ok: false, response: mcpJsonError(404, { error: "not_found" }) };
  }

  const resolved = await resolveRuntimeChannelForRequest(channelRef, request);
  if (!resolved.ok) {
    // A wrong-grant bearer surfaces as `invalid_token` from the resolver; the
    // REST caller learns nothing beyond 401.
    return { ok: false, response: authFailure(resolved.code) };
  }
  if (resolved.authMode === "enterprise_oauth") {
    return { ok: false, response: mcpJsonError(404, { error: "not_found" }) };
  }
  return {
    ok: true,
    ctx: {
      surfaceId: resolved.channelId,
      slug: resolved.serviceSlug,
      name: resolved.serviceSlug,
      description: "",
      basePath: runtimeEndpointFor(resolved.channelRef),
      authMode: resolved.authMode === "none" ? "none" : "api_key",
      apiKeyId: resolved.apiKeyId,
      identity: resolved.identity,
      keyCeiling: resolved.keyCeiling,
      resolveTools: runtimeToolResolver(resolved.models),
      auditTargetType: "service_channel",
    },
  };
}

function authFailure(code: Parameters<typeof httpStatusForCode>[0]): Response {
  const status = httpStatusForCode(code);
  const headers = code === "missing_bearer" ? { "WWW-Authenticate": "Bearer" } : undefined;
  return mcpJsonError(status, { error: code }, headers);
}

/** The privileged actor threaded onto tools — api_key → admin (gated on the grant's explicit capabilities); none → null. */
function actorFor(ctx: RestProjectionContext): ToolCallerActor | null {
  return ctx.apiKeyId
    ? {
        kind: "api-key",
        apiKeyId: ctx.apiKeyId,
        capabilities: ctx.keyCeiling?.capabilities ?? null,
      }
    : null;
}

function toolCtxFor(ctx: RestProjectionContext): ToolContext {
  return {
    mcpServerId: ctx.surfaceId,
    mcpServerSlug: ctx.slug,
    publicBaseUrl: loadConfig().PUBLIC_BASE_URL,
    caller: ctx.identity,
    actor: actorFor(ctx),
    locale: loadConfig().MCP_DEFAULT_LOCALE,
  };
}

/** Whether this surface projects session-scoped (file-workbench) tools over REST. */
export function projectsSessionTools(ctx: RestProjectionContext): boolean {
  // Only api_key surfaces: a derived session needs an accountable identity to
  // namespace per-chat file storage. `none` servers stay stateless-only.
  return ctx.authMode === "api_key";
}

/**
 * Derive the per-call session id from OpenWebUI's per-chat session header,
 * **namespaced with the authenticated api key** so a session id from key A can
 * never reach key B's files (the storage key is `mcp/{surfaceId}/{sessionId}/…`).
 * Browser-side Direct tool servers send `X-Session-Id`; server-side global tool
 * servers forward the chat id as `X-OpenWebUI-Chat-Id` instead — either keys a
 * stable per-chat session. Returns null when there is no session to key on (no
 * header, or a `none`-auth server) — session tools then 400.
 */
export function deriveRestSessionId(request: Request, ctx: RestProjectionContext): string | null {
  if (!ctx.apiKeyId) return null;
  const raw = request.headers.get(SESSION_HEADER) ?? request.headers.get(CHAT_ID_HEADER);
  if (!raw || raw.trim().length === 0) return null;
  return restSessionKey(ctx.apiKeyId, raw.trim());
}

/**
 * The session-storage key: a stable hash of `(apiKeyId, chat session id)`. The
 * api key is mixed in so a chat id from key A can't address key B's files. Pure
 * + exported so tests (and any future seeder) derive the same value the route does.
 */
export function restSessionKey(apiKeyId: string, chatSessionId: string): string {
  return createHash("sha256").update(`${apiKeyId}:${chatSessionId}`).digest("hex");
}

/** Wire names of the session-scoped tools this surface projects (empty unless api_key). */
export async function projectedSessionToolNames(ctx: RestProjectionContext): Promise<Set<string>> {
  if (!projectsSessionTools(ctx)) return new Set();
  const toolCtx = toolCtxFor(ctx);
  const defs = ctx.resolveTools
    ? await ctx.resolveTools(
        toolCtx,
        {},
        { collectionCeiling: ctx.keyCeiling?.collectionIds ?? null },
      )
    : await toolsForMcpServer(ctx.surfaceId, toolCtx, {}, {});
  return new Set(defs.filter((d) => d.restProjection === "session").map((d) => d.name));
}

/**
 * Open the in-process MCP client for a resolved REST projection. Flattens
 * any discovery/code exposure and restricts to the projectable surface (drops `excluded`; includes
 * `session` tools only on api_key surfaces), so `listTools()` / `callTool()`
 * only ever see what's projectable. Pass the derived `sessionId` so
 * file-workbench tools share one per-chat store across calls. Caller owns `close()`.
 */
export async function connectRestProjectionClient(
  ctx: RestProjectionContext,
  opts: { sessionId?: string | null } = {},
): Promise<PlaygroundMcpConnection> {
  return connectInProcessMcpClient({
    mcpServerId: ctx.surfaceId,
    ctx: toolCtxFor(ctx),
    access: {
      apiKeyId: ctx.apiKeyId,
      identity: ctx.identity,
      keyCeiling: ctx.keyCeiling,
    },
    exposure: ["flat"],
    restProjectionOnly: true,
    includeSessionTools: projectsSessionTools(ctx),
    sessionId: opts.sessionId ?? undefined,
    ...(ctx.resolveTools ? { resolveTools: ctx.resolveTools } : {}),
  });
}

/**
 * `client.listTools()` that tolerates a server with **zero** projected tools.
 * The MCP SDK only registers a `tools/list` handler once a tool exists, so a
 * fully-filtered server (e.g. a `none`-auth file-workbench server — all tools
 * are session-scoped and dropped) answers `tools/list` with `MethodNotFound`.
 * For the projection that just means "no projectable tools" → empty list.
 */
export async function listProjectedTools(
  client: Client,
): Promise<Awaited<ReturnType<Client["listTools"]>>["tools"]> {
  try {
    const { tools } = await client.listTools();
    return tools;
  } catch (err) {
    if (err instanceof McpError && err.code === ErrorCode.MethodNotFound) return [];
    throw err;
  }
}

/**
 * Audit actor fields for a REST projection call (api_key or none only). The
 * api_key is the accountable credential; any asserted/verified end-user behind
 * it rides in `callerParams` (same shape as the native wire). `none` servers
 * present no credential → anonymous.
 */
export function restProjectionAuditActor(ctx: RestProjectionContext): {
  actorKind: ActorKind;
  actorRef: string;
  callerParams: Record<string, unknown>;
} {
  const callerParams = callerAuditParams(ctx.identity);
  if (ctx.apiKeyId) {
    return { actorKind: "api-key", actorRef: ctx.apiKeyId, callerParams };
  }
  return { actorKind: "anonymous", actorRef: ctx.surfaceId, callerParams };
}

/**
 * Serve the OpenAPI 3.1 tool-server document for a resolved surface. Shared by
 * `/mcp/{slug}/openapi.json` and `/mcp/runtime/{channelRef}/openapi.json` —
 * both build the tool list through the same in-process MCP path the wire uses,
 * so the spec can never drift from what the tools actually accept.
 */
export async function serveToolServerSpec(ctx: RestProjectionContext): Promise<Response> {
  const conn = await connectRestProjectionClient(ctx);
  try {
    const tools = await listProjectedTools(conn.client);
    const spec = buildMcpToolServerSpec({
      name: ctx.name,
      description: ctx.description,
      basePath: ctx.basePath,
      authMode: ctx.authMode,
      tools: tools as ListedMcpTool[],
    });
    return withMcpCors(
      new Response(JSON.stringify(spec), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
  } finally {
    await conn.close();
  }
}

/**
 * Run one tool over the REST projection and return its Markdown text. Shared by
 * `/mcp/{slug}/tools/{toolName}` and the runtime sibling. Every call lands in
 * `audit_log` as `mcp.tool.call` — same action as the MCP wire, with the
 * surface's own target type — so both transports share one audit trail
 * (`params.transport` distinguishes them).
 */
export async function serveToolCall(
  ctx: RestProjectionContext,
  request: Request,
  toolName: string,
): Promise<Response> {
  // Parse the JSON body → tool arguments. An empty body means no arguments.
  let args: Record<string, unknown> = {};
  const raw = await request.text();
  if (raw.trim().length > 0) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return mcpJsonError(400, { error: "invalid JSON body" });
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return mcpJsonError(400, { error: "request body must be a JSON object" });
    }
    args = parsed as Record<string, unknown>;
  }

  // Per-chat session id for file-workbench continuity, derived from OpenWebUI's
  // `X-Session-Id` and namespaced by the api key (null for none-auth / no header).
  const sessionId = deriveRestSessionId(request, ctx);
  const sessionToolNames = await projectedSessionToolNames(ctx);

  // A session-scoped tool called without a derivable session can't honor the
  // multi-call contract (ingest → qa) — reject with a clear, actionable error
  // rather than silently starting a throwaway session whose files vanish.
  if (sessionToolNames.has(toolName) && !sessionId) {
    return mcpJsonError(400, {
      error:
        "this tool needs a chat session: send an X-Session-Id header (OpenWebUI does this automatically per chat)",
    });
  }

  const conn = await connectRestProjectionClient(ctx, { sessionId });
  const startedAt = Date.now();
  let response: Response | undefined;
  let auditResult: "ok" | "error" = "error";
  try {
    // Unknown / curated-out tool: it isn't in the projected set.
    const tools = await listProjectedTools(conn.client);
    if (!tools.some((t) => t.name === toolName)) {
      response = mcpJsonError(404, { error: "unknown_tool" });
    } else {
      try {
        const result = (await conn.client.callTool({
          name: toolName,
          arguments: args,
        })) as CallToolResult;
        auditResult = result.isError ? "error" : "ok";
        response = withMcpCors(
          new Response(toRestToolText(result), {
            status: 200,
            headers: { "content-type": "text/markdown; charset=utf-8" },
          }),
        );
      } catch (err) {
        // A thrown call is a protocol-level rejection (arguments failed the
        // tool's input schema) — distinct from a handled tool error, which
        // comes back as `isError: true` above.
        const message = err instanceof Error ? err.message : "tool call failed";
        response = mcpJsonError(400, { error: message });
      }
    }
  } finally {
    await conn.close();
  }

  const auditActor = restProjectionAuditActor(ctx);
  await recordAudit({
    action: "mcp.tool.call",
    actorKind: auditActor.actorKind,
    actorRef: auditActor.actorRef,
    sessionRef: sessionId,
    targetType: ctx.auditTargetType,
    targetId: ctx.surfaceId,
    toolName,
    params: {
      arguments: args,
      transport: "openapi",
      mcpServerId: ctx.surfaceId,
      ...auditActor.callerParams,
    },
    result: auditResult,
    latencyMs: Date.now() - startedAt,
    sourceIp: auditSourceIp(request),
  });

  return response ?? mcpJsonError(500, { error: "tool call failed" });
}
