/**
 * REST tool invocation for the OpenWebUI-admin surface's OpenAPI projection.
 * Mutating ops require `confirm: true` in the body (the stateless-REST arm of
 * the elicitation gate). Calls land in `audit_log` with
 * `target_type = "openwebui_connection"`.
 */
import { mcpOptionsResponse } from "@/lib/mcp/cors";
import { resolveOpenwebuiAdminRestProjection } from "@/lib/mcp/openwebui-admin";
import { serveToolCall } from "@/lib/mcp/rest-projection";

export const dynamic = "force-dynamic";

export function OPTIONS(): Response {
  return mcpOptionsResponse();
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ connectionId: string; toolName: string }> },
): Promise<Response> {
  const { connectionId, toolName } = await params;
  const resolution = await resolveOpenwebuiAdminRestProjection(connectionId, request);
  if (!resolution.ok) return resolution.response;
  return serveToolCall(resolution.ctx, request, toolName);
}
