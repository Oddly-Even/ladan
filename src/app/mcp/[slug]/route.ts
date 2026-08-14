/**
 * MCP streamable-HTTP endpoint for a configured `mcp_server` row.
 *
 * A thin adapter over the shared transport shell
 * (`src/lib/mcp/streamable-http-handler.ts`), which owns the session map, the
 * reconstitute path, the elicitation gate, tracing, audit, and the
 * `WWW-Authenticate` mapping. All this route contributes is the slug → row
 * resolution (`resolveMcpServerForRequest`): bearer / JWT verification and the
 * grant ceiling behind it.
 *
 * The sibling surface `/mcp/runtime/{channelRef}` uses the same shell with a
 * derived resolution.
 */
import {
  createStreamableHttpHandler,
  mcpSurfaceOptions,
  type McpSurfaceResolution,
} from "@/lib/mcp/streamable-http-handler";
import { resolveMcpServerForRequest } from "@/lib/mcp/mcp-servers";

export const dynamic = "force-dynamic";

export function OPTIONS(): Response {
  return mcpSurfaceOptions();
}

async function resolveConfiguredEndpoint(
  slug: string,
  request: Request,
): Promise<McpSurfaceResolution> {
  const resolved = await resolveMcpServerForRequest(slug, request);
  if (!resolved.ok) return resolved;
  return {
    ok: true,
    surfaceId: resolved.id,
    slug: resolved.slug,
    authMode: resolved.authMode,
    apiKeyId: resolved.apiKeyId,
    identity: resolved.identity,
    keyCeiling: resolved.keyCeiling,
    // A configured endpoint materializes tools + exposure defaults from its
    // row's template; a system mount (management, grounding) carries both in
    // code — no row, no template lookup.
    ...(resolved.mount
      ? { resolveTools: resolved.mount.resolveTools, exposureFor: resolved.mount.exposureFor }
      : {}),
    audit: { targetType: "mcp_server", extraParams: { slug: resolved.slug } },
  };
}

const serve = createStreamableHttpHandler(resolveConfiguredEndpoint);

async function handle(
  request: Request,
  { params }: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const { slug } = await params;
  return serve(request, slug);
}

export { handle as GET, handle as POST, handle as DELETE };
