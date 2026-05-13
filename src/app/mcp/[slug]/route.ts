/**
 * MCP streamable-HTTP endpoint per Collection. Bearer-auth happens in
 * `src/proxy.ts` (Next.js proxy/middleware), which sets the
 * `x-collection-id` and `x-embedding-model-id` headers on success. This
 * handler trusts those headers — if proxy.ts didn't run, the headers are
 * absent and we 401.
 *
 * Per request: build a fresh McpServer (stateless), connect a fresh
 * transport, hand off the Request to the transport, return its Response.
 * No session state lives in this process.
 */
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { createMcpServer } from "@/lib/mcp/server";

export const dynamic = "force-dynamic";

async function handle(request: Request): Promise<Response> {
  const collectionId = request.headers.get("x-collection-id");
  const embeddingModelId = request.headers.get("x-embedding-model-id");
  if (!collectionId || !embeddingModelId) {
    return new Response("unauthorized", { status: 401 });
  }

  const server = createMcpServer({ collectionId, embeddingModelId });
  const transport = new WebStandardStreamableHTTPServerTransport({
    // Stateless mode — undefined generator turns session tracking off.
    sessionIdGenerator: undefined,
    // JSON-only responses; eneo's client doesn't need SSE for search_knowledge.
    enableJsonResponse: true,
  });
  await server.connect(transport);
  return transport.handleRequest(request);
}

export { handle as GET, handle as POST };
