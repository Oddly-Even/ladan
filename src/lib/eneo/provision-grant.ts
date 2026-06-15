/**
 * Per-grant provisioning for Eneo — the narrow counterpart to connection-wide
 * pairing (`pairing.ts`), and the Eneo mirror of OpenWebUI's `provision-grant.ts`.
 * Where pairing exposes a set of servers to the whole connection under one
 * callback key, this binds ONE grant to ONE Eneo space (and optionally an
 * assistant in it): it registers the grant's reachable MCP endpoints at Eneo's
 * tenant root carrying the grant's own bearer, enables those servers on the
 * space, and enables their tools on the assistant — so a chat in that space can
 * use exactly the knowledge the grant reaches.
 *
 * Eneo's wiring is three steps (today): register at tenant **root** (shared
 * `server-registration.ts`), enable on the **space** (`PATCH /spaces/{id}`), then
 * enable on the **assistant** (`POST /assistants/{id}`) — the assistant update
 * also pushes the per-grant steering prompt into a Ladan-fenced section of the
 * assistant's system prompt (the same shared `upsertLadanSection` flow OpenWebUI
 * uses), so a chat in that assistant is told to use the tools, not answer from
 * memory. Create-space and
 * create-assistant need a user-owned Eneo key (Eneo's `require_user_for_creation`
 * blocks service keys); the attach-to-existing path works with the admin key
 * pairing already uses.
 *
 * Credential model: the grant IS the bearer. Ladan never stores grant cleartext,
 * so to obtain a usable token we **rotate** the grant and install the fresh
 * cleartext (safe — a provisioned grant is dedicated to one target; the
 * guardrails reject grants that back anything else). Teardown rotates again.
 *
 * Keeps the command (`src/lib/commands/provisioning.ts`) thin — it owns authz +
 * audit; this module owns the Eneo-side choreography, mirroring `pairing.ts`.
 */
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { completionEndpoint, type GrantTargetMeta } from "@/lib/db/schema";
import { loadApiKeyWithScope, rotateApiKey, setApiKeyGrouping } from "@/lib/auth/api-keys";
import { listMcpServers } from "@/lib/mcp/mcp-servers";
import { resolveGrantConnections } from "@/lib/mcp/grant-connections";
import { effectiveToolKindsForApiKey } from "@/lib/mcp/effective-tools";
import {
  buildAssistantSteeringPrompt,
  removeLadanSection,
  upsertLadanSection,
} from "@/lib/mcp/steering-prompt";
import { resolveOrgContext } from "@/lib/openwebui/defaults";
import {
  deleteBinding,
  findBindingForGrant,
  recordBinding,
  sharedToolServerUrls,
} from "@/lib/grants/target-bindings";
import { buildProvisionCanonical, fingerprintCanonical } from "@/lib/grants/provision-fingerprint";
import type { ProvisionGrantTarget } from "@/lib/schemas/provisioning";
import { getConnectionPublic, loadConnectionSecret } from "./connection";
import { createEneoClient, type EneoClient, type EneoMcpToolSetting } from "./client";
import { defaultEneoServerName } from "./naming";
import {
  getApprovedToolIds,
  loadEneoServerIndex,
  registerLadanServer,
} from "./server-registration";

/** The Eneo arm of the provision target. */
type EneoTarget = Extract<ProvisionGrantTarget, { type: "eneo" }>;

export type ProvisionGrantToSpaceResult = {
  apiKeyId: string;
  connectionId: string;
  spaceId: string;
  spaceCreated: boolean;
  assistantId: string | null;
  assistantCreated: boolean;
  /** The Eneo MCP server ids registered for this grant. */
  eneoServerIds: string[];
  /** The Ladan MCP endpoint URLs registered for this grant. */
  boundToolServerUrls: string[];
  notice: string;
};

const PROVISION_NOTICE =
  "Eneo's backend must be able to reach Ladan's PUBLIC_BASE_URL to load the tools. " +
  "Open the assistant in Eneo and verify it can call the knowledge tools.";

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
 * Provision a grant to an Eneo space. Rotates the grant for a fresh bearer,
 * registers its reachable endpoints at Eneo's root carrying that bearer, enables
 * those servers on the (existing or created) space, and enables their tools on
 * the (existing or created) assistant.
 */
export async function provisionGrantToSpace(
  apiKeyId: string,
  target: EneoTarget,
): Promise<ProvisionGrantToSpaceResult> {
  const conn = await getConnectionPublic(target.connectionId);
  if (!conn) throw new Error(`eneo_connection ${target.connectionId} not found`);
  const secret = await loadConnectionSecret(target.connectionId);
  if (!secret) throw new Error(`eneo_connection ${target.connectionId} not found`);

  const grant = await loadApiKeyWithScope(apiKeyId);
  if (!grant) throw new Error(`api_key ${apiKeyId} not found`);
  if (grant.revokedAt) throw new Error("cannot provision a revoked grant");
  if (grant.surfaces.includes("chat")) {
    throw new Error(
      "this grant's surfaces cannot be provisioned to a space (a chat bearer is not usable on the MCP wire); create an mcp-surface grant",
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
      "this grant backs a completion endpoint; provisioning would rotate its token. Create a separate grant for this space",
    );
  }

  const existingBinding = await findBindingForGrant(apiKeyId);
  const targetSpaceId = target.space.mode === "existing" ? target.space.spaceId : null;
  if (
    existingBinding &&
    !(
      existingBinding.targetType === "eneo" &&
      existingBinding.connectionId === target.connectionId &&
      // re-provisioning the same grant to the same space is allowed; create-mode
      // always mints a fresh space, so an existing binding blocks it.
      targetSpaceId !== null &&
      existingBinding.targetRef === targetSpaceId
    )
  ) {
    throw new Error(
      "this grant is already provisioned to a different target; create a new grant for this space",
    );
  }

  // Which MCP endpoints does this grant reach? Those become the Eneo servers.
  const servers = await listMcpServers();
  const { endpoints } = await resolveGrantConnections(
    { collectionIds: grant.collectionIds, capabilities: grant.capabilities },
    servers,
  );
  if (endpoints.length === 0) {
    throw new Error(
      "this grant reaches no MCP endpoint; wire its collections into an endpoint first",
    );
  }
  const byslug = new Map(servers.map((s) => [s.slug, s]));
  const targetUrls = endpoints.map((e) => e.mcpUrl);

  // Collision guard: an Eneo MCP server is keyed by URL, so the grant's bearer
  // would clobber whatever key already sits at that URL — another provisioned
  // grant's. Reject rather than hijack.
  const occupied = await sharedToolServerUrls(target.connectionId, apiKeyId);
  const conflicts = targetUrls.filter((u) => occupied.has(u));
  if (conflicts.length > 0) {
    const slugs = endpoints.filter((e) => conflicts.includes(e.mcpUrl)).map((e) => e.slug);
    throw new Error(
      `endpoint(s) already exposed on this Eneo (${slugs.join(", ")}); reuse the existing exposure or scope this grant to other collections`,
    );
  }

  // Rotate to obtain the bearer (the grant IS the credential), and stamp grouping.
  const rotated = await rotateApiKey(apiKeyId);
  if (!rotated) throw new Error(`api_key ${apiKeyId} not found`);
  await setApiKeyGrouping(apiKeyId, { origin: "eneo", groupLabel: conn.label });

  const client = createEneoClient(secret);

  // Resolve the space (existing, or create — create needs a user-owned key).
  let spaceId: string;
  let spaceCreated = false;
  if (target.space.mode === "existing") {
    spaceId = target.space.spaceId;
  } else {
    const space = await client.createSpace(target.space.name);
    if (!space?.id) throw new Error("Eneo create-space returned no id");
    spaceId = space.id;
    spaceCreated = true;
  }

  // Register each reachable endpoint at Eneo's root with the grant's bearer
  // (shared helper; re-provision reuses the existing row by URL via the index).
  const index = await loadEneoServerIndex(client);
  const eneoServerIds: string[] = [];
  const toolIds: string[] = [];
  for (const e of endpoints) {
    const { eneoMcpServerId } = await registerLadanServer(client, {
      httpUrl: e.mcpUrl,
      name: defaultEneoServerName(e.name),
      description: byslug.get(e.slug)?.description ?? e.name,
      token: rotated.cleartext,
      index,
    });
    eneoServerIds.push(eneoMcpServerId);
    toolIds.push(...(await getApprovedToolIds(client, eneoMcpServerId)));
  }

  // Enable our servers on the space (union with whatever it already has).
  const space = await client.getSpace(spaceId);
  // Capture the human-readable name for the grant page (targetRef is the id).
  const spaceName = typeof space.name === "string" ? space.name : undefined;
  const spaceServerIds = uniqueIds([
    ...(space.mcp_servers ?? []).map((s) => s.id),
    ...eneoServerIds,
  ]);
  await client.updateSpace(spaceId, { mcp_servers: spaceServerIds.map((id) => ({ id })) });

  // Enable our servers + tools on the assistant (the chat surface), if requested.
  let assistantId: string | null = null;
  let assistantName: string | undefined;
  let assistantCreated = false;
  if (target.assistant) {
    if (target.assistant.mode === "existing") {
      assistantId = target.assistant.assistantId;
    } else {
      const assistant = await client.createAssistant(spaceId, target.assistant.name);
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
    // Steer the assistant to USE the tools (the same per-grant prompt OWUI gets):
    // add/refresh ONLY Ladan's fenced section in the assistant's system prompt so
    // any operator-authored prompt around it is preserved. Eneo's `prompt.text`
    // replaces the whole prompt, so we splice into the current text.
    const org = await resolveOrgContext();
    const steeringPrompt = buildAssistantSteeringPrompt({
      toolKinds: [...(await effectiveToolKindsForApiKey(apiKeyId))],
      orgName: org.organizationName || undefined,
    });
    const currentPrompt = typeof assistant.prompt?.text === "string" ? assistant.prompt.text : "";
    await client.updateAssistant(assistantId, {
      mcp_servers: assistantServerIds.map((id) => ({ id })),
      mcp_tools: mergedTools,
      prompt: { text: upsertLadanSection(currentPrompt, steeringPrompt) },
    });
  }

  // Preserve the original created-flags across a re-provision/sync: a sync binds
  // mode "existing" (so the locals are false), but teardown must still know Ladan
  // created the space/assistant. The first provision sets them; sync keeps them.
  const prevMeta = existingBinding?.targetMeta;
  const targetMeta: GrantTargetMeta = {
    spaceId,
    ...(spaceName ? { spaceName } : {}),
    ...(assistantId ? { assistantId } : {}),
    ...(assistantName ? { assistantName } : {}),
    eneoServerIds,
    toolIds,
    spaceCreated: spaceCreated || (prevMeta?.spaceCreated ?? false),
    assistantCreated: assistantCreated || (prevMeta?.assistantCreated ?? false),
  };
  // One canonical build feeds both the structured snapshot (drift diff) and its hash.
  const snapshot = await buildProvisionCanonical(apiKeyId, "eneo");
  await recordBinding({
    apiKeyId,
    targetType: "eneo",
    connectionId: target.connectionId,
    targetRef: spaceId,
    toolServerUrls: targetUrls,
    modelCreated: false,
    targetMeta,
    provisionedFingerprint: snapshot ? fingerprintCanonical(snapshot) : null,
    provisionedSnapshot: snapshot,
  });

  return {
    apiKeyId,
    connectionId: target.connectionId,
    spaceId,
    spaceCreated,
    assistantId,
    assistantCreated,
    eneoServerIds,
    boundToolServerUrls: targetUrls,
    notice: PROVISION_NOTICE,
  };
}

export type UnprovisionGrantFromSpaceResult = {
  apiKeyId: string;
  found: boolean;
  /** True when the grant's bearer was rotated (invalidating the installed token). */
  rotated: boolean;
};

/**
 * Tear down a grant's Eneo provisioning: remove its servers + tools from the
 * assistant, remove its servers from the space, delete the root Eneo MCP servers
 * it registered, then drop the binding. Each Eneo-side step is best-effort so a
 * partially-removed remote state still lets us clear our row, mirroring
 * `unpairConnection` / `unprovisionGrantFromModel`.
 *
 * The grant is **rotated, not revoked** — its installed bearer is invalidated
 * (so the now-removed Eneo servers can't reuse it), but the grant stays active
 * and keeps its scope, so the operator can re-provision the SAME grant again.
 * (Spaces/assistants Ladan created are left in place — they may hold operator
 * customizations; only Ladan's MCP wiring is removed.)
 */
export async function unprovisionGrantFromSpace(
  apiKeyId: string,
): Promise<UnprovisionGrantFromSpaceResult> {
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

    // Detach from the assistant first (while our servers still exist).
    if (meta.assistantId) {
      await detachFromAssistant(client, meta.assistantId, ourServers, ourTools);
    }
    // Remove our servers from the space.
    await detachFromSpace(client, meta.spaceId, ourServers);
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

  // Rotate (not revoke): invalidate the bearer we installed in Eneo while keeping
  // the grant active + scoped, so it can be re-provisioned as-is.
  const rotated = await rotateApiKey(apiKeyId);
  await deleteBinding(apiKeyId);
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
