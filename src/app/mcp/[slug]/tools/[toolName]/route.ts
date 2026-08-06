/**
 * REST tool invocation for an MCP server's OpenAPI projection. `POST` with a
 * JSON body matching the tool's input schema runs the tool through the same
 * in-process MCP path as the wire and returns the result as Markdown text.
 *
 * Auth + projection gating mirror `/mcp/{slug}`, and the call itself is
 * `serveToolCall` — shared with the runtime sibling at
 * `/mcp/runtime/{channelRef}/tools/{toolName}` (see
 * `src/lib/mcp/rest-projection.ts`).
 */
import { mcpOptionsResponse } from "@/lib/mcp/cors";
import { resolveRestProjection, serveToolCall } from "@/lib/mcp/rest-projection";

export const dynamic = "force-dynamic";

export function OPTIONS(): Response {
  return mcpOptionsResponse();
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ slug: string; toolName: string }> },
): Promise<Response> {
  const { slug, toolName } = await params;
  const resolution = await resolveRestProjection(slug, request);
  if (!resolution.ok) return resolution.response;
  return serveToolCall(resolution.ctx, request, toolName);
}
