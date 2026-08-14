/**
 * Shared "register a Ladan MCP server inside Eneo" choreography, used by
 * per-grant space provisioning (`provision-grant.ts`). Eneo requires an MCP
 * server to be registered at the tenant **root** by an admin before it can be
 * enabled on a space/assistant, so this is the one root-level step every Eneo
 * wiring path goes through:
 *
 *   reconcile (create/update by id-or-URL, CREATE carries the declared tool
 *   catalog) → push bearer credential (static-bearer registrations only; SSO
 *   registrations store none) → converge tools (bearer reuse re-syncs +
 *   approves against the live remote; SSO servers keep their create-time
 *   catalog — Eneo's update endpoint takes no catalog and its broker-backed
 *   sync needs a signed-in user).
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
import {
  type EneoClient,
  type EneoMcpServer,
  type EneoMcpServerCreate,
  type EneoToolDeclaration,
} from "./client";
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

/**
 * A name no OTHER server in Eneo's catalog is already using.
 *
 * Eneo's MCP server names are unique tenant-wide, and its catalog mixes servers
 * from every source — so this deduplicates against foreign servers too, not
 * just Ladan's own. `exceptId` is the server being updated: it is allowed to
 * keep the name it already holds.
 *
 * The suffix is a plain ordinal rather than something derived from the
 * destination, because the destination can change under a channel while the
 * registration stays put; a name that promises to describe the target would
 * then start lying.
 */
export function uniqueServerName(
  index: EneoServerIndex,
  preferred: string,
  exceptId?: string,
): string {
  const taken = new Set(
    [...index.byId.values()]
      .filter((server) => server.id !== exceptId && typeof server.name === "string")
      .map((server) => server.name as string),
  );
  if (!taken.has(preferred)) return preferred;
  for (let n = 2; n < 1000; n += 1) {
    const candidate = `${preferred} (${n})`;
    if (!taken.has(candidate)) return candidate;
  }
  // 998 servers sharing one preferred name is not a case worth encoding a
  // fallback for; let Eneo's own 409 speak rather than invent a random name.
  return preferred;
}

/**
 * How Eneo authenticates back to this Ladan endpoint:
 *  - `bearer` — the grant's rotated cleartext, stored as Eneo's tenant
 *    credential (api_key-mode endpoints).
 *  - `sso` — no stored credential; Eneo's token broker runs the two-leg
 *    ID-JAG exchange per signed-in user (enterprise_oauth-mode endpoints),
 *    minting tokens audience-bound to `targetResource` from sessions issued
 *    by `expectedIdpIssuer`.
 */
export type RegisterLadanServerAuth =
  | { kind: "bearer"; token: string }
  | { kind: "sso"; expectedIdpIssuer: string; targetResource: string };

export type RegisterLadanServerArgs = {
  httpUrl: string;
  name: string;
  description: string;
  auth: RegisterLadanServerAuth;
  /**
   * The recorded Eneo server id from a prior run, if any — preferred over a
   * URL match so a renamed/moved server is still reused in place.
   */
  priorEneoServerId?: string;
  index: EneoServerIndex;
  /**
   * The endpoint's declared tool catalog, sent with the CREATE call so Eneo
   * persists it without probing the remote (the step that could never work
   * headlessly for SSO servers). Eneo's runtime exposes the intersection of
   * this catalog and the endpoint's live authenticated `tools/list`, so the
   * names must match the wire exactly — compute with `listWireToolCatalog`.
   */
  tools: EneoToolDeclaration[];
};

export type RegisterLadanServerResult = {
  eneoMcpServerId: string;
  /** True when this server was CREATED this call (vs an in-place update of a reused row). */
  created: boolean;
  /** Declared catalog size (create / SSO reuse) or live synced count (bearer reuse). */
  toolCount: number;
};

/**
 * Converge one Ladan server's registration in Eneo to the desired state, push
 * the bearer, and converge its tools (declared catalog at create; live re-sync
 * + approve on bearer reuse). Throws when the tool surface is empty — an
 * authed-but-toolless server is inert, so surface it instead of reporting a
 * hollow success. Returns the Eneo server id + whether it was created this call.
 */
export async function registerLadanServer(
  client: EneoClient,
  args: RegisterLadanServerArgs,
): Promise<RegisterLadanServerResult> {
  if (args.tools.length === 0) {
    throw new Error(
      `refusing to register "${args.name}" in Eneo: ${args.httpUrl} exposes no tools for this grant — widen the grant's collections/capabilities or check the endpoint's template`,
    );
  }

  // Full desired state every run so a reused row converges — including a
  // scope flip (bearer↔sso), where the losing mode's fields are cleared.
  const desired: EneoMcpServerCreate = {
    name: args.name,
    http_url: args.httpUrl,
    http_auth_type: "bearer",
    description: args.description
      ? `${args.description} (registered by ${LADAN_BRAND})`
      : `Registered by ${LADAN_BRAND}.`,
    ...(args.auth.kind === "bearer"
      ? {
          http_auth_config_schema: { token: args.auth.token },
          auth_scope: "static_bearer" as const,
          expected_idp_issuer: null,
          target_resource_or_scope: null,
        }
      : {
          auth_scope: "per_user" as const,
          exchange_protocol: "id_jag" as const,
          expected_idp_issuer: args.auth.expectedIdpIssuer,
          target_resource_or_scope: args.auth.targetResource,
        }),
  };

  const existingId =
    args.priorEneoServerId && args.index.byId.has(args.priorEneoServerId)
      ? args.priorEneoServerId
      : args.index.byUrl.get(normalizeEneoUrl(args.httpUrl))?.id;

  // Eneo enforces a UNIQUE server name (409, eneo_error_code 9017) while reuse
  // here is keyed on id-or-URL. Every channel of a service has its own runtime
  // URL, so publishing the same service to a second assistant always takes the
  // create path — with the same service-derived name, which Eneo refuses.
  //
  // Owning that collision is Ladan's job, not the operator's: they asked for a
  // second destination, not for a naming scheme. The suffix is applied to the
  // DESIRED state (not just at create) because an update sends the name too —
  // otherwise re-syncing the second channel would try to rename it onto the
  // first and 409 all over again.
  desired.name = uniqueServerName(args.index, args.name, existingId);

  let eneoMcpServerId: string;
  let created: boolean;
  let toolCount: number;
  if (existingId) {
    // Update converges the reused server (rename, refreshed token, …). A failed
    // re-probe 4xxs and throws — surfaced to the caller, server left in place.
    // The update endpoint takes no `tools` catalog, so tool convergence differs
    // per credential model below.
    await client.updateMcpServer(existingId, desired);
    eneoMcpServerId = existingId;
    created = false;

    if (args.auth.kind === "bearer") {
      // Refresh the stored tenant credential, then converge the persisted tool
      // list against the live remote — sync works headlessly here because Eneo
      // authenticates it with the stored bearer.
      await client.setMcpServerSettings(eneoMcpServerId, { token: args.auth.token });
      const sync = await client.syncTools(eneoMcpServerId);
      toolCount = (sync.new_tools?.length ?? 0) + (sync.unchanged_count ?? 0);
      if (toolCount === 0) {
        throw new Error(
          `Eneo registered "${args.name}" but discovered no tools — check that ${args.httpUrl} is reachable from Eneo and the bearer is in scope.`,
        );
      }
      await client.approveAllTools(eneoMcpServerId);
    } else {
      // SSO reuse: no headless sync exists (Eneo's broker-backed sync needs a
      // signed-in user), so the create-time declared catalog stays in force.
      // Pushing a CHANGED catalog to a reused SSO server needs Eneo-side
      // tools-on-update support (upstream follow-up); until then a scope
      // change only lands via delete + re-provision.
      toolCount = args.tools.length;
    }
  } else {
    // Single-call create: the declared catalog is persisted (and active) with
    // the row — no post-create sync or approval round-trip.
    const result = await client.createMcpServer({ ...desired, tools: args.tools });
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
    // Persist the bearer as the stored tenant credential (SSO servers have
    // none — the broker mints per user at call time).
    if (args.auth.kind === "bearer") {
      await client.setMcpServerSettings(eneoMcpServerId, { token: args.auth.token });
    }
    toolCount = args.tools.length;
  }

  return { eneoMcpServerId, created, toolCount };
}

/** The Eneo tool ids of a registered server (declared or synced) — for space/assistant enablement. */
export async function getApprovedToolIds(
  client: EneoClient,
  eneoMcpServerId: string,
): Promise<string[]> {
  const tools = await client.getMcpServerTools(eneoMcpServerId);
  return tools.map((t) => t.id).filter((id): id is string => typeof id === "string");
}
