/**
 * OpenAPI 3.1 document for a service channel's REST projection — the
 * tool-server spec an OpenAPI host (OpenWebUI) fetches for a runtime endpoint.
 *
 * `api_key` channels only. An `enterprise_oauth` channel 404s here, mirroring
 * the configured-endpoint gate: a per-user SSO surface must not be reachable
 * with a static bearer, and must not confirm its own existence to one.
 */
import { mcpOptionsResponse } from "@/lib/mcp/cors";
import { resolveRuntimeRestProjection, serveToolServerSpec } from "@/lib/mcp/rest-projection";

export const dynamic = "force-dynamic";

export function OPTIONS(): Response {
  return mcpOptionsResponse();
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ channelRef: string }> },
): Promise<Response> {
  const { channelRef } = await params;
  const resolution = await resolveRuntimeRestProjection(channelRef, request);
  if (!resolution.ok) return resolution.response;
  return serveToolServerSpec(resolution.ctx);
}
