/**
 * OpenAPI 3.1 document for the OpenWebUI-admin surface's REST projection —
 * the tool-server spec the operator pastes into OpenWebUI so it can call its
 * own admin ops through Ladan (with confirm-arg gating on mutations).
 */
import { mcpOptionsResponse } from "@/lib/mcp/cors";
import { resolveOpenwebuiAdminRestProjection } from "@/lib/mcp/openwebui-admin";
import { serveToolServerSpec } from "@/lib/mcp/rest-projection";

export const dynamic = "force-dynamic";

export function OPTIONS(): Response {
  return mcpOptionsResponse();
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ connectionId: string }> },
): Promise<Response> {
  const { connectionId } = await params;
  const resolution = await resolveOpenwebuiAdminRestProjection(connectionId, request);
  if (!resolution.ok) return resolution.response;
  return serveToolServerSpec(resolution.ctx);
}
