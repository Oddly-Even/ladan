/**
 * MCP streamable-HTTP endpoint for a published service channel — the derived
 * surface an integration actually installs.
 *
 * A thin adapter over the shared transport shell
 * (`src/lib/mcp/streamable-http-handler.ts`), exactly like `/mcp/{slug}`. What
 * this route contributes:
 *   - `resolveRuntimeChannelForRequest`: channelRef → channel → grant → ceiling,
 *     with the bearer required to BE the channel's own grant (api_key mode) or
 *     the channel URL as the OAuth audience (enterprise_oauth mode);
 *   - `runtimeToolResolver`: tools materialized from that ceiling plus the
 *     deployment's default models, with no `mcp_server` row anywhere;
 *   - `service_channel.id` as the surface identity, which makes file-storage
 *     keys, `uploaded_file.mcp_server_id`, usage attribution, and the discovery
 *     Redis namespace real for this surface.
 *
 * Next resolves the static `runtime` segment before `[slug]`, so a configured
 * endpoint can never shadow this route. The slug-mint path also refuses to
 * hand out `runtime` (`RESERVED_ENDPOINT_SLUGS`).
 *
 * Source: docs/runtime-endpoint.md.
 */
import {
  createStreamableHttpHandler,
  mcpSurfaceOptions,
  type McpSurfaceResolution,
} from "@/lib/mcp/streamable-http-handler";
import { resolveRuntimeChannelForRequest } from "@/lib/runtime/resolve";
import { runtimeToolResolver } from "@/lib/runtime/surface";

export const dynamic = "force-dynamic";

export function OPTIONS(): Response {
  return mcpSurfaceOptions();
}

async function resolveRuntimeSurface(
  channelRef: string,
  request: Request,
): Promise<McpSurfaceResolution> {
  const resolved = await resolveRuntimeChannelForRequest(channelRef, request);
  if (!resolved.ok) {
    return {
      ok: false,
      code: resolved.code,
      message: resolved.message,
      ...(resolved.missingScopes ? { missingScopes: resolved.missingScopes } : {}),
      audience: resolved.audience,
      // A channel's PRM lives under `/mcp/runtime/{ref}`, not `/mcp/{slug}`, so
      // the shell's slug-derived fallback would point at nothing. `slug: null`
      // suppresses it; the explicit URL takes over.
      slug: null,
      resourceMetadataUrl: resolved.resourceMetadataUrl,
    };
  }
  return {
    ok: true,
    surfaceId: resolved.channelId,
    // The owning service's slug is the human handle in traces, logs, and the
    // tool scope copy — `ladan-{slug}` is the MCP server name a host displays.
    slug: resolved.serviceSlug,
    authMode: resolved.authMode,
    apiKeyId: resolved.apiKeyId,
    identity: resolved.identity,
    keyCeiling: resolved.keyCeiling,
    resolveTools: runtimeToolResolver(resolved.models),
    // No template row to read a `discoveryConfig` from: the client's `?tools=`
    // choice is the whole answer, flat by default, with no pinned tools.
    exposureFor: (requested) => ({ modes: requested ?? ["flat"], pinned: [] }),
    audit: {
      targetType: "service_channel",
      extraParams: { channelRef: resolved.channelRef, serviceSlug: resolved.serviceSlug },
    },
  };
}

const serve = createStreamableHttpHandler(resolveRuntimeSurface);

async function handle(
  request: Request,
  { params }: { params: Promise<{ channelRef: string }> },
): Promise<Response> {
  const { channelRef } = await params;
  return serve(request, channelRef);
}

export { handle as GET, handle as POST, handle as DELETE };
