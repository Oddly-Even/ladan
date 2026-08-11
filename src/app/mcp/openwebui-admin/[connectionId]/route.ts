/**
 * MCP streamable-HTTP endpoint for the derived OpenWebUI-admin surface —
 * `/mcp/openwebui-admin/{connectionId}`. A thin adapter over the shared
 * transport shell, exactly like the runtime-channel route: the URL segment is
 * the `openwebui_connection` id and the tool surface is derived per request
 * (`src/lib/mcp/openwebui-admin.ts`). No `mcp_server` row, no template.
 *
 * Next resolves the static `openwebui-admin` segment before `[slug]`, so a
 * configured endpoint can never shadow this route; the slug-mint path also
 * refuses `openwebui-admin` (`RESERVED_ENDPOINT_SLUGS`).
 */
import { createStreamableHttpHandler, mcpSurfaceOptions } from "@/lib/mcp/streamable-http-handler";
import { resolveOpenwebuiAdminSurface } from "@/lib/mcp/openwebui-admin";

export const dynamic = "force-dynamic";

export function OPTIONS(): Response {
  return mcpSurfaceOptions();
}

const serve = createStreamableHttpHandler(resolveOpenwebuiAdminSurface);

async function handle(
  request: Request,
  { params }: { params: Promise<{ connectionId: string }> },
): Promise<Response> {
  const { connectionId } = await params;
  return serve(request, connectionId);
}

export { handle as GET, handle as POST, handle as DELETE };
