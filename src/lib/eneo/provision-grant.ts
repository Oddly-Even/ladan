/**
 * Per-grant provisioning for Eneo — the Eneo mirror of OpenWebUI's
 * `provision-grant.ts`. It binds ONE grant (a service channel) to ONE Eneo
 * connection: it registers the channel's runtime endpoint at Eneo's tenant
 * root carrying the grant's own bearer, then enables that one registration on
 * the chosen SURFACE so a chat there can use exactly the knowledge the grant
 * reaches. Eneo's model is register-once, enable-many, so the surfaces are
 * enablements under a single registration:
 *
 *  - `space`: enable on a shared space (`PATCH /spaces/{id}`), then enable the
 *    server + its tools on an assistant in it (`POST /assistants/{id}`). The
 *    assistant update also pushes the per-grant steering prompt into a
 *    Ladan-fenced section of the assistant's system prompt (the shared
 *    `upsertLadanSection` flow OpenWebUI uses). Create-space and
 *    create-assistant need a user-owned Eneo key (Eneo's
 *    `require_user_for_creation` blocks service keys).
 *  - `personal_chat`: every user's personal assistant. Eneo exposes servers
 *    there ONLY through the tenant-wide governance policy
 *    (`PUT /admin/governance-policy/`, `mcp_restriction`), and it clears the
 *    allowlist whenever the tenant's "allow tools in the personal assistant"
 *    switch is off. Ladan never flips that switch: with it off, the server is
 *    registered and the surface recorded UNWIRED, and the channel reads
 *    `surface_disabled` until an Eneo admin turns it on (a re-sync, or the
 *    admin picking Ladan's server in Eneo, completes the wiring). Nothing is
 *    written into Eneo prompts for this surface — a static prompt could not
 *    follow the per-user toggle Eneo gives each policy-granted server.
 *
 * Credential model, per endpoint auth mode:
 *  - `api_key` endpoints: the grant IS the bearer. Ladan never stores grant
 *    cleartext, so to obtain a usable token we **rotate** the grant and install
 *    the fresh cleartext (safe — a provisioned grant is dedicated to one
 *    target; the guardrails reject grants that back anything else). Teardown
 *    rotates again.
 *  - `enterprise_oauth` channels: no credential is installed. The Eneo server
 *    is registered as SSO (`auth_scope: per_user`, ID-JAG): Eneo's broker
 *    exchanges each signed-in user's IdP session for a token minted by Ladan's
 *    embedded AS, and the channel's own grant supplies the ceiling + ABAC
 *    bindings the verified identity is narrowed against.
 *
 * Keeps the command (`src/lib/commands/provisioning.ts`) thin — it owns authz +
 * audit; this module owns the Eneo-side choreography.
 */
import { type GrantTargetMeta } from "@/lib/db/schema";
import { loadApiKeyWithScope, rotateApiKey, setApiKeyGrouping } from "@/lib/auth/api-keys";
import { idJagTrustedIssuer } from "@/lib/auth/as/idjag";
import { loadConfig } from "@/lib/config";
import { listWireToolCatalog } from "@/lib/mcp/wire-tool-catalog";
import { findChannelForGrant } from "@/lib/runtime/resolve";
import {
  listEnablements,
  removeEnablementsForChannel,
  upsertEnablement,
} from "@/lib/services/channel-enablements";
import { runtimeEndpointFor } from "@/lib/runtime/urls";
import { resolveDeploymentRuntimeModels } from "@/lib/runtime/policy";
import { runtimeToolResolver } from "@/lib/runtime/surface";
import { effectiveToolKindsForApiKey } from "@/lib/mcp/effective-tools";
import {
  buildAssistantSteeringPrompt,
  removeLadanSection,
  upsertLadanSection,
} from "@/lib/mcp/steering-prompt";
import {
  deleteBinding,
  findBindingForGrant,
  recordBinding,
  sharedToolServerUrls,
} from "@/lib/grants/target-bindings";
import { buildProvisionCanonical, fingerprintCanonical } from "@/lib/grants/provision-fingerprint";
import type { ProvisionGrantTarget } from "@/lib/schemas/provisioning";
import { getConnectionPublic, loadConnectionSecret } from "./connection";
import {
  createEneoClient,
  EneoApiError,
  type EneoClient,
  type EneoMcpRestriction,
  type EneoMcpToolSetting,
} from "./client";
import { defaultEneoServerName } from "./naming";
import { eneoSteeringHost } from "./steering-host";
import {
  getApprovedToolIds,
  loadEneoServerIndex,
  registerLadanServer,
} from "./server-registration";

/** The Eneo arm of the provision target. */
type EneoTarget = Extract<ProvisionGrantTarget, { type: "eneo" }>;

/**
 * Eneo's `PolicyScope` value for the personal assistant — the vendor ref a
 * personal-chat enablement (and a personal-chat-only binding) records.
 */
export const ENEO_PERSONAL_CHAT_REF = "personal_default_assistant";

export type ProvisionGrantToEneoResult = {
  apiKeyId: string;
  connectionId: string;
  surface: "space" | "personal_chat";
  spaceId: string | null;
  spaceCreated: boolean;
  assistantId: string | null;
  assistantCreated: boolean;
  /**
   * Personal chat only: whether Eneo's switch was on so the server actually
   * landed in the policy's allowlist. `false` ⇒ registered but not yet
   * reachable; `null` for a space surface.
   */
  personalChatWired: boolean | null;
  /** The Eneo MCP server ids registered for this grant. */
  eneoServerIds: string[];
  /** The Ladan MCP endpoint URLs registered for this grant. */
  boundToolServerUrls: string[];
  notice: string;
};

const PROVISION_NOTICE =
  "Eneo's backend must be able to reach Ladan's PUBLIC_BASE_URL to load the tools. " +
  "Open the assistant in Eneo and verify it can call the knowledge tools.";

const PERSONAL_CHAT_NOTICE =
  "Eneo's backend must be able to reach Ladan's PUBLIC_BASE_URL to load the tools. " +
  "Open the personal chat in Eneo and verify the server is listed and can be called.";

const PERSONAL_CHAT_DISABLED_NOTICE =
  'The server is registered in Eneo, but the tenant\'s "allow tools in the personal assistant" ' +
  "switch is off, so no user can reach it yet. An Eneo admin turns it on under " +
  "Personal assistant \u25b8 Configuration; then sync this channel (or pick the server there).";

/** Dedupe a list of ids preserving order. */
function uniqueIds(ids: string[]): string[] {
  return [...new Set(ids)];
}

/** Union existing tool settings with ours (ours win, enabled), keyed by tool_id. */
function mergeToolSettings(
  existing: EneoMcpToolSetting[],
  ours: EneoMcpToolSetting[],
): EneoMcpToolSetting[] {
  const byId = new Map(existing.map((t) => [t.tool_id, t]));
  for (const t of ours) byId.set(t.tool_id, t);
  return [...byId.values()];
}

/**
 * Provision a grant to an Eneo surface. Rotates the grant for a fresh bearer,
 * registers the channel's runtime endpoint at Eneo's root carrying that bearer,
 * then enables the registration on the chosen surface: a space (and optionally
 * an assistant in it), or every user's personal chat through the governance
 * policy.
 */
export async function provisionGrantToEneo(
  apiKeyId: string,
  target: EneoTarget,
): Promise<ProvisionGrantToEneoResult> {
  const conn = await getConnectionPublic(target.connectionId);
  if (!conn) throw new Error(`eneo_connection ${target.connectionId} not found`);
  const secret = await loadConnectionSecret(target.connectionId);
  if (!secret) throw new Error(`eneo_connection ${target.connectionId} not found`);

  const grant = await loadApiKeyWithScope(apiKeyId);
  if (!grant) throw new Error(`api_key ${apiKeyId} not found`);
  if (grant.revokedAt) throw new Error("cannot provision a revoked grant");
  const existingBinding = await findBindingForGrant(apiKeyId);
  // The registration is global on the Eneo instance, so provisioning the same
  // grant to ANOTHER space on the SAME connection is the enable-extension path:
  // the one registered server gets enabled on the additional surface, and the
  // reach list records it. What stays rejected is crossing connections or
  // vendors — a grant's bearer lives in exactly one destination's config.
  if (
    existingBinding &&
    !(existingBinding.targetType === "eneo" && existingBinding.connectionId === target.connectionId)
  ) {
    throw new Error(
      "this grant is already provisioned to a different connection; create a new grant for this destination",
    );
  }

  // ONE Eneo server per channel: the channel's runtime endpoint. Its surface is
  // derived from this grant's own ceiling, so however many knowledge spaces the
  // service spans, Eneo registers a single URL. A bearer channel installs the
  // grant's token; an SSO channel is registered as an Eneo SSO server (per-user
  // ID-JAG against Ladan's embedded AS) with the channel URL as the resource.
  const channel = await findChannelForGrant(apiKeyId);
  if (!channel) {
    throw new Error(
      "this grant is not a service channel, so it has no runtime endpoint to expose; publish it from its service",
    );
  }
  const runtimeUrl = runtimeEndpointFor(channel.channelRef);
  const isSso = channel.credentialMode === "enterprise_oauth";

  const trustedIssuer = idJagTrustedIssuer();
  if (isSso && !trustedIssuer) {
    throw new Error(
      "an SSO channel needs IDJAG_TRUSTED_ISSUER (or OAUTH_ISSUER) configured so Eneo knows which IdP sessions to exchange",
    );
  }

  // Collision guard: an Eneo MCP server is keyed by URL, so this grant's bearer
  // would clobber whatever key already sits at that URL. A runtime URL belongs
  // to exactly one grant, so this can only fire on a double-publish race.
  const occupied = await sharedToolServerUrls(target.connectionId, apiKeyId);
  if (occupied.has(runtimeUrl)) {
    throw new Error(
      `this channel's endpoint is already exposed on this Eneo (${runtimeUrl}); the other publication holds the installed key`,
    );
  }

  // Rotate to obtain the bearer (the grant IS the credential) — only needed
  // when a bearer will actually be installed; an SSO channel leaves the grant's
  // cleartext alone. Stamp grouping either way.
  let rotatedCleartext: string | null = null;
  if (!isSso) {
    const rotated = await rotateApiKey(apiKeyId);
    if (!rotated) throw new Error(`api_key ${apiKeyId} not found`);
    rotatedCleartext = rotated.cleartext;
  }
  await setApiKeyGrouping(apiKeyId, { origin: "eneo", groupLabel: conn.label });

  const client = createEneoClient(secret);

  // Resolve the space (existing, or create — create needs a user-owned key).
  // A personal-chat surface has no space of its own.
  const surface = target.surface;
  let spaceId: string | null = null;
  let spaceCreated = false;
  if (surface.kind === "space") {
    if (surface.space.mode === "existing") {
      spaceId = surface.space.spaceId;
    } else {
      const space = await client.createSpace(surface.space.name);
      if (!space?.id) throw new Error("Eneo create-space returned no id");
      spaceId = space.id;
      spaceCreated = true;
    }
  }

  // Register the channel's runtime endpoint at Eneo's root (re-provision reuses
  // the existing row by URL via the index). The create call declares the tool
  // catalog, computed through the same derived build the wire uses, so the
  // names match the endpoint's authenticated tools/list exactly (Eneo exposes
  // the intersection).
  const config = loadConfig();
  const index = await loadEneoServerIndex(client);
  const models = await resolveDeploymentRuntimeModels();
  const catalog = await listWireToolCatalog({
    server: { id: channel.channelId, slug: channel.serviceSlug },
    authMode: isSso ? "enterprise_oauth" : "api_key",
    apiKeyId,
    resolveTools: runtimeToolResolver(models),
  });
  const { eneoMcpServerId } = await registerLadanServer(client, {
    httpUrl: runtimeUrl,
    name: defaultEneoServerName(channel.serviceName),
    description: grant.name,
    auth: isSso
      ? {
          kind: "sso",
          expectedIdpIssuer: trustedIssuer!,
          // Mirror the wire verifier's audience rule (OAUTH_AUDIENCE override,
          // else the channel URL as the resource identifier).
          targetResource: config.OAUTH_AUDIENCE ?? runtimeUrl,
        }
      : { kind: "bearer", token: rotatedCleartext! },
    index,
    tools: catalog.map((t) => ({
      name: t.name,
      ...(t.title !== undefined ? { title: t.title } : {}),
      ...(t.description !== undefined ? { description: t.description } : {}),
      ...(t.inputSchema !== undefined ? { input_schema: t.inputSchema } : {}),
    })),
  });
  const eneoServerIds = [eneoMcpServerId];
  const targetUrls = [runtimeUrl];
  const toolIds = await getApprovedToolIds(client, eneoMcpServerId);

  let spaceName: string | undefined;
  let assistantId: string | null = null;
  let assistantName: string | undefined;
  let assistantCreated = false;
  let personalChatWired: boolean | null = null;

  if (surface.kind === "space" && spaceId) {
    // Enable our servers on the space (union with whatever it already has).
    const space = await client.getSpace(spaceId);
    // Capture the human-readable name for the grant page (targetRef is the id).
    spaceName = typeof space.name === "string" ? space.name : undefined;
    const spaceServerIds = uniqueIds([
      ...(space.mcp_servers ?? []).map((s) => s.id),
      ...eneoServerIds,
    ]);
    await client.updateSpace(spaceId, { mcp_servers: spaceServerIds.map((id) => ({ id })) });

    // Enable our servers + tools on the assistant (the chat surface), if requested.
    if (surface.assistant) {
      if (surface.assistant.mode === "existing") {
        assistantId = surface.assistant.assistantId;
      } else {
        const assistant = await client.createAssistant(spaceId, surface.assistant.name);
        if (!assistant?.id) throw new Error("Eneo create-assistant returned no id");
        assistantId = assistant.id;
        assistantCreated = true;
      }
      const assistant = await client.getAssistant(assistantId);
      assistantName = typeof assistant.name === "string" ? assistant.name : undefined;
      const assistantServerIds = uniqueIds([
        ...(assistant.mcp_servers ?? []).map((s) => s.id),
        ...eneoServerIds,
      ]);
      const mergedTools = mergeToolSettings(
        assistant.mcp_tools ?? [],
        toolIds.map((tool_id) => ({ tool_id, is_enabled: true })),
      );
      // Steer the assistant to USE the tools: add/refresh ONLY Ladan's fenced
      // section in the assistant's system prompt so any operator-authored prompt
      // around it is preserved. Eneo's `prompt.text` replaces the whole prompt, so
      // we splice into the current text.
      //
      // Unlike the copy-paste prompt, this one is written INTO an assistant Eneo
      // owns, so it gets the host descriptor built from the assistant we just
      // fetched: Eneo's own on-demand knowledge tools keep precedence, the tool
      // prefix is spelled out, and the block stops claiming the assistant's
      // identity. (`orgName` is deliberately dropped — the host owns the persona.)
      const steeringPrompt = buildAssistantSteeringPrompt({
        toolKinds: [...(await effectiveToolKindsForApiKey(apiKeyId))],
        host: eneoSteeringHost(assistant, defaultEneoServerName(channel.serviceName)),
      });
      const currentPrompt = typeof assistant.prompt?.text === "string" ? assistant.prompt.text : "";
      await client.updateAssistant(assistantId, {
        mcp_servers: assistantServerIds.map((id) => ({ id })),
        mcp_tools: mergedTools,
        prompt: { text: upsertLadanSection(currentPrompt, steeringPrompt) },
      });
    }
  } else if (surface.kind === "personal_chat") {
    personalChatWired = await enableOnPersonalChat(
      client,
      eneoMcpServerId,
      surface.enabledByDefault,
    );
  }

  // Preserve the original created-flags across a re-provision/sync: a sync binds
  // mode "existing" (so the locals are false), but teardown must still know Ladan
  // created the space/assistant. The first provision sets them; sync keeps them.
  // The binding's meta describes the surface THIS run enabled (what a re-sync
  // re-runs); the enablement rows below are the authoritative record of every
  // surface the channel is enabled on. A space run keeps a previously recorded
  // personal-chat seed so that surface's default survives; a personal-chat run
  // drops the space fields so `targetFromBinding` re-syncs the personal chat.
  const prevMeta = existingBinding?.targetMeta;
  const targetMeta: GrantTargetMeta =
    surface.kind === "space" && spaceId
      ? {
          spaceId,
          ...(spaceName ? { spaceName } : {}),
          ...(assistantId ? { assistantId } : {}),
          ...(assistantName ? { assistantName } : {}),
          eneoServerIds,
          toolIds,
          spaceCreated: spaceCreated || (prevMeta?.spaceCreated ?? false),
          assistantCreated: assistantCreated || (prevMeta?.assistantCreated ?? false),
          ...(prevMeta?.personalChat ? { personalChat: prevMeta.personalChat } : {}),
        }
      : {
          eneoServerIds,
          toolIds,
          personalChat: {
            enabledByDefault: surface.kind === "personal_chat" ? surface.enabledByDefault : true,
          },
        };
  // One canonical build feeds both the structured snapshot (drift diff) and its hash.
  const snapshot = await buildProvisionCanonical(apiKeyId, "eneo");
  await recordBinding({
    apiKeyId,
    targetType: "eneo",
    connectionId: target.connectionId,
    targetRef: spaceId ?? ENEO_PERSONAL_CHAT_REF,
    toolServerUrls: targetUrls,
    modelCreated: false,
    targetMeta,
    provisionedFingerprint: snapshot ? fingerprintCanonical(snapshot) : null,
    provisionedSnapshot: snapshot,
  });

  // The reach list: one row per surface this provisioning enabled, under the
  // channel's single registration. Upserts, so enabling a second space, an
  // assistant, or the personal chat EXTENDS the list — it never replaces
  // earlier reach. The binding's targetRef/targetMeta keep only the most recent
  // destination; the enablement rows are the authoritative record of where the
  // channel is enabled.
  if (surface.kind === "space" && spaceId) {
    await upsertEnablement({
      channelId: channel.channelId,
      kind: "space",
      targetRef: spaceId,
      name: spaceName ?? null,
      created: spaceCreated,
      wired: true,
    });
    if (assistantId) {
      await upsertEnablement({
        channelId: channel.channelId,
        kind: "assistant",
        targetRef: assistantId,
        name: assistantName ?? null,
        parentRef: spaceId,
        created: assistantCreated,
        wired: true,
      });
    }
  } else {
    await upsertEnablement({
      channelId: channel.channelId,
      kind: "personal_chat",
      targetRef: ENEO_PERSONAL_CHAT_REF,
      name: null,
      created: false,
      wired: personalChatWired === true,
    });
  }

  return {
    apiKeyId,
    connectionId: target.connectionId,
    surface: surface.kind,
    spaceId,
    spaceCreated,
    assistantId,
    assistantCreated,
    personalChatWired,
    eneoServerIds,
    boundToolServerUrls: targetUrls,
    notice:
      surface.kind === "space"
        ? PROVISION_NOTICE
        : personalChatWired
          ? PERSONAL_CHAT_NOTICE
          : PERSONAL_CHAT_DISABLED_NOTICE,
  };
}

/**
 * Splice our server into the personal-assistant policy's allowlist, or report
 * that the tenant's switch is off. The policy is read-modify-write: a PUT
 * replaces the whole `mcp_restriction` dimension and drops `capabilities` when
 * omitted, so everything but our own entry is echoed verbatim. Returns whether
 * the server is now reachable from personal chat.
 */
async function enableOnPersonalChat(
  client: EneoClient,
  eneoServerId: string,
  enabledByDefault: boolean,
): Promise<boolean> {
  const policy = await readGovernancePolicy(client);
  const restriction = policy.mcp_restriction;
  // Eneo clears the allowlist while the switch is off, so there is nothing to
  // write yet — and Ladan does not switch tenant-wide governance on.
  if (!restriction.enabled) return false;
  const servers = [
    ...restriction.servers.filter((s) => s.mcp_server_id !== eneoServerId),
    { mcp_server_id: eneoServerId, is_default_enabled: enabledByDefault },
  ];
  await client.updateGovernancePolicy({
    mcp_restriction: {
      enabled: true,
      servers,
      disabled_tool_ids: restriction.disabled_tool_ids,
      capabilities: restriction.capabilities,
    },
  });
  return true;
}

/** Read the policy, translating "no such route" into the operator-facing prerequisite. */
async function readGovernancePolicy(client: EneoClient) {
  try {
    return await client.getGovernancePolicy();
  } catch (err) {
    if (err instanceof EneoApiError && err.status === 404) {
      throw new Error(
        "this Eneo has no personal-assistant governance policy (needs Eneo 2.2, PR #417), so a service cannot be published to its personal chat",
      );
    }
    throw err;
  }
}

export type UnprovisionGrantFromEneoResult = {
  apiKeyId: string;
  found: boolean;
  /** True when the grant's bearer was rotated (invalidating the installed token). */
  rotated: boolean;
};

/**
 * Tear down a grant's Eneo provisioning: remove its servers + tools from the
 * assistant, remove its servers from the space and from the personal-assistant
 * policy, delete the root Eneo MCP servers it registered, then drop the binding. Each Eneo-side step is best-effort so a
 * partially-removed remote state still lets us clear our row, mirroring
 * `unpairConnection` / `unprovisionGrantFromModel`.
 *
 * The grant is **rotated, not revoked** — its installed bearer is invalidated
 * (so the now-removed Eneo servers can't reuse it), but the grant stays active
 * and keeps its scope, so the operator can re-provision the SAME grant again.
 * (Spaces/assistants Ladan created are left in place — they may hold operator
 * customizations; only Ladan's MCP wiring is removed.)
 */
export async function unprovisionGrantFromEneo(
  apiKeyId: string,
): Promise<UnprovisionGrantFromEneoResult> {
  const binding = await findBindingForGrant(apiKeyId);
  if (!binding) return { apiKeyId, found: false, rotated: false };
  if (binding.targetType !== "eneo") {
    throw new Error(`grant ${apiKeyId} is provisioned to a ${binding.targetType} target`);
  }

  const meta = binding.targetMeta;
  const secret = await loadConnectionSecret(binding.connectionId);
  if (secret && meta) {
    const client = createEneoClient(secret);
    const ourServers = new Set(meta.eneoServerIds);
    const ourTools = new Set(meta.toolIds ?? []);

    // Teardown walks the FULL reach list — every enabled surface, not just
    // the most recent destination the binding meta remembers. Adopted rows
    // are included on purpose: unpublish means "this channel stops existing",
    // and leaving an approved side-attachment wired to a soon-deleted
    // registration would strand a dead server entry in that space.
    const channelRow = await findChannelForGrant(apiKeyId);
    const enablements = channelRow ? await listEnablements(channelRow.channelId) : [];
    const assistantRefs = new Set(
      enablements.filter((e) => e.kind === "assistant").map((e) => e.targetRef),
    );
    const spaceRefs = new Set(
      enablements.filter((e) => e.kind === "space").map((e) => e.targetRef),
    );
    if (meta.assistantId) assistantRefs.add(meta.assistantId);
    if (meta.spaceId) spaceRefs.add(meta.spaceId);
    const onPersonalChat =
      enablements.some((e) => e.kind === "personal_chat") || meta.personalChat !== undefined;

    // Detach from the assistants first (while our servers still exist).
    for (const assistantRef of assistantRefs) {
      await detachFromAssistant(client, assistantRef, ourServers, ourTools);
    }
    // Remove our servers from the spaces.
    for (const spaceRef of spaceRefs) {
      await detachFromSpace(client, spaceRef, ourServers);
    }
    // Remove our server from the personal-assistant policy's allowlist.
    if (onPersonalChat) {
      await detachFromPersonalChat(client, ourServers, ourTools);
    }
    // Delete the root MCP servers we registered (exclusively ours — the
    // provision-time collision guard guarantees no other binding shares them).
    for (const id of meta.eneoServerIds) {
      try {
        await client.deleteMcpServer(id);
      } catch {
        // best-effort — a leftover Eneo server must not block rotation
      }
    }
  }

  // Nothing else to detach. A channel's SSO scope IS its own grant, so there is
  // no `mcp_server.grant_id` seat to release — and no reverse-parsing of URLs
  // back into slugs, which silently no-oped (fail-open) the moment a URL stopped
  // being `/mcp/{slug}`. Deleting the registered Eneo servers above is the whole
  // teardown.

  // Rotate (not revoke): invalidate the bearer we installed in Eneo while keeping
  // the grant active + scoped, so it can be re-provisioned as-is.
  const rotated = await rotateApiKey(apiKeyId);
  await deleteBinding(apiKeyId);
  // The reach list dies with the provisioning — a later re-provision records
  // its rows afresh from what it actually enables.
  const channelRow2 = await findChannelForGrant(apiKeyId);
  if (channelRow2) await removeEnablementsForChannel(channelRow2.channelId);
  return { apiKeyId, found: true, rotated: Boolean(rotated) };
}

async function detachFromAssistant(
  client: EneoClient,
  assistantId: string,
  ourServers: Set<string>,
  ourTools: Set<string>,
): Promise<void> {
  try {
    const assistant = await client.getAssistant(assistantId);
    // Strip Ladan's fenced steering section, leaving any operator prompt around it.
    // Only re-send `prompt` when our section was actually present, so teardown never
    // mints a redundant prompt version on an assistant we never steered.
    const currentPrompt = typeof assistant.prompt?.text === "string" ? assistant.prompt.text : "";
    const strippedPrompt = removeLadanSection(currentPrompt);
    await client.updateAssistant(assistantId, {
      mcp_servers: (assistant.mcp_servers ?? [])
        .filter((s) => !ourServers.has(s.id))
        .map((s) => ({ id: s.id })),
      mcp_tools: (assistant.mcp_tools ?? []).filter((t) => !ourTools.has(t.tool_id)),
      ...(strippedPrompt !== currentPrompt ? { prompt: { text: strippedPrompt } } : {}),
    });
  } catch {
    // best-effort — a leftover wiring must not block teardown
  }
}

/**
 * Drop our server (and any deny-set entries for our tools) from the
 * personal-assistant policy, echoing everything else. The tenant's switch is
 * left alone — with one exception Eneo forces: it refuses to store an enabled
 * policy that allows nothing, so when Ladan's server was the only allowed
 * thing, the dimension is switched off, which is the "nothing allowed" state
 * Eneo can represent.
 */
async function detachFromPersonalChat(
  client: EneoClient,
  ourServers: Set<string>,
  ourTools: Set<string>,
): Promise<void> {
  try {
    const restriction = (await client.getGovernancePolicy()).mcp_restriction;
    if (!restriction.enabled) return;
    const servers = restriction.servers.filter((s) => !ourServers.has(s.mcp_server_id));
    const disabledToolIds = restriction.disabled_tool_ids.filter((id) => !ourTools.has(id));
    if (
      servers.length === restriction.servers.length &&
      disabledToolIds.length === restriction.disabled_tool_ids.length
    ) {
      return;
    }
    const nothingLeft = servers.length === 0 && restriction.capabilities.length === 0;
    const next: EneoMcpRestriction = {
      enabled: !nothingLeft,
      servers,
      disabled_tool_ids: disabledToolIds,
      capabilities: restriction.capabilities,
    };
    await client.updateGovernancePolicy({ mcp_restriction: next });
  } catch {
    // best-effort — a leftover allowlist entry must not block teardown
  }
}

async function detachFromSpace(
  client: EneoClient,
  spaceId: string,
  ourServers: Set<string>,
): Promise<void> {
  try {
    const space = await client.getSpace(spaceId);
    await client.updateSpace(spaceId, {
      mcp_servers: (space.mcp_servers ?? [])
        .filter((s) => !ourServers.has(s.id))
        .map((s) => ({ id: s.id })),
    });
  } catch {
    // best-effort
  }
}
