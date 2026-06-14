/**
 * Pairing orchestration for an `eneo_connection` — the setup that registers
 * Ladan's MCP servers inside Eneo so Eneo assistants can call them. Today an
 * operator would do this by hand in Eneo (register a remote MCP server, paste a
 * bearer token, sync + approve its tools). `pairConnection` derives all of it
 * from the stored service connection.
 *
 * Eneo speaks native MCP over Streamable HTTP, so — unlike OpenWebUI — there is
 * no OpenAPI tool-server, bridge tool, or valve dance. The four Eneo calls per
 * exposed Ladan server are: register (`POST /mcp-servers/`), enable + credential
 * (`POST /mcp-servers/settings/{id}/` with `env_vars.token`), sync
 * (`/tools/sync/`), and approve (`/tools/review/approve-all/`).
 *
 * Credential model: the bearer Eneo presents to Ladan is a Ladan `api_key`
 * whose collection ceiling (and any explicit-only capabilities) is **derived
 * from the exposed servers** at pair time (`derivePairingScope`), so the key
 * reaches exactly the knowledge those endpoints serve — re-derived on every
 * re-pair. Ladan never stores api_key cleartext (only a hash), and Eneo never
 * hands a stored credential back — so a re-pair *re-mints* the callback key
 * and re-pushes it to every Eneo server's settings. This keeps every Eneo
 * registration's token valid without trying to recover an unrecoverable
 * secret. The prior key is revoked first.
 *
 * Keeps the command (`src/lib/commands/eneo.ts`) thin: this module owns the
 * Eneo-side choreography; the command owns authz + audit.
 */
import { inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { mcpServer } from "@/lib/db/schema";
import { createApiKey, revokeApiKey } from "@/lib/auth/api-keys";
import { mcpEndpointFor } from "@/lib/mcp/mcp-servers";
import { derivePairingScope } from "@/lib/mcp/pairing-scope";
import { IMPLICIT_CAPABILITIES } from "@/lib/mcp/tools/capabilities";
import {
  clearPairingState,
  getConnectionPublic,
  loadConnectionSecret,
  persistPairingState,
} from "./connection";
import { createEneoClient } from "./client";
import { defaultEneoServerName } from "./naming";
import { loadEneoServerIndex, registerLadanServer } from "./server-registration";
import type { EneoExposedServer, EneoPairingConfig } from "./pairing-types";

export type PairConnectionInput = {
  /**
   * Ladan MCP servers to expose into Eneo (may include the management server),
   * each with an optional operator-set Eneo name (blank/omit ⇒ default branded
   * name `Ladan · {server name}`).
   */
  servers: { serverId: string; name?: string }[];
};

export type PairConnectionResult = {
  connectionId: string;
  callbackApiKeyId: string;
  /** Per exposed server: the id Eneo assigned + how many tools it synced. */
  registered: { slug: string; eneoMcpServerId: string; toolsSynced: number }[];
  /**
   * Always present: Eneo must be able to reach Ladan's PUBLIC_BASE_URL to sync
   * tools, and the operator still has to attach each registered server to their
   * Eneo assistant(s). The UI surfaces this rather than claiming full success.
   */
  notice: string;
};

const PAIR_NOTICE =
  "Eneo must be able to reach Ladan's PUBLIC_BASE_URL to sync tools. After pairing, " +
  "attach each registered MCP server to your Eneo assistant(s) in Eneo — Ladan registers " +
  "and approves the servers but does not wire them into assistants.";

type ExposedServer = { id: string; slug: string; name: string; description: string };

/**
 * Pair a connection: (re-)mint the callback key, then register + enable + sync +
 * approve one Eneo MCP server per exposed Ladan server. Idempotent — reuses the
 * Eneo server row recorded last time (or matched by URL) and re-pushes a fresh
 * token; drops Eneo servers no longer in the exposed set.
 */
export async function pairConnection(
  connectionId: string,
  input: PairConnectionInput,
): Promise<PairConnectionResult> {
  const conn = await getConnectionPublic(connectionId);
  if (!conn) throw new Error(`eneo_connection ${connectionId} not found`);
  const secret = await loadConnectionSecret(connectionId);
  if (!secret) throw new Error(`eneo_connection ${connectionId} not found`);

  const serverIds = input.servers.map((s) => s.serverId);
  const exposed = await loadExposedServers(serverIds);
  const client = createEneoClient(secret);

  // Operator-set Eneo name per server (blank ⇒ default branded name).
  const nameOverride = new Map(input.servers.map((s) => [s.serverId, s.name?.trim()]));
  const eneoNameFor = (s: ExposedServer): string =>
    nameOverride.get(s.id) || defaultEneoServerName(s.name);

  // Fresh callback key every pair (see file header). Revoke the prior one first.
  if (conn.callbackApiKeyId) await revokeApiKey(conn.callbackApiKeyId);
  const scope = await derivePairingScope(serverIds);
  const key = await createApiKey({
    name: `Eneo pairing — ${conn.label}`,
    surfaces: ["mcp"],
    collectionIds: scope.collectionIds,
    // An exposed control plane (management) implies its explicit-only
    // capability; the implicit retrieval bundles must then be listed too
    // (an array scope is exhaustive).
    capabilities:
      scope.explicitCapabilities.length > 0
        ? [...IMPLICIT_CAPABILITIES, ...scope.explicitCapabilities]
        : undefined,
    origin: "eneo",
    groupLabel: conn.label,
  });

  // Match desired servers to any already-registered in Eneo, by recorded id
  // (preferred) then by http_url — so a re-pair updates in place.
  const priorBySlug = new Map((conn.eneoConfig?.exposed ?? []).map((e) => [e.slug, e]));
  const index = await loadEneoServerIndex(client);

  const registered: PairConnectionResult["registered"] = [];
  const exposedState: EneoExposedServer[] = [];
  // Eneo servers created *this* run, for rollback if a later step fails — so a
  // failed pair leaves neither orphan Eneo servers nor a dangling callback key.
  const createdThisRun: string[] = [];

  try {
    for (const server of exposed) {
      const httpUrl = mcpEndpointFor(server.slug);
      const eneoName = eneoNameFor(server);
      // The shared root-admin registration: reconcile + push the (fresh) callback
      // key + sync + approve (throws on a reachable-but-tool-less registration).
      const {
        eneoMcpServerId: eneoId,
        created,
        toolsSynced,
      } = await registerLadanServer(client, {
        httpUrl,
        name: eneoName,
        description: server.description,
        token: key.cleartext,
        priorEneoServerId: priorBySlug.get(server.slug)?.eneoMcpServerId,
        index,
      });
      if (created) createdThisRun.push(eneoId);

      registered.push({ slug: server.slug, eneoMcpServerId: eneoId, toolsSynced });
      exposedState.push({
        ladanServerId: server.id,
        slug: server.slug,
        eneoMcpServerId: eneoId,
        name: eneoName,
      });
    }

    // Drop Eneo servers from a prior pairing that are no longer exposed.
    const keep = new Set(exposedState.map((e) => e.eneoMcpServerId));
    for (const prior of conn.eneoConfig?.exposed ?? []) {
      if (!keep.has(prior.eneoMcpServerId)) {
        try {
          await client.deleteMcpServer(prior.eneoMcpServerId);
        } catch {
          // best-effort — a leftover Eneo server must not fail the pair
        }
      }
    }

    const eneoConfig: EneoPairingConfig = { exposed: exposedState };
    await persistPairingState(connectionId, { callbackApiKeyId: key.id, eneoConfig });

    return { connectionId, callbackApiKeyId: key.id, registered, notice: PAIR_NOTICE };
  } catch (err) {
    // Roll back so a failed pair is clean: delete the Eneo servers we created
    // this run and revoke the freshly-minted callback key. Best-effort — the
    // original error is what the operator needs to see, so it's rethrown.
    for (const id of createdThisRun) {
      try {
        await client.deleteMcpServer(id);
      } catch {
        // best-effort rollback
      }
    }
    try {
      await revokeApiKey(key.id);
    } catch {
      // best-effort rollback
    }
    throw err;
  }
}

/**
 * Add ONE collection's paired knowledge endpoint to a connection's exposed set,
 * idempotently — the goal-funnel "Reach" one-click. UNIONs the new endpoint with
 * the connection's already-exposed servers (never replaces): `pairConnection`
 * re-derives the callback key's collection ceiling from the passed set and drops
 * Eneo servers no longer listed, so passing only the new id would un-register
 * every other collection on this connection. Prior servers keep their recorded
 * Eneo display names.
 */
export async function exposeCollectionEndpoint(
  connectionId: string,
  endpointId: string,
): Promise<PairConnectionResult> {
  const conn = await getConnectionPublic(connectionId);
  if (!conn) throw new Error(`eneo_connection ${connectionId} not found`);
  const servers = (conn.eneoConfig?.exposed ?? []).map((e) => ({
    serverId: e.ladanServerId,
    name: e.name,
  }));
  if (!servers.some((s) => s.serverId === endpointId)) {
    servers.push({ serverId: endpointId, name: undefined });
  }
  return pairConnection(connectionId, { servers });
}

export type UnpairConnectionResult = { connectionId: string; revokedApiKeyId: string | null };

/**
 * Tear down a pairing: delete the Eneo MCP servers we registered, revoke the
 * callback key, and clear the pairing state. Each Eneo-side delete is
 * best-effort so a partially-removed remote state still revokes the key + clears
 * our row.
 */
export async function unpairConnection(connectionId: string): Promise<UnpairConnectionResult> {
  const conn = await getConnectionPublic(connectionId);
  if (!conn) throw new Error(`eneo_connection ${connectionId} not found`);
  const secret = await loadConnectionSecret(connectionId);
  if (!secret) throw new Error(`eneo_connection ${connectionId} not found`);

  const client = createEneoClient(secret);
  for (const e of conn.eneoConfig?.exposed ?? []) {
    try {
      await client.deleteMcpServer(e.eneoMcpServerId);
    } catch {
      // best-effort — a leftover Eneo server must not block key revocation
    }
  }

  let revokedApiKeyId: string | null = null;
  if (conn.callbackApiKeyId) {
    await revokeApiKey(conn.callbackApiKeyId);
    revokedApiKeyId = conn.callbackApiKeyId;
  }
  await clearPairingState(connectionId);

  return { connectionId, revokedApiKeyId };
}

/** Load + validate the exposed MCP servers (all must exist, none oauth-mode). */
async function loadExposedServers(ids: string[]): Promise<ExposedServer[]> {
  if (ids.length === 0) throw new Error("pairing requires at least one exposed MCP server");
  const rows = await db
    .select({
      id: mcpServer.id,
      slug: mcpServer.slug,
      name: mcpServer.name,
      description: mcpServer.description,
      authMode: mcpServer.authMode,
    })
    .from(mcpServer)
    .where(inArray(mcpServer.id, ids));

  const found = new Set(rows.map((r) => r.id));
  const missing = ids.filter((id) => !found.has(id));
  if (missing.length > 0) throw new Error(`unknown MCP server id(s): ${missing.join(", ")}`);

  // Eneo authenticates to Ladan with a static bearer (the callback api_key), so
  // only api_key/none servers can be exposed; oauth servers reject a static key.
  const oauth = rows.filter((r) => r.authMode === "oauth");
  if (oauth.length > 0) {
    throw new Error(
      `cannot expose oauth-mode MCP server(s) to Eneo: ${oauth.map((r) => r.slug).join(", ")}`,
    );
  }
  return rows.map((r) => ({
    id: r.id,
    slug: r.slug,
    name: r.name,
    description: r.description ?? "",
  }));
}
