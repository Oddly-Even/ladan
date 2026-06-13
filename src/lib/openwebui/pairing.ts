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
  setApiKeyGrouping,
  setApiKeyScope,
} from "@/lib/auth/api-keys";
import { loadConfig } from "@/lib/config";
import { mcpEndpointFor } from "@/lib/mcp/mcp-servers";
import { IMPLICIT_CAPABILITIES } from "@/lib/mcp/tools/capabilities";
import { derivePairingScope } from "@/lib/mcp/pairing-scope";
import {
  clearPairingState,
  getConnectionPublic,
  loadConnectionSecret,
  persistPairingState,
  type OpenWebUiConnectionPublic,
} from "./connection";
import { createOpenWebUiClient, type OpenWebUiClient, type OpenWebUiToolServer } from "./client";
import { LADAN_FILE_BRIDGE_TOOL, LADAN_FILE_BRIDGE_TOOL_ID } from "./bridge-source.generated";
import { DEFAULT_ASSISTANT_MODEL_ID, LADAN_BANNER_ID, type PromptRecipe } from "./defaults";
import { resolveOpenWebUiContent, type EffectiveOpenWebUiContent } from "./content";
import { recipesForOpenWebUi } from "./recipe-projection";
import { loadRecipeOverrides } from "@/lib/recipes/store";
import { effectiveToolKindsForApiKey } from "@/lib/mcp/effective-tools";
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
  /** Show the announcement banner (text/type come from the deployment content config). */
  provisionBanner?: boolean;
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
  /**
   * Whether file upload is exposed to OpenWebUI. Gated on the file-bridge being
   * present: without it OpenWebUI can't feed a chat-attached file to Ladan's
   * file-workbench tools, so the callback key is scoped to drop the
   * `file_workbench` capability + API access when the bridge push failed.
   */
  fileUploadEnabled: boolean;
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

  const key = await resolveCallbackKey(conn);

  // c. Register one OpenAPI tool server per exposed MCP server, idempotently.
  const existing = await client.getToolServers();
  const merged = reconcileToolServers(existing, exposed, key.cleartext);
  await client.setToolServers(merged);

  // c2. Ask OpenWebUI to verify it can actually reach each registered server —
  // a localhost/unreachable PUBLIC_BASE_URL silently yields a tool server that
  // never loads. Surfaced to the operator so a pairing isn't a false success.
  const unreachableToolServers = await verifyExposedToolServers(client, merged, exposed);

  // d. Push the bridge tool (create, or update if it already exists). Best-effort:
  // the bridge is what lets OpenWebUI feed a chat-attached file to Ladan's
  // file-workbench tools, so file upload is gated on it (step f2). A failed push
  // disables file upload rather than failing the whole pairing.
  let bridgePresent = true;
  try {
    const existingTool = await client.getTool(LADAN_FILE_BRIDGE_TOOL_ID);
    if (existingTool) {
      await client.updateTool(LADAN_FILE_BRIDGE_TOOL_ID, LADAN_FILE_BRIDGE_TOOL);
    } else {
      await client.createTool(LADAN_FILE_BRIDGE_TOOL);
    }
  } catch {
    bridgePresent = false;
  }

  // e. Set the bridge valves — only on a fresh mint, and only if the bridge is
  // present. OpenWebUI's valves update rebuilds the whole Valves model from the
  // posted fields (unset → defaults), so a partial write on reuse would wipe
  // `ladan_api_key` back to "". Since the cleartext is unrecoverable on reuse, we
  // leave the already-installed valves intact; a base-url change requires a
  // rotation (unpair → pair). A valve write that fails leaves the bridge unable
  // to reach Ladan, so treat that as bridge-not-functional too.
  if (bridgePresent && key.cleartext) {
    try {
      await client.setToolValves(LADAN_FILE_BRIDGE_TOOL_ID, {
        ladan_base_url: loadConfig().PUBLIC_BASE_URL,
        ladan_api_key: key.cleartext,
        owui_files_base_url: conn.baseUrl,
        mode: "auto",
      });
    } catch {
      bridgePresent = false;
    }
  }

  // f2. Reconcile the callback key's full scope every pair:
  //   - surfaces — the `rest` surface (the `/api/uploads` staging endpoint) is
  //     gated on the bridge being present; without it OpenWebUI can't feed a
  //     chat-attached file to Ladan's file-workbench tools.
  //   - collection ceiling — derived from the exposed endpoints, so the key
  //     reaches exactly the knowledge they serve (re-derived on re-pair).
  //   - capabilities — `file_workbench` is dropped without the bridge; an
  //     exposed openwebui-models endpoint implies its explicit-only
  //     `openwebui_admin` capability (an array scope is exhaustive, so the
  //     implicit bundles are then listed too).
  const scope = await derivePairingScope(input.exposedServerIds);
  // `audio` drops alongside `file_workbench`: without the bridge there is no
  // upload path, so the audio tools could never see a file.
  const baseCapabilities = bridgePresent
    ? IMPLICIT_CAPABILITIES
    : IMPLICIT_CAPABILITIES.filter((c) => c !== "file_workbench" && c !== "audio");
  await setApiKeyScope(key.apiKeyId, {
    surfaces: bridgePresent ? ["mcp", "rest"] : ["mcp"],
    collectionIds: scope.collectionIds ?? [],
    capabilities:
      scope.explicitCapabilities.length > 0
        ? [...baseCapabilities, ...scope.explicitCapabilities]
        : bridgePresent
          ? null
          : [...baseCapabilities],
  });

  // f. Best-effort: enable forwarded user-info headers. Export → merge the flag →
  // import the full config back (so nothing else is dropped). Never fatal.
  const forwardHeadersSet = await trySetForwardHeaders(client, conn.owuiConfig?.forwardHeadersSet);

  // The effective curated content (operator overrides ?? coded defaults).
  const content = await resolveOpenWebUiContent();

  // g. Best-effort: install Ladan's curated knowledge slash-commands (default on),
  // gated to the recipes whose tools THIS pairing's callback key exposes, and
  // reconciling against any previously-installed set so a content/tool change
  // doesn't orphan old commands. Same neutral recipe catalog Eneo gets as MCP
  // prompts, projected to OpenWebUI presets.
  const recipes = recipesForOpenWebUi(
    content.language,
    await loadRecipeOverrides(),
    await effectiveToolKindsForApiKey(key.apiKeyId),
  );
  const providedPromptCommands = await tryProvisionPrompts(
    client,
    input.provisionPrompts !== false,
    recipes,
    conn.owuiConfig?.providedPromptCommands,
  );

  // h. Best-effort: create the turnkey Knowledge Assistant preset, if a base
  // model was chosen. Idempotent on the (reused) model id.
  const assistant = await tryProvisionAssistant(
    client,
    input.assistantBaseModelId,
    content,
    conn.owuiConfig?.assistantModelId,
  );
  const assistantModelId = assistant.id;

  // i. Best-effort: set/clear the announcement banner (text/type from content).
  const bannerId = await tryProvisionBanner(
    client,
    input.provisionBanner === true,
    content,
    conn.owuiConfig?.bannerId,
  );

  // j. Persist the pairing state.
  const toolServerUrls = exposed.map((s) => mcpEndpointFor(s.slug));
  const owuiConfig: OwuiPairingConfig = {
    toolServerUrls,
    bridgeToolId: LADAN_FILE_BRIDGE_TOOL_ID,
    forwardHeadersSet,
    providedPromptCommands,
    assistantModelId,
    bannerId,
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
    bannerId,
    unreachableToolServers,
    fileUploadEnabled: bridgePresent,
    notice: PAIR_NOTICE,
  };
}

/**
 * Add ONE collection's paired knowledge endpoint to a connection's exposed set,
 * idempotently — the goal-funnel "Reach" one-click. Critically this UNIONs the
 * new endpoint with whatever is already exposed (never replaces): `pairConnection`
 * treats `exposedServerIds` as the full desired set and re-derives the callback
 * key's collection ceiling + the persisted tool-server list from it, so passing
 * only the new id would silently un-expose every other collection on this
 * connection. The optional extras (prompts/assistant/banner) are preserved at
 * their current state rather than reset.
 */
export async function exposeCollectionEndpoint(
  connectionId: string,
  endpointId: string,
): Promise<PairConnectionResult> {
  const conn = await getConnectionPublic(connectionId);
  if (!conn) throw new Error(`openwebui_connection ${connectionId} not found`);
  const current = await currentlyExposedServerIds(conn);
  const exposedServerIds = [...new Set([...current, endpointId])];
  return pairConnection(connectionId, {
    exposedServerIds,
    // Preserve the connection's current extras (default-on prompts for a
    // never-paired connection; omit assistant base model so any existing
    // assistant is kept untouched).
    provisionPrompts: conn.owuiConfig
      ? (conn.owuiConfig.providedPromptCommands?.length ?? 0) > 0
      : true,
    provisionBanner: Boolean(conn.owuiConfig?.bannerId),
  });
}

/**
 * Resolve a connection's currently-exposed MCP server ids from the persisted
 * tool-server URLs (`owuiConfig.toolServerUrls`), matched back to live servers by
 * their public endpoint. Empty for a configured-but-unpaired connection.
 */
async function currentlyExposedServerIds(conn: OpenWebUiConnectionPublic): Promise<string[]> {
  const urls = new Set(conn.owuiConfig?.toolServerUrls ?? []);
  if (urls.size === 0) return [];
  const rows = await db.select({ id: mcpServer.id, slug: mcpServer.slug }).from(mcpServer);
  return rows.filter((r) => urls.has(mcpEndpointFor(r.slug))).map((r) => r.id);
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

/**
 * Set or clear Ladan's announcement banner (text + type from the effective
 * content config). Returns the banner id when set, undefined when cleared.
 * Best-effort: returns the prior id on failure.
 */
async function tryProvisionBanner(
  client: OpenWebUiClient,
  enabled: boolean,
  content: EffectiveOpenWebUiContent,
  priorId: string | undefined,
): Promise<string | undefined> {
  try {
    if (!enabled) {
      if (priorId) await clearKnowledgeBanner(client, priorId);
      return undefined;
    }
    await setKnowledgeBanner(client, {
      id: LADAN_BANNER_ID,
      content: content.bannerContent,
      type: content.bannerType,
    });
    return LADAN_BANNER_ID;
  } catch {
    return priorId;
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
  content: EffectiveOpenWebUiContent,
  prior: string | undefined,
): Promise<AssistantState> {
  if (!baseModelId) return { id: prior, failed: false };
  try {
    const id = await provisionAssistant(client, {
      modelId: prior ?? DEFAULT_ASSISTANT_MODEL_ID,
      baseModelId,
      name: content.assistantName,
      systemPrompt: content.assistantSystemPrompt,
      suggestionPrompts: content.suggestionPrompts,
    });
    return { id, failed: false };
  } catch {
    return { id: prior, failed: true };
  }
}

/**
 * Install (upsert) the curated knowledge slash-commands, removing any
 * previously-installed commands that are no longer desired (e.g. after a content
 * edit). Best-effort: a failure returns the prior set so the recorded teardown
 * list stays accurate. Returns the commands now installed.
 */
async function tryProvisionPrompts(
  client: OpenWebUiClient,
  enabled: boolean,
  recipes: PromptRecipe[],
  prior: string[] | undefined,
): Promise<string[]> {
  try {
    const desired = enabled ? recipes : [];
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
  /** Desired state of the announcement banner (text/type from the content config). */
  provisionBanner: boolean;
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
  const content = await resolveOpenWebUiContent();

  const recipes = recipesForOpenWebUi(
    content.language,
    await loadRecipeOverrides(),
    await effectiveToolKindsForApiKey(conn.callbackApiKeyId),
  );
  const providedPromptCommands = await tryProvisionPrompts(
    client,
    input.provisionPrompts,
    recipes,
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
      content,
      conn.owuiConfig.assistantModelId,
    );
    assistantModelId = assistant.id;
    assistantFailed = assistant.failed;
  }

  const bannerId = await tryProvisionBanner(
    client,
    input.provisionBanner,
    content,
    conn.owuiConfig.bannerId,
  );

  const owuiConfig: OwuiPairingConfig = {
    ...conn.owuiConfig,
    providedPromptCommands,
    assistantModelId,
    bannerId,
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
    bannerId,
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
 * Reuse the stored callback key if it's still live, else mint a fresh one.
 * The key's full scope (surfaces, derived collection ceiling, capabilities) is
 * reconciled in step f2 of every pair, so this only handles identity +
 * grouping. On reuse the cleartext is unrecoverable, so it's left undefined —
 * callers must not rewrite the OpenWebUI-side secret.
 */
async function resolveCallbackKey(
  conn: OpenWebUiConnectionPublic,
): Promise<{ apiKeyId: string; cleartext?: string; reused: boolean }> {
  if (conn.callbackApiKeyId) {
    const existing = await loadApiKeyWithScope(conn.callbackApiKeyId);
    if (existing && !existing.revokedAt) {
      // Backfill grouping for keys minted before this feature (or relabeled).
      if (existing.origin !== "openwebui" || existing.groupLabel !== conn.label) {
        await setApiKeyGrouping(existing.id, { origin: "openwebui", groupLabel: conn.label });
      }
      return { apiKeyId: existing.id, reused: true };
    }
  }
  const minted = await createApiKey({
    name: `OpenWebUI pairing — ${conn.label}`,
    surfaces: ["mcp"],
    origin: "openwebui",
    groupLabel: conn.label,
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
