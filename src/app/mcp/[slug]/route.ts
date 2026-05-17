/**
 * MCP streamable-HTTP endpoint per MCP server.
 *
 * Session model: protocol-native.
 *   - `sessionIdGenerator` is set, so the transport mints an
 *     `Mcp-Session-Id` on the client's `initialize` request and the SDK
 *     enforces that subsequent requests carry the same header.
 *   - We keep a module-level `SESSIONS` map keyed by session id: each
 *     entry owns an `McpServer` + `WebStandardStreamableHTTPServerTransport`
 *     pair that's reused across every request for that session. Tools
 *     read `extra.sessionId` per-call (file-workbench uses this for
 *     cross-session file isolation).
 *   - DELETE removes a session; an idle-TTL sweep evicts dead sessions
 *     so the map can't grow unbounded.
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

  // Existing session — route through the stored transport.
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

  // No existing session — the request must be `initialize`. For any other
  // method, the SDK would 400; we forward to the transport to get the
  // canonical error response.
  let parsedBody: unknown;
  try {
    parsedBody = await request.clone().json();
  } catch {
    parsedBody = undefined;
  }
  if (!isInitializeRequest(parsedBody)) {
    return mcpJsonError(400, {
      error:
        "no Mcp-Session-Id header and request is not `initialize`; call initialize first to obtain a session id",
    });
  }

  // Initialize → spin a new session.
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

export { handle as GET, handle as POST, handle as DELETE };
