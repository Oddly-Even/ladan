/**
 * MCP streamable-HTTP endpoint per MCP server.
 *
 * Two cross-origin concerns to handle:
 *
 *   1. CORS preflight (`OPTIONS`) — the MCP Inspector and any browser-based
 *      MCP client at a different origin will preflight before sending the
 *      actual request. Without CORS headers, the browser blocks the
 *      subsequent POST with a useless "Failed to fetch" message. We
 *      respond to OPTIONS with the full preflight headers and attach the
 *      same `Access-Control-*` headers to every other response (including
 *      the 401s — otherwise the browser hides the underlying error).
 *
 *   2. Bearer auth happens HERE (not in `src/proxy.ts`), so proxy.ts's
 *      import graph stays light and HMR remains stable. The bearer-failed
 *      code path returns 401 before any server/transport setup runs, so
 *      the overhead vs. proxy-side auth is negligible (one extra DB
 *      round-trip on success, none on failure).
 */
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { resolveMcpServerByBearer } from "@/lib/mcp/mcp-servers";
import { createMcpServerInstance } from "@/lib/mcp/server";

export const dynamic = "force-dynamic";

const BEARER_PREFIX = "Bearer ";

/**
 * Wide-open CORS — the bearer token in `Authorization` is the actual auth
 * gate, and `Allow-Origin: *` is the only mode that combines cleanly with
 * arbitrary bearer-token clients (Inspector running at any port, eneo
 * deployed at any URL, etc.). If we ever need to lock this down,
 * environment-driven origin whitelisting goes here.
 */
const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS, DELETE",
  "Access-Control-Allow-Headers":
    "Authorization, Content-Type, Mcp-Session-Id, Last-Event-ID, Mcp-Protocol-Version",
  "Access-Control-Expose-Headers": "Mcp-Session-Id, Mcp-Protocol-Version",
  "Access-Control-Max-Age": "86400",
};

function withCors(response: Response): Response {
  for (const [k, v] of Object.entries(CORS_HEADERS)) {
    response.headers.set(k, v);
  }
  return response;
}

function jsonError(status: number, body: { error: string }): Response {
  return withCors(
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    }),
  );
}

export function OPTIONS(): Response {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

async function handle(
  request: Request,
  { params }: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const { slug } = await params;

  const header = request.headers.get("authorization") ?? "";
  if (!header.startsWith(BEARER_PREFIX)) {
    return jsonError(401, { error: "missing bearer" });
  }
  const token = header.slice(BEARER_PREFIX.length).trim();

  const resolved = await resolveMcpServerByBearer(slug, token);
  if (!resolved) {
    return jsonError(401, { error: "invalid bearer" });
  }

  const server = await createMcpServerInstance({ mcpServerId: resolved.id });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  return withCors(await transport.handleRequest(request));
}

export { handle as GET, handle as POST };
