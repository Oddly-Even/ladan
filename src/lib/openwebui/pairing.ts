/**
 * Pairing orchestration for an `openwebui_connection` — the reverse-direction
 * setup that lets OpenWebUI call back into Ladan. Today the operator does this
 * by hand (mint a key, paste the tool-server URL + key into OpenWebUI, import
 * the bridge tool, set valves). `pairConnection` derives all of it from the
 * stored admin connection: it mints a restricted callback key, registers one
 * OpenAPI tool server per exposed MCP server, and records the result so a
 * re-pair is idempotent and an unpair can tear it down.
 *
 * Keeps the command (`src/lib/commands/openwebui.ts`) thin, mirroring how
 * `connection.ts` backs the connection commands — this module owns the
 * OpenWebUI-side choreography; the command owns authz + audit.
 *
 * Idempotency: the callback key's cleartext is only available at creation, so a
 * re-pair *reuses* the stored key id and reconciles only structure — it never
 * rewrites the already-installed secret. A genuine secret rotation goes through
 * unpair → pair (a fresh mint).
 */
import { inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { mcpServer } from "@/lib/db/schema";
import {
  createApiKey,
  loadApiKeyWithScope,
  revokeApiKey,
  setApiKeyScope,
} from "@/lib/auth/api-keys";
import { loadConfig } from "@/lib/config";
import { mcpEndpointFor } from "@/lib/mcp/mcp-servers";
import {
  clearPairingState,
  getConnectionPublic,
  loadConnectionSecret,
  persistPairingState,
  type OpenWebUiConnectionPublic,
} from "./connection";
import { createOpenWebUiClient, type OpenWebUiClient, type OpenWebUiToolServer } from "./client";
import { LADAN_FILE_BRIDGE_TOOL, LADAN_FILE_BRIDGE_TOOL_ID } from "./bridge-source.generated";
import type { OwuiPairingConfig } from "./pairing-types";

/** OpenWebUI fetches `${url}/${path}` for the spec — Ladan serves it here. */
const TOOL_SERVER_PATH = "openapi.json";

/** OpenWebUI config flag that forwards the caller identity headers to tool servers. */
const FORWARD_HEADERS_KEY = "ENABLE_FORWARD_USER_INFO_HEADERS";

export type PairConnectionInput = { exposedServerIds: string[] };

export type PairConnectionResult = {
  connectionId: string;
  callbackApiKeyId: string;
  /** True when an existing key was reused (no fresh mint); see the idempotency note. */
  keyReused: boolean;
  toolServerUrls: string[];
  bridgeToolId: string;
  /** True if the forward-headers config flag was written (effect may need an OWUI restart). */
  forwardHeadersSet: boolean;
  /**
   * Always present: forward-headers + global tool-server reachability can't be
   * fully verified from here. The UI surfaces this rather than claiming success.
   */
  notice: string;
};

const PAIR_NOTICE =
  "OpenWebUI may need a restart for forwarded user-info headers to take effect, and " +
  "PUBLIC_BASE_URL must be reachable from OpenWebUI's backend for server-side tool servers. Verify in OpenWebUI.";

type ExposedServer = { id: string; slug: string; name: string; description: string };

/**
 * Pair a connection: mint/reuse the callback key + register tool servers. The
 * bridge push + valve setup land in Phase 3; this is verifiable end-to-end on
 * its own (OpenWebUI can already call Ladan's tools with the registered key).
 */
export async function pairConnection(
  connectionId: string,
  input: PairConnectionInput,
): Promise<PairConnectionResult> {
  const conn = await getConnectionPublic(connectionId);
  if (!conn) throw new Error(`openwebui_connection ${connectionId} not found`);
  const secret = await loadConnectionSecret(connectionId);
  if (!secret) throw new Error(`openwebui_connection ${connectionId} not found`);

  const exposed = await loadExposedServers(input.exposedServerIds);
  const client = createOpenWebUiClient(secret);

  const key = await resolveCallbackKey(conn, input.exposedServerIds);

  // c. Register one OpenAPI tool server per exposed MCP server, idempotently.
  const existing = await client.getToolServers();
  const merged = reconcileToolServers(existing, exposed, key.cleartext);
  await client.setToolServers(merged);

  // d. Push the bridge tool (create, or update if it already exists).
  const existingTool = await client.getTool(LADAN_FILE_BRIDGE_TOOL_ID);
  if (existingTool) {
    await client.updateTool(LADAN_FILE_BRIDGE_TOOL_ID, LADAN_FILE_BRIDGE_TOOL);
  } else {
    await client.createTool(LADAN_FILE_BRIDGE_TOOL);
  }

  // e. Set the bridge valves — only on a fresh mint. OpenWebUI's valves update
  // rebuilds the whole Valves model from the posted fields (unset → defaults),
  // so a partial write on reuse would wipe `ladan_api_key` back to "". Since the
  // cleartext is unrecoverable on reuse, we leave the already-installed valves
  // intact; a base-url change requires a rotation (unpair → pair).
  if (key.cleartext) {
    await client.setToolValves(LADAN_FILE_BRIDGE_TOOL_ID, {
      ladan_base_url: loadConfig().PUBLIC_BASE_URL,
      ladan_api_key: key.cleartext,
      owui_files_base_url: conn.baseUrl,
      mode: "auto",
    });
  }

  // f. Best-effort: enable forwarded user-info headers. Export → merge the flag →
  // import the full config back (so nothing else is dropped). Never fatal.
  const forwardHeadersSet = await trySetForwardHeaders(client, conn.owuiConfig?.forwardHeadersSet);

  // g. Persist the pairing state.
  const toolServerUrls = exposed.map((s) => mcpEndpointFor(s.slug));
  const owuiConfig: OwuiPairingConfig = {
    toolServerUrls,
    bridgeToolId: LADAN_FILE_BRIDGE_TOOL_ID,
    forwardHeadersSet,
  };
  await persistPairingState(connectionId, { callbackApiKeyId: key.apiKeyId, owuiConfig });

  return {
    connectionId,
    callbackApiKeyId: key.apiKeyId,
    keyReused: key.reused,
    toolServerUrls,
    bridgeToolId: LADAN_FILE_BRIDGE_TOOL_ID,
    forwardHeadersSet,
    notice: PAIR_NOTICE,
  };
}

/**
 * Try to set `ENABLE_FORWARD_USER_INFO_HEADERS` on OpenWebUI via export→import.
 * Best-effort: returns true if the import call succeeded (the flag may still
 * need an OpenWebUI restart to take effect), the prior value on failure.
 */
async function trySetForwardHeaders(
  client: OpenWebUiClient,
  prior: boolean | undefined,
): Promise<boolean> {
  try {
    const cfg = await client.exportConfig();
    await client.importConfig({ ...cfg, [FORWARD_HEADERS_KEY]: true });
    return true;
  } catch {
    return prior ?? false;
  }
}

export type UnpairConnectionResult = { connectionId: string; revokedApiKeyId: string | null };

/**
 * Tear down a pairing: revoke the callback key, remove the registered tool
 * servers (by URL), delete the bridge tool, and clear the pairing state. Each
 * OpenWebUI-side step is best-effort so a partially-removed remote state still
 * lets us revoke the key + clear our row.
 */
export async function unpairConnection(connectionId: string): Promise<UnpairConnectionResult> {
  const conn = await getConnectionPublic(connectionId);
  if (!conn) throw new Error(`openwebui_connection ${connectionId} not found`);
  const secret = await loadConnectionSecret(connectionId);
  if (!secret) throw new Error(`openwebui_connection ${connectionId} not found`);

  const client = createOpenWebUiClient(secret);
  const toolServerUrls = new Set(conn.owuiConfig?.toolServerUrls ?? []);

  if (toolServerUrls.size > 0) {
    const existing = await client.getToolServers();
    await client.setToolServers(existing.filter((e) => !toolServerUrls.has(e.url)));
  }
  await client.deleteTool(conn.owuiConfig?.bridgeToolId ?? LADAN_FILE_BRIDGE_TOOL_ID);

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

  // The OpenAPI tool-server surface authenticates with a static bearer; oauth
  // slugs 404 on `/mcp/{slug}/openapi.json`, so they can't be exposed this way.
  const oauth = rows.filter((r) => r.authMode === "oauth");
  if (oauth.length > 0) {
    throw new Error(
      `cannot expose oauth-mode MCP server(s) to OpenWebUI: ${oauth.map((r) => r.slug).join(", ")}`,
    );
  }
  return rows.map((r) => ({ id: r.id, slug: r.slug, name: r.name, description: r.description }));
}

/**
 * Reuse the stored callback key if it's still live (reconciling its scope to
 * the current exposed set), else mint a fresh restricted key. On reuse the
 * cleartext is unrecoverable, so it's left undefined — callers must not rewrite
 * the OpenWebUI-side secret.
 */
async function resolveCallbackKey(
  conn: OpenWebUiConnectionPublic,
  exposedServerIds: string[],
): Promise<{ apiKeyId: string; cleartext?: string; reused: boolean }> {
  if (conn.callbackApiKeyId) {
    const existing = await loadApiKeyWithScope(conn.callbackApiKeyId);
    if (existing && !existing.revokedAt) {
      const want = [...exposedServerIds].sort().join(",");
      const have = [...existing.mcpServerIds].sort().join(",");
      if (want !== have) {
        await setApiKeyScope(existing.id, {
          scopeKind: "restricted",
          mcpServerIds: exposedServerIds,
          apiAccess: existing.apiAccess,
        });
      }
      return { apiKeyId: existing.id, reused: true };
    }
  }
  const minted = await createApiKey({
    name: `OpenWebUI pairing — ${conn.label}`,
    scopeKind: "restricted",
    mcpServerIds: exposedServerIds,
  });
  return { apiKeyId: minted.id, cleartext: minted.cleartext, reused: false };
}

/**
 * Merge the desired Ladan tool-server entries into OpenWebUI's existing list,
 * matched by URL: replace ours in place (preserving unknown fields OpenWebUI
 * added), leave foreign entries untouched, append any new ones. No duplicates.
 *
 * `cleartext` is the freshly-minted key, or undefined on reuse. When undefined
 * the secret is taken from the matched entry, falling back to any other
 * Ladan-owned entry (they all carry the same callback key) — so a reuse-pair
 * reconciles structure without touching the installed secret.
 */
function reconcileToolServers(
  existing: OpenWebUiToolServer[],
  exposed: ExposedServer[],
  cleartext: string | undefined,
): OpenWebUiToolServer[] {
  const desired = new Map<string, ExposedServer>();
  for (const s of exposed) desired.set(mcpEndpointFor(s.slug), s);

  const inheritedKey = existing.find(
    (e) => desired.has(e.url) && typeof e.key === "string" && e.key.length > 0,
  )?.key as string | undefined;
  const keyFor = (existingKey: string | null) => cleartext ?? existingKey ?? inheritedKey ?? null;

  const merged: OpenWebUiToolServer[] = [];
  const seen = new Set<string>();
  for (const e of existing) {
    const server = desired.get(e.url);
    if (!server) {
      merged.push(e);
      continue;
    }
    merged.push({
      ...e,
      ...structuralEntry(server, e.url),
      key: keyFor(typeof e.key === "string" ? e.key : null),
    });
    seen.add(e.url);
  }
  for (const [url, server] of desired) {
    if (seen.has(url)) continue;
    merged.push({ ...structuralEntry(server, url), key: keyFor(null) });
  }
  return merged;
}

type StructuralEntry = {
  url: string;
  path: string;
  type: string;
  auth_type: string;
  config: Record<string, unknown>;
  info: Record<string, unknown>;
};

/** The non-secret fields of a Ladan tool-server entry. */
function structuralEntry(server: ExposedServer, url: string): StructuralEntry {
  return {
    url,
    path: TOOL_SERVER_PATH,
    type: "openapi",
    auth_type: "bearer",
    config: { enable: true, access_control: null },
    info: { name: server.name, description: server.description },
  };
}
