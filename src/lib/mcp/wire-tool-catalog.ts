/**
 * Headless enumeration of an MCP endpoint's wire `tools/list` — the exact
 * catalog (names, titles, descriptions, JSON-Schema inputs) an authenticated
 * client sees at the endpoint's plain URL. Runs the real server build through
 * the in-process client (`connectInProcessMcpClient`), so names and schemas
 * cannot drift from the wire: same materialization, same exposure default,
 * same ceiling clamp — just no HTTP.
 *
 * Consumers are integrations that persist a tool list at registration time
 * (e.g. Eneo's create-with-declared-catalog), where the declared names must
 * match the surface's live authenticated `tools/list` exactly or the tools
 * silently don't appear (the runtime exposes the intersection). Works for both
 * surface families: pass `resolveTools` for a service channel's derived
 * endpoint, omit it for a configured `mcp_server` row.
 */
import { loadConfig } from "@/lib/config";
import { narrowCollectionCeilingForSubject, resolveApiKeyGrant } from "@/lib/auth/api-keys";
import type { McpCallerAccess } from "@/lib/mcp/mcp-servers";
import { connectInProcessMcpClient } from "@/lib/mcp/tools/playground-mcp-client";
import type { ToolContext } from "@/lib/mcp/templates/types";
import type { CreateMcpServerOptions } from "@/lib/mcp/server";

/** One wire tool, as `tools/list` names it (inputSchema already JSON Schema). */
export type WireToolDeclaration = {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
};

export type WireToolCatalogInput = {
  /**
   * The surface's identity: a configured endpoint's `mcp_server` row, or a
   * service channel's `service_channel.id` + service slug.
   */
  server: { id: string; slug: string };
  /** The surface's auth mode — decides how the grant scopes the list (below). */
  authMode: "api_key" | "enterprise_oauth";
  /**
   * `api_key` mode: the grant whose bearer the integration will call with.
   * `enterprise_oauth` mode: the surface's backing grant (for a runtime
   * channel, the channel's own grant).
   */
  apiKeyId: string;
  /**
   * Tool source. Omit for a configured endpoint (the `mcp_server` row's
   * template materialization); a runtime channel passes its derived resolver,
   * which is what makes the declared catalog equal that channel's live
   * `tools/list`.
   */
  resolveTools?: CreateMcpServerOptions["resolveTools"];
};

/**
 * Compute the endpoint's wire tool catalog for the given grant.
 *
 * Auth semantics mirror `resolveMcpServerForRequest` per mode:
 *  - `api_key` — machine-to-machine, no end-user subject: the grant's ceiling
 *    is ABAC-narrowed with a null subject (the unmapped-user fallback), and
 *    the capability filter applies — exactly what the bearer sees live.
 *  - `enterprise_oauth` — per-user OAuth carries no api-key caller, so the
 *    capability filter does not run; only the collection clamp applies. The
 *    catalog uses the backing grant's UN-narrowed ceiling — the broadest
 *    surface any verified identity can reach. Per-identity ABAC narrowing
 *    happens live per call, and integrations intersect their declared catalog
 *    with the live list, so declaring a subject-narrowed (or unmapped-user
 *    fallback) catalog would hide tools from better-mapped users.
 */
export async function listWireToolCatalog(
  input: WireToolCatalogInput,
): Promise<WireToolDeclaration[]> {
  const grant = await resolveApiKeyGrant(input.apiKeyId);
  if (!grant) throw new Error(`api_key ${input.apiKeyId} not found`);

  const access: McpCallerAccess =
    input.authMode === "api_key"
      ? {
          apiKeyId: input.apiKeyId,
          identity: null,
          keyCeiling: await narrowCollectionCeilingForSubject(grant, grant.ceiling, null),
        }
      : {
          apiKeyId: null,
          identity: null,
          keyCeiling: grant.ceiling,
        };

  const config = loadConfig();
  const ctx: ToolContext = {
    mcpServerId: input.server.id,
    mcpServerSlug: input.server.slug,
    publicBaseUrl: config.PUBLIC_BASE_URL,
    caller: null,
    actor: null,
    locale: config.MCP_DEFAULT_LOCALE,
  };

  const conn = await connectInProcessMcpClient({
    mcpServerId: input.server.id,
    ctx,
    access,
    // Server-default exposure: what a client at the plain endpoint URL (no
    // `?tools=`) gets — flat for knowledge templates, the discovery handshake
    // where a template opts in. A derived surface has no template, so it is
    // flat with no pins.
    exposure: null,
    ...(input.resolveTools
      ? {
          resolveTools: input.resolveTools,
          exposureSettings: { modes: ["flat" as const], pinned: [] },
        }
      : {}),
  });
  try {
    const { tools } = await conn.client.listTools();
    return tools.map((t) => ({
      name: t.name,
      ...(t.title !== undefined ? { title: t.title } : {}),
      ...(t.description !== undefined ? { description: t.description } : {}),
      ...(t.inputSchema !== undefined
        ? { inputSchema: t.inputSchema as Record<string, unknown> }
        : {}),
    }));
  } finally {
    await conn.close();
  }
}
