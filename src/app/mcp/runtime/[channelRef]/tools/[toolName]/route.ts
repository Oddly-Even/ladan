/**
 * REST tool invocation for a service channel's OpenAPI projection. `POST` with
 * a JSON body matching the tool's input schema runs the tool through the same
 * in-process MCP path as the runtime wire and returns Markdown text.
 *
 * `api_key` channels only, same gate as the sibling `openapi.json` route. Calls
 * land in `audit_log` as `mcp.tool.call` with `target_type = "service_channel"`.
 */
import { mcpOptionsResponse } from "@/lib/mcp/cors";
import { resolveRuntimeRestProjection, serveToolCall } from "@/lib/mcp/rest-projection";

export const dynamic = "force-dynamic";

export function OPTIONS(): Response {
  return mcpOptionsResponse();
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ channelRef: string; toolName: string }> },
): Promise<Response> {
  const { channelRef, toolName } = await params;
  const resolution = await resolveRuntimeRestProjection(channelRef, request);
  if (!resolution.ok) return resolution.response;
  return serveToolCall(resolution.ctx, request, toolName);
}
