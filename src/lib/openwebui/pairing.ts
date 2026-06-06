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
import {
  DEFAULT_ASSISTANT_MODEL_ID,
  defaultAssistantName,
  defaultAssistantSystemPrompt,
  defaultBannerContent,
  defaultPromptRecipes,
  defaultSuggestionPrompts,
  LADAN_BANNER_ID,
  resolveOrgContext,
  type OrgLanguage,
} from "./defaults";
import { removePromptsByCommand, upsertPrompts } from "./prompts";
import { provisionAssistant } from "./assistant";
import { clearKnowledgeBanner, setKnowledgeBanner } from "./banner";
import type { OwuiPairingConfig } from "./pairing-types";

/** OpenWebUI fetches `${url}/${path}` for the spec — Ladan serves it here. */
const TOOL_SERVER_PATH = "openapi.json";

/** OpenWebUI config flag that forwards the caller identity headers to tool servers. */
const FORWARD_HEADERS_KEY = "ENABLE_FORWARD_USER_INFO_HEADERS";

export type PairConnectionInput = {
  exposedServerIds: string[];
  /** Install Ladan's curated knowledge slash-commands (default true). */
  provisionPrompts?: boolean;
  /** Create a turnkey Knowledge Assistant preset bound to this base model. Omit to skip. */
  assistantBaseModelId?: string;
  /** Show an admin banner announcing the connected knowledge base (default false). */
  provisionBanner?: boolean;
  /** Override the banner text (Markdown); defaults to a generated announcement. */
  bannerText?: string;
  /** Override the content language for provisioned prompts/assistant/banner. */
  language?: OrgLanguage;
};

export type PairConnectionResult = {
  connectionId: string;
  callbackApiKeyId: string;
  /** True when an existing key was reused (no fresh mint); see the idempotency note. */
  keyReused: boolean;
  toolServerUrls: string[];
  bridgeToolId: string;
  /** True if the forward-headers config flag was written (effect may need an OWUI restart). */
  forwardHeadersSet: boolean;
  /** Slash-commands installed into OpenWebUI's Prompts (empty if skipped/failed). */
  providedPromptCommands: string[];
  /** Tool-server URLs OpenWebUI could not reach (usually a localhost PUBLIC_BASE_URL). */
  unreachableToolServers: string[];
  /** Id of the turnkey Knowledge Assistant preset created, if requested. */
  assistantModelId?: string;
  /** True if an assistant was requested (base model chosen) but couldn't be created. */
  assistantFailed: boolean;
  /** Id of the announcement banner set, if requested. */
  bannerId?: string;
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

  // c2. Ask OpenWebUI to verify it can actually reach each registered server —
  // a localhost/unreachable PUBLIC_BASE_URL silently yields a tool server that
  // never loads. Surfaced to the operator so a pairing isn't a false success.
  const unreachableToolServers = await verifyExposedToolServers(client, merged, exposed);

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

  // g. Best-effort: install Ladan's curated knowledge slash-commands (default on),
  // reconciling against any previously-installed set so a language change doesn't
  // orphan the old commands.
  const org = await resolveOrgContext();
  const language: OrgLanguage = input.language ?? org.language;
  const providedPromptCommands = await tryProvisionPrompts(
    client,
    input.provisionPrompts !== false,
    language,
    conn.owuiConfig?.providedPromptCommands,
  );

  // h. Best-effort: create the turnkey Knowledge Assistant preset, if a base
  // model was chosen. Idempotent on the (reused) model id.
  const assistant = await tryProvisionAssistant(
    client,
    input.assistantBaseModelId,
    language,
    org.organizationName,
    conn.owuiConfig?.assistantModelId,
  );
  const assistantModelId = assistant.id;

  // i. Best-effort: set/clear the announcement banner.
  const banner = await tryProvisionBanner(
    client,
    input.provisionBanner === true,
    input.bannerText,
    language,
    org.organizationName,
    { id: conn.owuiConfig?.bannerId, text: conn.owuiConfig?.bannerText },
  );

  // j. Persist the pairing state.
  const toolServerUrls = exposed.map((s) => mcpEndpointFor(s.slug));
  const owuiConfig: OwuiPairingConfig = {
    toolServerUrls,
    bridgeToolId: LADAN_FILE_BRIDGE_TOOL_ID,
    forwardHeadersSet,
    providedPromptCommands,
    assistantModelId,
    bannerId: banner.id,
    bannerText: banner.text,
    unreachableToolServers,
  };
  await persistPairingState(connectionId, { callbackApiKeyId: key.apiKeyId, owuiConfig });

  return {
    connectionId,
    callbackApiKeyId: key.apiKeyId,
    keyReused: key.reused,
    toolServerUrls,
    bridgeToolId: LADAN_FILE_BRIDGE_TOOL_ID,
    forwardHeadersSet,
    providedPromptCommands,
    assistantModelId,
    assistantFailed: assistant.failed,
    bannerId: banner.id,
    unreachableToolServers,
    notice: PAIR_NOTICE,
  };
}

/**
 * Ask OpenWebUI to verify each registered Ladan tool server. Returns the URLs
 * OpenWebUI could NOT reach (a localhost/unreachable PUBLIC_BASE_URL is the usual
 * cause). Indeterminate results (older OpenWebUI without the verify endpoint, or
 * a transient error) are treated as reachable so we don't cry wolf. Best-effort.
 */
async function verifyExposedToolServers(
  client: OpenWebUiClient,
  merged: OpenWebUiToolServer[],
  exposed: ExposedServer[],
): Promise<string[]> {
  const desiredUrls = new Set(exposed.map((s) => mcpEndpointFor(s.slug)));
  const entries = merged.filter((e) => desiredUrls.has(e.url));
  try {
    const results = await Promise.all(
      entries.map(async (e) => ({ url: e.url, ok: await client.verifyToolServer(e) })),
    );
    return results.filter((r) => r.ok === false).map((r) => r.url);
  } catch {
    return [];
  }
}

type BannerState = { id?: string; text?: string };

/**
 * Set or clear Ladan's announcement banner. When enabled, writes the banner —
 * preferring an explicit override, else the previously-stored text, else a
 * generated announcement in the org language — and returns its id + the text
 * written (so the manage UI can prefill it and a re-save without an override
 * doesn't clobber a custom message). When disabled, removes any prior banner.
 * Best-effort: returns the prior state on failure.
 */
async function tryProvisionBanner(
  client: OpenWebUiClient,
  enabled: boolean,
  bannerText: string | undefined,
  language: OrgLanguage,
  organizationName: string,
  prior: BannerState,
): Promise<BannerState> {
  try {
    if (!enabled) {
      if (prior.id) await clearKnowledgeBanner(client, prior.id);
      return {};
    }
    const content =
      bannerText?.trim() || prior.text || defaultBannerContent(language, organizationName);
    await setKnowledgeBanner(client, { id: LADAN_BANNER_ID, content });
    return { id: LADAN_BANNER_ID, text: content };
  } catch {
    return prior;
  }
}

type AssistantState = { id?: string; failed: boolean };

/**
 * Create/update the turnkey Knowledge Assistant preset when a base model is
 * chosen, reusing the previously-provisioned model id so a re-pair updates in
 * place. Best-effort but NOT silent: on failure it keeps the prior id and flags
 * `failed` so the caller can warn the operator (rather than report a false win).
 */
async function tryProvisionAssistant(
  client: OpenWebUiClient,
  baseModelId: string | undefined,
  language: OrgLanguage,
  organizationName: string,
  prior: string | undefined,
): Promise<AssistantState> {
  if (!baseModelId) return { id: prior, failed: false };
  try {
    const id = await provisionAssistant(client, {
      modelId: prior ?? DEFAULT_ASSISTANT_MODEL_ID,
      baseModelId,
      name: defaultAssistantName(language, organizationName),
      systemPrompt: defaultAssistantSystemPrompt(language, organizationName),
      suggestionPrompts: defaultSuggestionPrompts(language),
    });
    return { id, failed: false };
  } catch {
    return { id: prior, failed: true };
  }
}

/**
 * Install (upsert) the curated knowledge slash-commands, removing any
 * previously-installed commands that are no longer desired (e.g. after a
 * language switch). Best-effort: a failure returns the prior set so the recorded
 * teardown list stays accurate. Returns the commands now installed.
 */
async function tryProvisionPrompts(
  client: OpenWebUiClient,
  enabled: boolean,
  language: OrgLanguage,
  prior: string[] | undefined,
): Promise<string[]> {
  try {
    const desired = enabled ? defaultPromptRecipes(language) : [];
    const desiredCommands = new Set(desired.map((r) => r.command));
    const orphaned = (prior ?? []).filter((c) => !desiredCommands.has(c));
    if (orphaned.length > 0) await removePromptsByCommand(client, orphaned);
    return enabled ? await upsertPrompts(client, desired) : [];
  } catch {
    return prior ?? [];
  }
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

export type UpdateProvisioningInput = {
  /** Desired state of the curated knowledge slash-commands. */
  provisionPrompts: boolean;
  /** Desired state of the turnkey Knowledge Assistant preset. */
  assistantEnabled: boolean;
  /** Base model to (re)create the assistant on. Required to enable from scratch; ignored when disabling. */
  assistantBaseModelId?: string;
  /** Desired state of the announcement banner. */
  provisionBanner: boolean;
  /** Override the banner text (Markdown). */
  bannerText?: string;
  /** Override the content language. */
  language?: OrgLanguage;
};

export type UpdateProvisioningResult = {
  connectionId: string;
  providedPromptCommands: string[];
  assistantModelId?: string;
  /** True if the assistant was enabled with a base model but couldn't be created. */
  assistantFailed: boolean;
  bannerId?: string;
};

/**
 * Reconcile the optional extras (prompts / assistant / banner) on an
 * already-paired connection, leaving the callback key, tool servers, and bridge
 * untouched. Backs the post-pairing "manage extras" surface. Each extra is
 * best-effort and reconciled to its desired state:
 *  - prompts: install the curated set when on, remove the recorded set when off.
 *  - assistant: (re)create on the given base model when on; delete the recorded
 *    preset when off; keep as-is when on without a new base model.
 *  - banner: set when on, clear when off.
 */
export async function updateProvisioning(
  connectionId: string,
  input: UpdateProvisioningInput,
): Promise<UpdateProvisioningResult> {
  const conn = await getConnectionPublic(connectionId);
  if (!conn) throw new Error(`openwebui_connection ${connectionId} not found`);
  if (!conn.owuiConfig || !conn.callbackApiKeyId) {
    throw new Error(`openwebui_connection ${connectionId} is not paired`);
  }
  const secret = await loadConnectionSecret(connectionId);
  if (!secret) throw new Error(`openwebui_connection ${connectionId} not found`);

  const client = createOpenWebUiClient(secret);
  const org = await resolveOrgContext();
  const language: OrgLanguage = input.language ?? org.language;

  const providedPromptCommands = await tryProvisionPrompts(
    client,
    input.provisionPrompts,
    language,
    conn.owuiConfig.providedPromptCommands,
  );

  let assistantModelId: string | undefined;
  let assistantFailed = false;
  if (!input.assistantEnabled) {
    const prior = conn.owuiConfig.assistantModelId;
    if (prior) {
      try {
        await client.deleteModel(prior);
      } catch {
        // best-effort — leave the recorded id cleared regardless
      }
    }
    assistantModelId = undefined;
  } else {
    const assistant = await tryProvisionAssistant(
      client,
      input.assistantBaseModelId,
      language,
      org.organizationName,
      conn.owuiConfig.assistantModelId,
    );
    assistantModelId = assistant.id;
    assistantFailed = assistant.failed;
  }

  const banner = await tryProvisionBanner(
    client,
    input.provisionBanner,
    input.bannerText,
    language,
    org.organizationName,
    { id: conn.owuiConfig.bannerId, text: conn.owuiConfig.bannerText },
  );

  const owuiConfig: OwuiPairingConfig = {
    ...conn.owuiConfig,
    providedPromptCommands,
    assistantModelId,
    bannerId: banner.id,
    bannerText: banner.text,
  };
  await persistPairingState(connectionId, {
    callbackApiKeyId: conn.callbackApiKeyId,
    owuiConfig,
  });

  return {
    connectionId,
    providedPromptCommands,
    assistantModelId,
    assistantFailed,
    bannerId: banner.id,
  };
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

  // Remove only the slash-commands Ladan installed (recorded on pair).
  const promptCommands = conn.owuiConfig?.providedPromptCommands ?? [];
  if (promptCommands.length > 0) {
    try {
      await removePromptsByCommand(client, promptCommands);
    } catch {
      // best-effort — a leftover prompt must not block key revocation
    }
  }

  // Delete only the assistant preset Ladan created (recorded on pair).
  const assistantModelId = conn.owuiConfig?.assistantModelId;
  if (assistantModelId) {
    try {
      await client.deleteModel(assistantModelId);
    } catch {
      // best-effort — a leftover preset must not block key revocation
    }
  }

  // Remove only the banner Ladan set (recorded on pair).
  const bannerId = conn.owuiConfig?.bannerId;
  if (bannerId) {
    try {
      await clearKnowledgeBanner(client, bannerId);
    } catch {
      // best-effort — a leftover banner must not block key revocation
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
