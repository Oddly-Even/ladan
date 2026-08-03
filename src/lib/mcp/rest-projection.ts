/**
 * Shared auth + in-process-client orchestration for the REST/OpenAPI projection
 * of an MCP server (the OpenWebUI tool-server surface). Both routes —
 * `/mcp/{slug}/openapi.json` and `/mcp/{slug}/tools/{toolName}` — go through
 * here so they resolve auth, gate the projected auth modes, and spin the
 * in-process MCP client identically.
 *
 * Projection gate: only `api_key` and `none` servers project. `oauth`-mode
 * servers (and unknown slugs) return 404 *before* any auth attempt, so an
 * oauth server is indistinguishable from "no such surface" to a REST caller —
 * it can't be probed by presenting a token. `api_key` servers require the
 * operator-minted bearer exactly as the MCP wire does.
 *
 * Source: src/app/mcp/[slug]/route.ts (the MCP wire this mirrors).
 */
import { createHash } from "node:crypto";
import { httpStatusForCode } from "@/lib/auth/oauth/types";
import { loadConfig } from "@/lib/config";
import { mcpJsonError } from "@/lib/mcp/cors";
import {
  loadMcpServerBySlug,
  resolveMcpServerForRequest,
  type McpServerPublic,
  type ResolveMcpServerSuccess,
} from "@/lib/mcp/mcp-servers";
import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  connectInProcessMcpClient,
  type PlaygroundMcpConnection,
} from "@/lib/mcp/tools/playground-mcp-client";
import { toolsForMcpServer } from "@/lib/mcp/tool-registry";
import type { ToolContext } from "@/lib/mcp/templates/types";
import type { ToolCallerActor } from "@/lib/auth/authz-context";
import type { ActorKind } from "@/lib/audit/types";
import { callerAuditParams } from "@/lib/audit/caller-params";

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

export type RestProjectionContext = {
  server: McpServerPublic;
  resolved: ResolveMcpServerSuccess;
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
  if (!resolved.ok) {
    const status = httpStatusForCode(resolved.code);
    const headers =
      resolved.code === "missing_bearer" ? { "WWW-Authenticate": "Bearer" } : undefined;
    return { ok: false, response: mcpJsonError(status, { error: resolved.code }, headers) };
  }
  return { ok: true, ctx: { server, resolved } };
}

/** The privileged actor threaded onto tools — api_key → admin (gated on the grant's explicit capabilities); none → null. */
function actorFor(resolved: ResolveMcpServerSuccess): ToolCallerActor | null {
  return resolved.apiKeyId
    ? {
        kind: "api-key",
        apiKeyId: resolved.apiKeyId,
        capabilities: resolved.keyCeiling?.capabilities ?? null,
      }
    : null;
}

function toolCtxFor(ctx: RestProjectionContext): ToolContext {
  return {
    mcpServerId: ctx.resolved.id,
    mcpServerSlug: ctx.resolved.slug,
    publicBaseUrl: loadConfig().PUBLIC_BASE_URL,
    caller: ctx.resolved.identity,
    actor: actorFor(ctx.resolved),
    locale: loadConfig().MCP_DEFAULT_LOCALE,
  };
}

/** Whether this server projects session-scoped (file-workbench) tools over REST. */
export function projectsSessionTools(resolved: ResolveMcpServerSuccess): boolean {
  // Only api_key servers: a derived session needs an accountable identity to
  // namespace per-chat file storage. `none` servers stay stateless-only.
  return resolved.authMode === "api_key";
}

/**
 * Derive the per-call session id from OpenWebUI's per-chat session header,
 * **namespaced with the authenticated api key** so a session id from key A can
 * never reach key B's files (the storage key is `mcp/{serverId}/{sessionId}/…`).
 * Browser-side Direct tool servers send `X-Session-Id`; server-side global tool
 * servers forward the chat id as `X-OpenWebUI-Chat-Id` instead — either keys a
 * stable per-chat session. Returns null when there is no session to key on (no
 * header, or a `none`-auth server) — session tools then 400.
 */
export function deriveRestSessionId(
  request: Request,
  resolved: ResolveMcpServerSuccess,
): string | null {
  if (!resolved.apiKeyId) return null;
  const raw = request.headers.get(SESSION_HEADER) ?? request.headers.get(CHAT_ID_HEADER);
  if (!raw || raw.trim().length === 0) return null;
  return restSessionKey(resolved.apiKeyId, raw.trim());
}

/**
 * The session-storage key: a stable hash of `(apiKeyId, chat session id)`. The
 * api key is mixed in so a chat id from key A can't address key B's files. Pure
 * + exported so tests (and any future seeder) derive the same value the route does.
 */
export function restSessionKey(apiKeyId: string, chatSessionId: string): string {
  return createHash("sha256").update(`${apiKeyId}:${chatSessionId}`).digest("hex");
}

/** Wire names of the session-scoped tools this server projects (empty unless api_key). */
export async function projectedSessionToolNames(ctx: RestProjectionContext): Promise<Set<string>> {
  if (!projectsSessionTools(ctx.resolved)) return new Set();
  const defs = await toolsForMcpServer(ctx.resolved.id, toolCtxFor(ctx), {}, {});
  return new Set(defs.filter((d) => d.restProjection === "session").map((d) => d.name));
}

/**
 * Open the in-process MCP client for a resolved REST projection. Flattens
 * any discovery/code exposure and restricts to the projectable surface (drops `excluded`; includes
 * `session` tools only on api_key servers), so `listTools()` / `callTool()`
 * only ever see what's projectable. Pass the derived `sessionId` so
 * file-workbench tools share one per-chat store across calls. Caller owns `close()`.
 */
export async function connectRestProjectionClient(
  ctx: RestProjectionContext,
  opts: { sessionId?: string | null } = {},
): Promise<PlaygroundMcpConnection> {
  return connectInProcessMcpClient({
    mcpServerId: ctx.resolved.id,
    ctx: toolCtxFor(ctx),
    access: {
      apiKeyId: ctx.resolved.apiKeyId,
      identity: ctx.resolved.identity,
      keyCeiling: ctx.resolved.keyCeiling,
    },
    exposure: ["flat"],
    restProjectionOnly: true,
    includeSessionTools: projectsSessionTools(ctx.resolved),
    sessionId: opts.sessionId ?? undefined,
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
export function restProjectionAuditActor(resolved: ResolveMcpServerSuccess): {
  actorKind: ActorKind;
  actorRef: string;
  callerParams: Record<string, unknown>;
} {
  const callerParams = callerAuditParams(resolved.identity);
  if (resolved.apiKeyId) {
    return { actorKind: "api-key", actorRef: resolved.apiKeyId, callerParams };
  }
  return { actorKind: "anonymous", actorRef: resolved.id, callerParams };
}
