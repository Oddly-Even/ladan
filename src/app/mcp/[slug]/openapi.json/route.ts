/**
 * OpenAPI 3.1 document for an MCP server's REST projection — the tool-server
 * spec OpenWebUI (or any OpenAPI tool-server host) fetches. One `mcp_server`
 * row → one doc; each REST-safe tool is a `POST /tools/{name}` operation.
 *
 * Auth + projection gating mirror `/mcp/{slug}` exactly (see
 * `src/lib/mcp/rest-projection.ts`): unknown / oauth-mode slugs 404; `api_key`
 * servers require the bearer; `none` servers are open. The tool list is
 * materialized through the same in-process MCP path the wire uses, so the spec
 * can never drift from what the tools actually accept.
 */
import { mcpOptionsResponse, withMcpCors } from "@/lib/mcp/cors";
import {
  connectRestProjectionClient,
  listProjectedTools,
  resolveRestProjection,
} from "@/lib/mcp/rest-projection";
import { buildMcpToolServerSpec, type ListedMcpTool } from "@/lib/openapi/mcp-tool-spec";
import { loadConfig } from "@/lib/config";

export const dynamic = "force-dynamic";

export function OPTIONS(): Response {
  return mcpOptionsResponse();
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const { slug } = await params;
  const resolution = await resolveRestProjection(slug, request);
  if (!resolution.ok) return resolution.response;

  const conn = await connectRestProjectionClient(resolution.ctx);
  try {
    const tools = await listProjectedTools(conn.client);
    const spec = buildMcpToolServerSpec({
      slug,
      name: resolution.ctx.server.name,
      description: resolution.ctx.server.description,
      publicBaseUrl: loadConfig().PUBLIC_BASE_URL,
      authMode: resolution.ctx.server.authMode === "none" ? "none" : "api_key",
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
