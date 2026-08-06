/**
 * Per-grant provisioning for OpenWebUI — the narrow counterpart to connection-wide
 * pairing (`pairing.ts`). Where pairing exposes a set of servers to the whole
 * connection under one callback key, this binds ONE grant to ONE model: it
 * installs the grant's own bearer on exactly the MCP endpoints the grant reaches
 * and binds those tool servers onto the chosen model preset.
 *
 * Credential model: the grant IS the bearer. Ladan never stores grant cleartext,
 * so to obtain a usable token we **rotate** the grant and install the fresh
 * cleartext (safe — a provisioned grant is dedicated to one target, so nothing
 * else holds the old token; the guardrails reject grants that back anything else).
 * Teardown rotates the grant's token (invalidating the installed bearer) but keeps
 * the grant active + scoped, so it can be re-provisioned without minting a new one.
 *
 * Keeps the command (`src/lib/commands/provisioning.ts`) thin — it owns authz +
 * audit; this module owns the OpenWebUI-side choreography, mirroring `pairing.ts`.
 */
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { completionEndpoint } from "@/lib/db/schema";
import { loadApiKeyWithScope, rotateApiKey, setApiKeyGrouping } from "@/lib/auth/api-keys";
import { findChannelForGrant } from "@/lib/runtime/resolve";
import { runtimeEndpointFor } from "@/lib/runtime/urls";
import { effectiveToolKindsForApiKey } from "@/lib/mcp/effective-tools";
import {
  buildAssistantSteeringPrompt,
  removeLadanSection,
  upsertLadanSection,
} from "@/lib/mcp/steering-prompt";
import { describeScope } from "@/lib/mcp/tools/describe-scope";
import {
  deleteBinding,
  findBindingForGrant,
  recordBinding,
  sharedToolServerUrls,
} from "@/lib/grants/target-bindings";
import { buildProvisionCanonical, fingerprintCanonical } from "@/lib/grants/provision-fingerprint";
import type { ProvisionGrantTarget } from "@/lib/schemas/provisioning";
import { getConnectionPublic, loadConnectionSecret } from "./connection";
import { resolveOpenWebUiContent } from "./content";
import { createOpenWebUiClient, type OpenWebUiModel } from "./client";
import {
  reconcileToolServers,
  verifyExposedToolServers,
  type ToolServerSpec,
} from "./tool-servers";
import { LADAN_FILE_BRIDGE_TOOL_ID } from "./bridge-source.generated";
import { LADAN_MODEL_TAG } from "./defaults";

/** The OpenWebUI arm of the provision target (the only one built today). */
type OpenWebUiTarget = Extract<ProvisionGrantTarget, { type: "openwebui" }>;

export type ProvisionGrantResult = {
  apiKeyId: string;
  connectionId: string;
  modelId: string;
  modelCreated: boolean;
  /** The Ladan MCP endpoint URLs registered for this grant + bound onto the model. */
  boundToolServerUrls: string[];
  /** Registered tool-server URLs OpenWebUI could not reach (localhost PUBLIC_BASE_URL, etc.). */
  unreachableToolServers: string[];
  notice: string;
};

const PROVISION_NOTICE =
  "PUBLIC_BASE_URL must be reachable from OpenWebUI's backend for the tool server to load. " +
  "Verify the model can call the tools in OpenWebUI.";

/** Read the current `meta.toolIds` off a preset as a string[] (empty if absent). */
function readToolIds(model: OpenWebUiModel | null): string[] {
  const ids = (model?.meta as { toolIds?: unknown } | undefined)?.toolIds;
  return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string") : [];
}

/** Read the current `params.system` (system prompt) off a preset, "" if absent. */
function readSystemPrompt(model: OpenWebUiModel | null): string {
  const sys = (model?.params as { system?: unknown } | undefined)?.system;
  return typeof sys === "string" ? sys : "";
}

/** The model id this target resolves to (the new id for create, the chosen id for existing). */
function targetModelId(target: OpenWebUiTarget): string {
  return target.model.mode === "create" ? target.model.id : target.model.modelId;
}

/**
 * Provision a grant to an OpenWebUI model. Rotates the grant for a fresh bearer,
 * registers its reachable endpoints as tool servers carrying that bearer, and
 * binds exactly those servers onto the (existing or newly created) model preset.
 */
export async function provisionGrantToModel(
  apiKeyId: string,
  target: OpenWebUiTarget,
): Promise<ProvisionGrantResult> {
  const conn = await getConnectionPublic(target.connectionId);
  if (!conn) throw new Error(`openwebui_connection ${target.connectionId} not found`);
  const secret = await loadConnectionSecret(target.connectionId);
  if (!secret) throw new Error(`openwebui_connection ${target.connectionId} not found`);

  const grant = await loadApiKeyWithScope(apiKeyId);
  if (!grant) throw new Error(`api_key ${apiKeyId} not found`);
  if (grant.revokedAt) throw new Error("cannot provision a revoked grant");
  if (grant.surfaces.includes("chat")) {
    throw new Error(
      "this grant's surfaces cannot be provisioned to a model (a chat bearer is not usable on the MCP wire); create an mcp-surface grant",
    );
  }

  // Guardrail: rotation would break any other use of the grant's bearer.
  const [endpointBacked] = await db
    .select({ id: completionEndpoint.id })
    .from(completionEndpoint)
    .where(eq(completionEndpoint.grantId, apiKeyId))
    .limit(1);
  if (endpointBacked) {
    throw new Error(
      "this grant backs a completion endpoint; provisioning would rotate its token. Create a separate grant for this model",
    );
  }
  const modelId = targetModelId(target);
  const existingBinding = await findBindingForGrant(apiKeyId);
  if (
    existingBinding &&
    !(
      existingBinding.targetType === "openwebui" &&
      existingBinding.connectionId === target.connectionId &&
      existingBinding.targetRef === modelId
    )
  ) {
    throw new Error(
      "this grant is already provisioned to a different target; create a new grant for this model",
    );
  }

  // ONE tool server per grant: the channel's runtime endpoint. Its surface is
  // derived from this grant's own ceiling, so however many knowledge spaces the
  // service spans, OpenWebUI installs a single URL with a single key. OpenWebUI
  // authenticates tool servers with a stored static key only, so an SSO channel
  // (per-user JWTs) cannot be provisioned here.
  const channel = await findChannelForGrant(apiKeyId);
  if (!channel) {
    throw new Error(
      "this grant is not a service channel, so it has no runtime endpoint to expose; publish it from its service",
    );
  }
  if (channel.credentialMode !== "api_key") {
    throw new Error(
      "this channel authenticates end users via SSO, which OpenWebUI cannot present; switch the channel to a static bearer or publish to a destination that brokers per-user tokens",
    );
  }
  const runtimeUrl = runtimeEndpointFor(channel.channelRef);
  const specs: ToolServerSpec[] = [
    { url: runtimeUrl, name: channel.serviceName, description: grant.name },
  ];
  const targetUrls = [runtimeUrl];

  // Collision guard: an OpenWebUI tool server is keyed by URL, so the grant's
  // bearer would clobber whatever key already sits at that URL — another
  // provisioned grant's key (`sharedToolServerUrls`). Reject rather than
  // silently hijack; the shared teardown contract is the mirror of this.
  const occupied = new Set([...(await sharedToolServerUrls(target.connectionId, apiKeyId))]);
  const conflicts = targetUrls.filter((u) => occupied.has(u));
  if (conflicts.length > 0) {
    // A runtime URL belongs to exactly one grant, so this can only fire on a
    // double-publish race for the same channel. Losing the race beats silently
    // clobbering the other attempt's key.
    throw new Error(
      `this channel's endpoint is already exposed on this OpenWebUI (${conflicts.join(", ")}); the other publication holds the installed key`,
    );
  }

  // Rotate to obtain the bearer (the grant IS the credential), and stamp grouping.
  const rotated = await rotateApiKey(apiKeyId);
  if (!rotated) throw new Error(`api_key ${apiKeyId} not found`);
  await setApiKeyGrouping(apiKeyId, { origin: "openwebui", groupLabel: conn.label });

  const client = createOpenWebUiClient(secret);

  // Register the tool servers carrying this grant's bearer (foreign + other-grant
  // entries preserved — guarded above against same-URL clobber).
  const existing = await client.getToolServers();
  const merged = reconcileToolServers(existing, specs, rotated.cleartext);
  await client.setToolServers(merged);
  const unreachableToolServers = await verifyExposedToolServers(client, merged, specs);

  // Bind ONLY this grant's servers onto the model (positional `server:<index>` in
  // the live list — recomputed each provision; best-effort like the assistant).
  const targetUrlSet = new Set(targetUrls);
  const boundIndexes = merged.flatMap((e, i) => (targetUrlSet.has(e.url) ? [`server:${i}`] : []));

  // Default to the existing binding's flag so a re-provision/sync of a
  // Ladan-created model keeps `modelCreated` true (teardown must still know to
  // disable rather than unbind it). The create branch sets it true outright.
  let modelCreated = existingBinding?.modelCreated ?? false;
  // The Ladan steering block — tailored to the EXACT tools this grant exposes (the
  // same text shown on the grant page + sent as the MCP `instructions`). It's wrapped
  // in begin/end markers so we add/refresh ONLY our section, never clobbering a model
  // the operator already configured.
  const content = await resolveOpenWebUiContent();
  const steeringPrompt = buildAssistantSteeringPrompt({
    toolKinds: [...(await effectiveToolKindsForApiKey(apiKeyId))],
    orgName: content.organizationName,
  });

  if (target.model.mode === "create") {
    const toolIds = [
      ...new Set([...boundIndexes, ...(target.bindBridge ? [LADAN_FILE_BRIDGE_TOOL_ID] : [])]),
    ];
    // Operator's optional base prompt + the always-present, regenerable Ladan section.
    // `params` is sent unconditionally — OpenWebUI's create handler requires it.
    const system = upsertLadanSection(target.model.systemPrompt ?? "", steeringPrompt);
    // Ground the starter chips in THIS grant's knowledge spaces — the operator-
    // authored example questions (same source as `what_i_can_help_with`) — so the
    // suggestions match what the model can actually answer. Keep the generic opener
    // as the first chip; fall back to the curated chips when a space has no examples.
    const spaces = await describeScope(grant.collectionIds ?? []);
    const grounded = spaces.flatMap((s) => s.example_questions);
    const chips =
      grounded.length > 0
        ? [
            ...new Set(
              [content.suggestionPrompts[0], ...grounded].filter((q): q is string => Boolean(q)),
            ),
          ].slice(0, 6)
        : content.suggestionPrompts;
    // Who in OpenWebUI may use the preset. `null` = public (all users), the
    // long-standing marker. `groups` grants read/use to the chosen groups while
    // leaving write empty so only the owner/admins can edit the preset.
    const access_control =
      target.model.access?.visibility === "groups"
        ? {
            read: { group_ids: target.model.access.groupIds, user_ids: [] },
            write: { group_ids: [], user_ids: [] },
          }
        : null;
    await client.createModel({
      id: target.model.id,
      name: target.model.name,
      base_model_id: target.model.baseModelId,
      params: { system },
      meta: {
        toolIds,
        suggestion_prompts: chips.map((c) => ({ content: c })),
        tags: [{ name: LADAN_MODEL_TAG }],
      },
      access_control,
    });
    modelCreated = true;
  } else {
    // Binding to an operator's EXISTING model: add/refresh only the marked Ladan
    // section in its system prompt — the rest of their prompt (and their chips) is
    // left untouched. Re-provisioning replaces just our section.
    const current = await client.getModel(modelId).catch(() => null);
    const toolIds = [
      ...new Set([
        ...readToolIds(current),
        ...boundIndexes,
        ...(target.bindBridge ? [LADAN_FILE_BRIDGE_TOOL_ID] : []),
      ]),
    ];
    const system = upsertLadanSection(readSystemPrompt(current), steeringPrompt);
    await client.updateModel(modelId, {
      params: { system },
      meta: { toolIds, tags: [{ name: LADAN_MODEL_TAG }] },
    });
  }

  // Capture the canonical once: store the structured snapshot (for the drift
  // "what changed" diff) and its hash (the cheap drift key) from one build.
  const snapshot = await buildProvisionCanonical(apiKeyId, "openwebui");
  await recordBinding({
    apiKeyId,
    targetType: "openwebui",
    connectionId: target.connectionId,
    targetRef: modelId,
    toolServerUrls: targetUrls,
    modelCreated,
    provisionedFingerprint: snapshot ? fingerprintCanonical(snapshot) : null,
    provisionedSnapshot: snapshot,
  });

  return {
    apiKeyId,
    connectionId: target.connectionId,
    modelId,
    modelCreated,
    boundToolServerUrls: targetUrls,
    unreachableToolServers,
    notice: PROVISION_NOTICE,
  };
}

export type UnprovisionGrantResult = {
  apiKeyId: string;
  found: boolean;
  /** True when the grant's bearer was rotated (invalidating the installed token). */
  rotated: boolean;
};

/**
 * Tear down a grant's provisioning: strip its `server:<index>` bindings off the
 * model, remove its tool-server entries (only those no other binding on the
 * connection still references), then drop the binding. Each OpenWebUI-side step
 * is best-effort so a partially-removed remote state still lets us clear our row,
 * mirroring `unpairConnection`.
 *
 * The grant is **rotated, not revoked** — its installed bearer is invalidated
 * (so the now-removed OpenWebUI tool server can't reuse it), but the grant stays
 * active and keeps its scope, so the operator can re-provision the SAME grant
 * to a model again without minting a fresh one. The grant's value is its scope;
 * the token is just a regenerable credential.
 */
export async function unprovisionGrantFromModel(apiKeyId: string): Promise<UnprovisionGrantResult> {
  const binding = await findBindingForGrant(apiKeyId);
  if (!binding) return { apiKeyId, found: false, rotated: false };
  if (binding.targetType !== "openwebui") {
    throw new Error(`grant ${apiKeyId} is provisioned to a ${binding.targetType} target`);
  }

  const secret = await loadConnectionSecret(binding.connectionId);
  if (secret) {
    const client = createOpenWebUiClient(secret);
    const bindingUrls = new Set(binding.toolServerUrls);

    // Strip this grant's `server:<index>` bindings off the model. For a model Ladan
    // CREATED, also DISABLE it (not delete) so it's hidden from the picker without
    // destroying any customizations the operator added in OpenWebUI. For an operator's
    // pre-existing model, additionally remove the marked Ladan section from its system
    // prompt — leaving the rest of their prompt intact — and never disable it.
    try {
      const servers = await client.getToolServers();
      const stripIndexes = new Set(
        servers.flatMap((e, i) => (bindingUrls.has(e.url) ? [`server:${i}`] : [])),
      );
      const model = await client.getModel(binding.targetRef).catch(() => null);
      if (model) {
        const kept = readToolIds(model).filter((id) => !stripIndexes.has(id));
        if (binding.modelCreated) {
          await client.updateModel(binding.targetRef, { meta: { toolIds: kept } });
          if (model.is_active !== false) {
            // Toggle active → inactive (we just confirmed it's active). Best-effort.
            await client.toggleModel(binding.targetRef).catch(() => {});
          }
        } else {
          await client.updateModel(binding.targetRef, {
            params: { system: removeLadanSection(readSystemPrompt(model)) },
            meta: { toolIds: kept },
          });
        }
      }
    } catch {
      // best-effort — a leftover binding must not block teardown
    }

    // Remove the tool-server entries this grant owns, keeping any URL another
    // binding on this connection still references (the shared ref-count contract).
    try {
      const shared = await sharedToolServerUrls(binding.connectionId, apiKeyId);
      const removable = new Set([...bindingUrls].filter((u) => !shared.has(u)));
      if (removable.size > 0) {
        const servers = await client.getToolServers();
        await client.setToolServers(servers.filter((e) => !removable.has(e.url)));
      }
    } catch {
      // best-effort
    }
  }

  // Rotate (not revoke): invalidate the bearer we installed in OpenWebUI while
  // keeping the grant active + scoped, so it can be re-provisioned as-is.
  const rotated = await rotateApiKey(apiKeyId);
  await deleteBinding(apiKeyId);
  return { apiKeyId, found: true, rotated: Boolean(rotated) };
}

export type ProvisionBindingDetail = {
  targetType: "openwebui" | "eneo";
  connectionId: string;
  connectionLabel: string;
  /** OpenWebUI instance base URL (for the "open in OpenWebUI" deep link). */
  baseUrl: string;
  modelId: string;
  /** Live model preset name from OpenWebUI; null if the preset is missing/unreachable. */
  modelName: string | null;
  /** The model's base model binding, if readable. */
  baseModelId: string | null;
  /** Whether the file-upload bridge tool is bound to the model preset. */
  fileUploadBound: boolean;
  /** True if the preset could not be read from OpenWebUI (deleted there, or unreachable). */
  modelMissing: boolean;
  /** The knowledge endpoints this grant exposes on the model, with live reachability. */
  endpoints: { slug: string; name: string; url: string; present: boolean }[];
};

/**
 * Load a live, verifiable view of a grant's provisioning: the bound model (read
 * back from OpenWebUI), whether file upload is wired, and which knowledge
 * endpoints are exposed + still present in the connection's tool-server list.
 * Returns null when the grant has no binding. Best-effort on the OpenWebUI reads
 * — a missing/unreachable preset surfaces as `modelMissing` rather than throwing,
 * so the operator can still see what Ladan recorded and act on it.
 */
export async function loadGrantBindingDetail(
  apiKeyId: string,
): Promise<ProvisionBindingDetail | null> {
  const binding = await findBindingForGrant(apiKeyId);
  if (!binding) return null;

  const conn = await getConnectionPublic(binding.connectionId);
  const secret = await loadConnectionSecret(binding.connectionId);

  // Report the URLs Ladan actually installed, verbatim. Re-deriving them from
  // slugs would silently drop the runtime endpoint, whose URL belongs to a
  // channel rather than to any `mcp_server` row.
  const channel = await findChannelForGrant(apiKeyId);
  const endpointBase = binding.toolServerUrls.map((url) => ({
    slug: channel?.serviceSlug ?? url,
    name: channel?.serviceName ?? url,
    url,
  }));

  let modelName: string | null = null;
  let baseModelId: string | null = null;
  let fileUploadBound = false;
  let modelMissing = true;
  const presentUrls = new Set<string>();

  if (secret) {
    const client = createOpenWebUiClient(secret);
    const model = await client.getModel(binding.targetRef).catch(() => null);
    if (model) {
      modelMissing = false;
      modelName = typeof model.name === "string" ? model.name : null;
      baseModelId = typeof model.base_model_id === "string" ? model.base_model_id : null;
      fileUploadBound = readToolIds(model).includes(LADAN_FILE_BRIDGE_TOOL_ID);
    }
    const toolServers = await client.getToolServers().catch(() => []);
    for (const e of toolServers) if (typeof e.url === "string") presentUrls.add(e.url);
  }

  return {
    targetType: binding.targetType,
    connectionId: binding.connectionId,
    connectionLabel: conn?.label ?? binding.connectionId,
    baseUrl: conn?.baseUrl ?? "",
    modelId: binding.targetRef,
    modelName,
    baseModelId,
    fileUploadBound,
    modelMissing,
    endpoints: endpointBase.map((e) => ({ ...e, present: presentUrls.has(e.url) })),
  };
}
