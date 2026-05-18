/**
 * MCP streamable-HTTP endpoint per MCP server.
 *
 * Session model: protocol-native fast path + stateless reconstitute fallback.
 *   - On `initialize` (no `Mcp-Session-Id` header), the transport mints a
 *     fresh session id via `sessionIdGenerator`, stores the McpServer +
 *     transport pair in the module-level `SESSIONS` map, and returns the
 *     id in the response header.
 *   - On subsequent requests carrying that same id, we hit the cached
 *     entry and reuse the live transport. Tools read `extra.sessionId`
 *     per-call (file-workbench uses this for cross-session file isolation).
 *   - **Reconstitute path** (this matters when the client persists the
 *     session id past our process lifetime — eneo binds the id to its
 *     chat-session row, so it can survive a knowledge-server restart, or
 *     the 1-hour idle eviction sweep). When a request arrives with an
 *     `Mcp-Session-Id` we don't recognize, we spin a fresh transport in
 *     stateless mode (`sessionIdGenerator: undefined`), pre-bind
 *     `transport.sessionId = <header>` so `extra.sessionId` propagates,
 *     handle the one request, and discard. No initialize is required —
 *     stateless transports skip that enforcement. Per the SDK contract,
 *     a stateless transport cannot be reused, so we don't cache it.
 *   - DELETE removes a hot session from the map.
 *   - The idle-TTL sweep evicts dead sessions so the map can't grow
 *     unbounded; the reconstitute path catches any subsequent requests
 *     for evicted ids.
 *
 * Cross-origin concerns:
 *   - CORS preflight via the shared helpers in `src/lib/mcp/cors.ts`.
 *   - Bearer auth runs here (not in proxy.ts) so the proxy import graph
 *     stays light. We re-check bearer-vs-session-server matching on every
 *     request so an attacker can't hijack a session id from server A and
 *     replay it against server B.
 */
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { resolveMcpServerByBearer } from "@/lib/mcp/mcp-servers";
import { createMcpServerInstance } from "@/lib/mcp/server";
import { mcpJsonError, mcpOptionsResponse, withMcpCors } from "@/lib/mcp/cors";
import { loadConfig } from "@/lib/config";
import { logger } from "@/lib/logger";
import type { ToolContext } from "@/lib/mcp/templates/types";

export const dynamic = "force-dynamic";

const BEARER_PREFIX = "Bearer ";

type SessionEntry = {
  mcpServerId: string;
  server: McpServer;
  transport: WebStandardStreamableHTTPServerTransport;
  lastActive: number;
};

/**
 * Process-local session map. Single-tenant deployments run one Next.js
 * instance, so a Map is fine; if we ever scale horizontally this would
 * need Redis or sticky routing.
 */
const SESSIONS = new Map<string, SessionEntry>();

const SESSION_IDLE_TTL_MS = 60 * 60 * 1000; // 1 hour idle eviction
const SESSION_SWEEP_INTERVAL_MS = 5 * 60 * 1000; // best-effort sweep cadence

let lastSweepAt = 0;
function maybeSweepStaleSessions(): void {
  const now = Date.now();
  if (now - lastSweepAt < SESSION_SWEEP_INTERVAL_MS) return;
  lastSweepAt = now;
  for (const [id, entry] of SESSIONS) {
    if (now - entry.lastActive > SESSION_IDLE_TTL_MS) {
      SESSIONS.delete(id);
      void entry.transport.close().catch(() => {});
    }
  }
}

export function OPTIONS(): Response {
  return mcpOptionsResponse();
}

async function handle(
  request: Request,
  { params }: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const { slug } = await params;
  maybeSweepStaleSessions();

  const header = request.headers.get("authorization") ?? "";
  if (!header.startsWith(BEARER_PREFIX)) {
    return mcpJsonError(401, { error: "missing bearer" });
  }
  const token = header.slice(BEARER_PREFIX.length).trim();
  const resolved = await resolveMcpServerByBearer(slug, token);
  if (!resolved) {
    return mcpJsonError(401, { error: "invalid bearer" });
  }

  const sessionHeader = request.headers.get("mcp-session-id") ?? undefined;

  // Existing session in this process — hot fast path.
  if (sessionHeader && SESSIONS.has(sessionHeader)) {
    const entry = SESSIONS.get(sessionHeader)!;
    if (entry.mcpServerId !== resolved.id) {
      // The session was minted for a different server; an attacker holding
      // bearer B + session id from server A would otherwise pivot here.
      return mcpJsonError(404, { error: "session does not belong to this server" });
    }
    entry.lastActive = Date.now();
    return withMcpCors(await entry.transport.handleRequest(request));
  }

  // No existing in-memory session.
  let parsedBody: unknown;
  try {
    parsedBody = await request.clone().json();
  } catch {
    parsedBody = undefined;
  }

  // Reconstitute path: client supplied a session id we don't know — process
  // restart, idle eviction, or a session bound to another server replica.
  // Handle the single request in stateless mode bound to that id, then
  // discard. Tools see `extra.sessionId === sessionHeader` because the
  // protocol layer reads it off `transport.sessionId`.
  if (sessionHeader) {
    if (!isValidClientSessionId(sessionHeader)) {
      return mcpJsonError(400, { error: "invalid Mcp-Session-Id" });
    }
    const ctx: ToolContext = {
      mcpServerId: resolved.id,
      mcpServerSlug: slug,
      publicBaseUrl: loadConfig().PUBLIC_BASE_URL,
    };
    const mcpServer = await createMcpServerInstance({ mcpServerId: resolved.id, ctx });
    const transport = new WebStandardStreamableHTTPServerTransport({
      // Stateless: no `initialize` enforcement, no session lifecycle. Per
      // the SDK, a stateless transport handles exactly one request — we
      // create a fresh one per reconstituted request and discard.
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    // Pre-bind so `extra.sessionId` propagates the client's id into tool
    // callbacks (protocol.js reads `transport.sessionId` directly).
    transport.sessionId = sessionHeader;
    await mcpServer.connect(transport);
    logger.info(
      { slug, sid: sessionHeader, mode: "stateless-reconstitute" },
      "mcp session reconstituted (cold)",
    );
    return withMcpCors(
      await transport.handleRequest(request, parsedBody !== undefined ? { parsedBody } : undefined),
    );
  }

  // No session header at all — must be `initialize`. Anything else is an
  // outright protocol error.
  if (!isInitializeRequest(parsedBody)) {
    return mcpJsonError(400, {
      error:
        "no Mcp-Session-Id header and request is not `initialize`; call initialize first to obtain a session id",
    });
  }

  // Initialize → spin a new hot session backed by SESSIONS.
  const ctx: ToolContext = {
    mcpServerId: resolved.id,
    mcpServerSlug: slug,
    publicBaseUrl: loadConfig().PUBLIC_BASE_URL,
  };
  const mcpServer = await createMcpServerInstance({ mcpServerId: resolved.id, ctx });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: () => crypto.randomUUID(),
    enableJsonResponse: true,
    onsessioninitialized: (sid) => {
      SESSIONS.set(sid, {
        mcpServerId: resolved.id,
        server: mcpServer,
        transport,
        lastActive: Date.now(),
      });
      logger.info({ slug, sid, total: SESSIONS.size }, "mcp session opened");
    },
    onsessionclosed: (sid) => {
      SESSIONS.delete(sid);
      logger.info({ slug, sid, total: SESSIONS.size }, "mcp session closed");
    },
  });
  await mcpServer.connect(transport);
  return withMcpCors(await transport.handleRequest(request, { parsedBody }));
}

/**
 * Validate a client-supplied `Mcp-Session-Id` before we let it shape tool
 * behavior. The header is opaque to the protocol but lands in S3 storage
 * keys, log lines, and tool responses — bound the length and shape.
 */
function isValidClientSessionId(value: string): boolean {
  if (value.length === 0 || value.length > 200) return false;
  // Printable ASCII only — no control chars, no path/quote characters that
  // could trip downstream loggers, storage-key formatters, or JSON callers.
  return /^[A-Za-z0-9._\-:]+$/.test(value);
}

export { handle as GET, handle as POST, handle as DELETE };
