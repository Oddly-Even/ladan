/**
 * Public URLs of a service channel's derived endpoint. The one place that knows
 * the `/mcp/runtime/{channelRef}` shape, so provisioners, the operator UI, the
 * OAuth audience, and the OpenAPI document all agree byte for byte.
 *
 * Source: src/app/mcp/runtime/, docs/runtime-endpoint.md.
 */
import { loadConfig } from "@/lib/config";

/** The path segment reserved for runtime channels. No `mcp_server` may claim it. */
export const RUNTIME_SLUG = "runtime";

function base(): string {
  return loadConfig().PUBLIC_BASE_URL.replace(/\/+$/, "");
}

/** The MCP streamable-HTTP endpoint. Also the OAuth audience for an SSO channel. */
export function runtimeEndpointFor(channelRef: string): string {
  return `${base()}/mcp/${RUNTIME_SLUG}/${channelRef}`;
}

/** The OpenAPI 3.1 tool-server document (api_key channels only). */
export function runtimeOpenApiUrlFor(channelRef: string): string {
  return `${runtimeEndpointFor(channelRef)}/openapi.json`;
}

/** The RFC 9728 protected-resource metadata document (enterprise_oauth channels). */
export function runtimeResourceMetadataUrlFor(channelRef: string): string {
  return `${base()}/.well-known/oauth-protected-resource/mcp/${RUNTIME_SLUG}/${channelRef}`;
}
