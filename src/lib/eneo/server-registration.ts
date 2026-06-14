/**
 * Shared "register a Ladan MCP server inside Eneo" choreography, used by BOTH
 * connection-wide pairing (`pairing.ts`) and per-grant space provisioning
 * (`provision-grant.ts`). Eneo requires an MCP server to be registered at the
 * tenant **root** by an admin before it can be enabled on a space/assistant, so
 * this is the one root-level step every Eneo wiring path goes through:
 *
 *   reconcile (create/update by id-or-URL) → push bearer credential →
 *   sync tools → fail if zero → approve all.
 *
 * SEAM: this is the root-admin registration. Eneo's roadmap is to let MCP
 * servers be added directly to a space (no tenant-root step). When that lands,
 * only this module changes — its callers keep handing it `{httpUrl, name, token}`
 * and getting back an Eneo server id.
 *
 * The token is pushed on create AND update because the caller re-mints the bearer
 * each run: Eneo's create/update re-probes the remote with the supplied
 * credential, so omitting it would authenticate the probe with a now-revoked key.
 * A failed probe surfaces (4xx throws in the client; create may instead 200 with
 * `connection.success === false`, handled here).
 */
import { type EneoClient, type EneoMcpServer, type EneoMcpServerCreate } from "./client";
import { LADAN_BRAND } from "./naming";

/** Compare URLs ignoring a trailing slash (Eneo may normalize differently). */
export function normalizeEneoUrl(raw: string): string {
  return raw.replace(/\/+$/, "");
}

/** A snapshot of Eneo's current MCP server catalog, indexed for reconcile. */
export type EneoServerIndex = {
  byId: Map<string, EneoMcpServer>;
  byUrl: Map<string, EneoMcpServer>;
};

/** List Eneo's MCP server catalog once and index by id + normalized URL. */
export async function loadEneoServerIndex(client: EneoClient): Promise<EneoServerIndex> {
  const existing = await client.listMcpServers();
  return {
    byId: new Map(existing.map((s) => [s.id, s])),
    byUrl: new Map(
      existing
        .filter((s) => typeof s.http_url === "string")
        .map((s) => [normalizeEneoUrl(s.http_url as string), s]),
    ),
  };
}

export type RegisterLadanServerArgs = {
  httpUrl: string;
  name: string;
  description: string;
  /** Bearer Eneo presents back to Ladan (and authenticates the create/update probe with). */
  token: string;
  /**
   * The recorded Eneo server id from a prior run, if any — preferred over a
   * URL match so a renamed/moved server is still reused in place.
   */
  priorEneoServerId?: string;
  index: EneoServerIndex;
};

export type RegisterLadanServerResult = {
  eneoMcpServerId: string;
  /** True when this server was CREATED this call (vs an in-place update of a reused row). */
  created: boolean;
  toolsSynced: number;
};

/**
 * Converge one Ladan server's registration in Eneo to the desired state, push the
 * bearer, sync + approve its tools. Throws if the registration discovers no tools
 * (a reachable, authed-but-empty server is inert — surface it, don't report a
 * hollow success). Returns the Eneo server id + whether it was created this call.
 */
export async function registerLadanServer(
  client: EneoClient,
  args: RegisterLadanServerArgs,
): Promise<RegisterLadanServerResult> {
  const desired: EneoMcpServerCreate = {
    name: args.name,
    http_url: args.httpUrl,
    http_auth_type: "bearer",
    description: args.description
      ? `${args.description} (registered by ${LADAN_BRAND})`
      : `Registered by ${LADAN_BRAND}.`,
    http_auth_config_schema: { token: args.token },
    // Ask Eneo to forward end-user identity (X-Eneo-*) so a single Ladan bearer
    // can enforce per-user access (Eneo PR #464). Older Eneo ignores this field.
    forward_identity: true,
  };

  const existingId =
    args.priorEneoServerId && args.index.byId.has(args.priorEneoServerId)
      ? args.priorEneoServerId
      : args.index.byUrl.get(normalizeEneoUrl(args.httpUrl))?.id;

  let eneoMcpServerId: string;
  let created: boolean;
  if (existingId) {
    // Update converges the reused server (rename, refreshed token, …). A failed
    // re-probe 4xxs and throws — surfaced to the caller, server left in place.
    await client.updateMcpServer(existingId, desired);
    eneoMcpServerId = existingId;
    created = false;
  } else {
    const result = await client.createMcpServer(desired);
    if (!result.server?.id) {
      throw new Error(`Eneo create returned no server id for ${args.httpUrl}`);
    }
    if (result.connection && result.connection.success === false) {
      // Eneo created the row but the probe failed — delete it so the failed run
      // leaves nothing behind, then surface the reason.
      try {
        await client.deleteMcpServer(result.server.id);
      } catch {
        // best-effort cleanup
      }
      throw new Error(
        `Eneo could not connect to "${args.name}": ${
          result.connection.error_message ?? "connection test failed"
        }`,
      );
    }
    eneoMcpServerId = result.server.id;
    created = true;
  }

  // Push the (fresh) bearer as the stored tenant credential, then sync + approve.
  await client.setMcpServerSettings(eneoMcpServerId, { token: args.token });
  const sync = await client.syncTools(eneoMcpServerId);
  const toolsSynced = (sync.new_tools?.length ?? 0) + (sync.unchanged_count ?? 0);
  if (toolsSynced === 0) {
    throw new Error(
      `Eneo registered "${args.name}" but discovered no tools — check that ${args.httpUrl} is reachable from Eneo and the bearer is in scope.`,
    );
  }
  await client.approveAllTools(eneoMcpServerId);

  return { eneoMcpServerId, created, toolsSynced };
}

/** The Eneo tool ids of a registered server (after sync + approve) — for space/assistant enablement. */
export async function getApprovedToolIds(
  client: EneoClient,
  eneoMcpServerId: string,
): Promise<string[]> {
  const tools = await client.getMcpServerTools(eneoMcpServerId);
  return tools.map((t) => t.id).filter((id): id is string => typeof id === "string");
}
