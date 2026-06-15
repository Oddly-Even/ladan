/**
 * Connection-setup orchestration for an `openwebui_connection` — the
 * reverse-direction wiring that lets OpenWebUI call back into Ladan. Run once at
 * connection creation, it mints a restricted callback key, pushes the
 * file-bridge tool + its valves, and enables forwarded user-info headers, then
 * records the result so it's idempotent and an unpair can tear it down.
 *
 * It deliberately does NOT expose any MCP endpoint connection-wide: getting a
 * Ladan tool onto an OpenWebUI model is the job of per-grant provisioning
 * (`provision-grant.ts`), which registers tool servers under the grant's own
 * bearer. The bridge is a *tool* (not a tool-server), so it never collides with
 * a provisioned endpoint.
 *
 * Keeps the command (`src/lib/commands/openwebui.ts`) thin, mirroring how
 * `connection.ts` backs the connection commands — this module owns the
 * OpenWebUI-side choreography; the command owns authz + audit.
 *
 * Idempotency: the callback key's cleartext is only available at creation, so a
 * re-run *reuses* the stored key id and reconciles only structure — it never
 * rewrites the already-installed secret. A genuine secret rotation goes through
 * unpair → setup (a fresh mint).
 */
import {
  createApiKey,
  loadApiKeyWithScope,
  revokeApiKey,
  setApiKeyGrouping,
  setApiKeyScope,
} from "@/lib/auth/api-keys";
import { loadConfig } from "@/lib/config";
import { IMPLICIT_CAPABILITIES } from "@/lib/mcp/tools/capabilities";
import {
  clearPairingState,
  getConnectionPublic,
  loadConnectionSecret,
  persistPairingState,
  type OpenWebUiConnectionPublic,
} from "./connection";
import { createOpenWebUiClient, type OpenWebUiClient } from "./client";
import { LADAN_FILE_BRIDGE_TOOL, LADAN_FILE_BRIDGE_TOOL_ID } from "./bridge-source.generated";
import { LADAN_BANNER_ID, type PromptRecipe } from "./defaults";
import { resolveOpenWebUiContent, type EffectiveOpenWebUiContent } from "./content";
import { recipesForOpenWebUi } from "./recipe-projection";
import { loadRecipeOverrides } from "@/lib/recipes/store";
import { effectiveToolKindsForApiKey } from "@/lib/mcp/effective-tools";
import { removePromptsByCommand, upsertPrompts } from "./prompts";
import { clearKnowledgeBanner, setKnowledgeBanner } from "./banner";
import type { OwuiPairingConfig } from "./pairing-types";

/** OpenWebUI config flag that forwards the caller identity headers to tool servers. */
const FORWARD_HEADERS_KEY = "ENABLE_FORWARD_USER_INFO_HEADERS";

export type SetupConnectionInput = {
  /** Install Ladan's curated knowledge slash-commands (default true). */
  provisionPrompts?: boolean;
  /** Show the announcement banner (text/type come from the deployment content config). */
  provisionBanner?: boolean;
};

export type SetupConnectionResult = {
  connectionId: string;
  callbackApiKeyId: string;
  /** True when an existing key was reused (no fresh mint); see the idempotency note. */
  keyReused: boolean;
  bridgeToolId: string;
  /** True if the forward-headers config flag was written (effect may need an OWUI restart). */
  forwardHeadersSet: boolean;
  /** Slash-commands installed into OpenWebUI's Prompts (empty if skipped/failed). */
  providedPromptCommands: string[];
  /**
   * Whether file upload is exposed to OpenWebUI. Gated on the file-bridge being
   * present: without it OpenWebUI can't feed a chat-attached file to Ladan's
   * file-workbench tools, so the callback key is scoped to drop the
   * `file_workbench` capability + API access when the bridge push failed.
   */
  fileUploadEnabled: boolean;
  /** Id of the announcement banner set, if requested. */
  bannerId?: string;
  /**
   * Always present: forward-headers can't be fully verified from here (it may
   * need an OWUI restart). The UI surfaces this rather than claiming success.
   */
  notice: string;
};

const SETUP_NOTICE =
  "OpenWebUI may need a restart for forwarded user-info headers to take effect, and " +
  "PUBLIC_BASE_URL must be reachable from OpenWebUI's backend for provisioned tool servers. Verify in OpenWebUI.";

/**
 * Set up a connection's reverse-direction infrastructure: mint/reuse the
 * callback key, push the file bridge + valves, enable forward-headers, and scope
 * the callback key to exactly what the bridge needs. Idempotent — safe to re-run.
 */
export async function setupConnection(
  connectionId: string,
  input: SetupConnectionInput = {},
): Promise<SetupConnectionResult> {
  const conn = await getConnectionPublic(connectionId);
  if (!conn) throw new Error(`openwebui_connection ${connectionId} not found`);
  const secret = await loadConnectionSecret(connectionId);
  if (!secret) throw new Error(`openwebui_connection ${connectionId} not found`);

  const client = createOpenWebUiClient(secret);
  const key = await resolveCallbackKey(conn);

  // a. Push the bridge tool (create, or update if it already exists). Best-effort:
  // the bridge is what lets OpenWebUI feed a chat-attached file to Ladan's
  // file-workbench tools, so file upload is gated on it (step b). A failed push
  // disables file upload rather than failing the whole setup.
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

  // b. Set the bridge valves — only on a fresh mint, and only if the bridge is
  // present. OpenWebUI's valves update rebuilds the whole Valves model from the
  // posted fields (unset → defaults), so a partial write on reuse would wipe
  // `ladan_api_key` back to "". Since the cleartext is unrecoverable on reuse, we
  // leave the already-installed valves intact; a base-url change requires a
  // rotation (unpair → setup). A valve write that fails leaves the bridge unable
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

  // c. Scope the callback key to exactly what the bridge needs — nothing more.
  // The key is only ever used by the bridge (no connection-wide tool servers),
  // so there's no collection ceiling: file_workbench operates on uploaded files,
  // not collections. Surfaces: `rest` (the `/api/uploads` staging endpoint) +
  // `mcp` (the file-workbench tools). Without a working bridge there's no upload
  // path, so `file_workbench`/`audio` and the `rest` surface drop.
  const baseCapabilities = bridgePresent
    ? IMPLICIT_CAPABILITIES
    : IMPLICIT_CAPABILITIES.filter((c) => c !== "file_workbench" && c !== "audio");
  await setApiKeyScope(key.apiKeyId, {
    surfaces: bridgePresent ? ["mcp", "rest"] : ["mcp"],
    collectionIds: [],
    capabilities: bridgePresent ? null : [...baseCapabilities],
  });

  // d. Best-effort: enable forwarded user-info headers. Export → merge the flag →
  // import the full config back (so nothing else is dropped). Never fatal.
  const forwardHeadersSet = await trySetForwardHeaders(client, conn.owuiConfig?.forwardHeadersSet);

  // The effective curated content (operator overrides ?? coded defaults).
  const content = await resolveOpenWebUiContent();

  // e. Best-effort: install Ladan's curated knowledge slash-commands (default on),
  // gated to the recipes whose tools the callback key exposes, and reconciling
  // against any previously-installed set so a content/tool change doesn't orphan
  // old commands. Same neutral recipe catalog Eneo gets as MCP prompts.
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

  // f. Best-effort: set/clear the announcement banner (text/type from content).
  const bannerId = await tryProvisionBanner(
    client,
    input.provisionBanner === true,
    content,
    conn.owuiConfig?.bannerId,
  );

  // g. Persist the setup state.
  const owuiConfig: OwuiPairingConfig = {
    bridgeToolId: LADAN_FILE_BRIDGE_TOOL_ID,
    forwardHeadersSet,
    providedPromptCommands,
    bannerId,
  };
  await persistPairingState(connectionId, { callbackApiKeyId: key.apiKeyId, owuiConfig });

  return {
    connectionId,
    callbackApiKeyId: key.apiKeyId,
    keyReused: key.reused,
    bridgeToolId: LADAN_FILE_BRIDGE_TOOL_ID,
    forwardHeadersSet,
    providedPromptCommands,
    bannerId,
    fileUploadEnabled: bridgePresent,
    notice: SETUP_NOTICE,
  };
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
  /** Desired state of the announcement banner (text/type from the content config). */
  provisionBanner: boolean;
};

export type UpdateProvisioningResult = {
  connectionId: string;
  providedPromptCommands: string[];
  bannerId?: string;
};

/**
 * Reconcile the optional extras (prompts / banner) on an already-set-up
 * connection, leaving the callback key and bridge untouched. Backs the
 * Edit-content extras toggles. Each extra is best-effort and reconciled to its
 * desired state:
 *  - prompts: install the curated set when on, remove the recorded set when off.
 *  - banner: set when on, clear when off.
 */
export async function updateProvisioning(
  connectionId: string,
  input: UpdateProvisioningInput,
): Promise<UpdateProvisioningResult> {
  const conn = await getConnectionPublic(connectionId);
  if (!conn) throw new Error(`openwebui_connection ${connectionId} not found`);
  if (!conn.owuiConfig || !conn.callbackApiKeyId) {
    throw new Error(`openwebui_connection ${connectionId} is not set up`);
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

  const bannerId = await tryProvisionBanner(
    client,
    input.provisionBanner,
    content,
    conn.owuiConfig.bannerId,
  );

  const owuiConfig: OwuiPairingConfig = {
    ...conn.owuiConfig,
    providedPromptCommands,
    bannerId,
  };
  await persistPairingState(connectionId, {
    callbackApiKeyId: conn.callbackApiKeyId,
    owuiConfig,
  });

  return {
    connectionId,
    providedPromptCommands,
    bannerId,
  };
}

export type UnpairConnectionResult = { connectionId: string; revokedApiKeyId: string | null };

/**
 * Tear down a connection's setup: delete the bridge tool, revoke the callback
 * key, remove the installed slash-commands + banner, and clear the recorded
 * state. Each OpenWebUI-side step is best-effort so a partially-removed remote
 * state still lets us revoke the key + clear our row.
 */
export async function unpairConnection(connectionId: string): Promise<UnpairConnectionResult> {
  const conn = await getConnectionPublic(connectionId);
  if (!conn) throw new Error(`openwebui_connection ${connectionId} not found`);
  const secret = await loadConnectionSecret(connectionId);
  if (!secret) throw new Error(`openwebui_connection ${connectionId} not found`);

  const client = createOpenWebUiClient(secret);

  await client.deleteTool(conn.owuiConfig?.bridgeToolId ?? LADAN_FILE_BRIDGE_TOOL_ID);

  // Remove only the slash-commands Ladan installed (recorded at setup).
  const promptCommands = conn.owuiConfig?.providedPromptCommands ?? [];
  if (promptCommands.length > 0) {
    try {
      await removePromptsByCommand(client, promptCommands);
    } catch {
      // best-effort — a leftover prompt must not block key revocation
    }
  }

  // Remove only the banner Ladan set (recorded at setup).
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

/**
 * Reuse the stored callback key if it's still live, else mint a fresh one.
 * The key's full scope (surfaces, capabilities) is reconciled in `setupConnection`,
 * so this only handles identity + grouping. On reuse the cleartext is
 * unrecoverable, so it's left undefined — callers must not rewrite the
 * OpenWebUI-side secret.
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
    name: `OpenWebUI callback — ${conn.label}`,
    surfaces: ["mcp"],
    origin: "openwebui",
    groupLabel: conn.label,
  });
  return { apiKeyId: minted.id, cleartext: minted.cleartext, reused: false };
}
