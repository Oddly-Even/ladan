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
 *
 * The runtime sibling lives at `/mcp/runtime/{channelRef}/openapi.json`.
 */
import { mcpOptionsResponse } from "@/lib/mcp/cors";
import { resolveRestProjection, serveToolServerSpec } from "@/lib/mcp/rest-projection";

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
  return serveToolServerSpec(resolution.ctx);
}
