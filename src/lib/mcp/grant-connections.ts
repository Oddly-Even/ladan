/**
 * Endpoint shapes for a grant's connectable surfaces. A published service
 * channel serves its own derived endpoint at `/mcp/runtime/{channelRef}`
 * (docs/runtime-endpoint.md) — that URL is what provisioning installs and
 * what the credential reveal hands out. The service overview builds these
 * entries from the service's channels; the management mount is synthesized
 * from the capability axis where a consumer needs it.
 */

/** Auth modes a resolved endpoint can carry (never `none` — an open endpoint needs no grant). */
export type GrantEndpointAuthMode = "api_key" | "enterprise_oauth";

/** One connectable endpoint, shaped for the Connect panel (`ConnectEndpoint`). */
export type GrantEndpoint = {
  slug: string;
  name: string;
  mcpUrl: string;
  openApiUrl: string;
  /**
   * How the endpoint authenticates callers. `api_key` endpoints take the
   * grant's bearer directly; `enterprise_oauth` channels take per-user JWTs,
   * with the grant supplying the ceiling + ABAC bindings instead of a wire
   * credential. Consumers that install a static bearer (OpenWebUI, the
   * Connect reveal) must filter to `api_key`; consumers that can broker
   * per-user tokens (Eneo SSO) also take `enterprise_oauth`.
   */
  authMode: GrantEndpointAuthMode;
};
