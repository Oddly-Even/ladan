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
import { listMcpServers } from "@/lib/mcp/mcp-servers";
import { resolveGrantConnections } from "@/lib/mcp/grant-connections";
import {
  deleteBinding,
  findBindingForGrant,
  recordBinding,
  sharedToolServerUrls,
} from "@/lib/grants/target-bindings";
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
  if (grant.surfaces.includes("chat") || grant.surfaces.includes("provisioning")) {
    throw new Error(
      "this grant's surfaces cannot be provisioned to a model (a chat or provisioning bearer is not usable on the MCP wire); create an mcp-surface grant",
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

  // Which MCP endpoints does this grant reach? Those become the tool servers.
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
  const specs: ToolServerSpec[] = endpoints.map((e) => ({
    slug: e.slug,
    name: e.name,
    description: byslug.get(e.slug)?.description ?? e.name,
  }));
  const targetUrls = endpoints.map((e) => e.mcpUrl);

  // Collision guard: an OpenWebUI tool server is keyed by URL, so the grant's
  // bearer would clobber whatever key already sits at that URL — the
  // connection-wide pairing's callback key (`owui_config.toolServerUrls`) or
  // another provisioned grant's key (`sharedToolServerUrls`). Reject rather than
  // silently hijack; the shared teardown contract is the mirror of this.
  const occupied = new Set([
    ...(conn.owuiConfig?.toolServerUrls ?? []),
    ...(await sharedToolServerUrls(target.connectionId, apiKeyId)),
  ]);
  const conflicts = targetUrls.filter((u) => occupied.has(u));
  if (conflicts.length > 0) {
    const slugs = endpoints.filter((e) => conflicts.includes(e.mcpUrl)).map((e) => e.slug);
    throw new Error(
      `endpoint(s) already exposed on this OpenWebUI (${slugs.join(", ")}); reuse the existing exposure or scope this grant to other collections`,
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

  let modelCreated = false;
  if (target.model.mode === "create") {
    const toolIds = [
      ...new Set([...boundIndexes, ...(target.bindBridge ? [LADAN_FILE_BRIDGE_TOOL_ID] : [])]),
    ];
    // Make the funnel-created model turnkey: when the operator leaves the system
    // prompt blank, fall back to the curated tool-aware prompt, and always seed
    // the starter chips. This folds in the value the retired connection-wide
    // "Knowledge Assistant" used to provide, now scoped to this one grant.
    // `params` is sent unconditionally — OpenWebUI's create handler requires it.
    const content = await resolveOpenWebUiContent();
    const system = target.model.systemPrompt ?? content.assistantSystemPrompt;
    await client.createModel({
      id: target.model.id,
      name: target.model.name,
      base_model_id: target.model.baseModelId,
      params: { system },
      meta: {
        toolIds,
        suggestion_prompts: content.suggestionPrompts.map((c) => ({ content: c })),
        tags: [{ name: LADAN_MODEL_TAG }],
      },
    });
    modelCreated = true;
  } else {
    const current = await client.getModel(modelId).catch(() => null);
    const toolIds = [
      ...new Set([
        ...readToolIds(current),
        ...boundIndexes,
        ...(target.bindBridge ? [LADAN_FILE_BRIDGE_TOOL_ID] : []),
      ]),
    ];
    await client.updateModel(modelId, { meta: { toolIds, tags: [{ name: LADAN_MODEL_TAG }] } });
  }

  await recordBinding({
    apiKeyId,
    targetType: "openwebui",
    connectionId: target.connectionId,
    targetRef: modelId,
    toolServerUrls: targetUrls,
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

    // Strip this grant's `server:<index>` bindings off the model.
    try {
      const servers = await client.getToolServers();
      const stripIndexes = new Set(
        servers.flatMap((e, i) => (bindingUrls.has(e.url) ? [`server:${i}`] : [])),
      );
      const model = await client.getModel(binding.targetRef).catch(() => null);
      if (model) {
        const kept = readToolIds(model).filter((id) => !stripIndexes.has(id));
        await client.updateModel(binding.targetRef, { meta: { toolIds: kept } });
      }
    } catch {
      // best-effort — a leftover binding must not block revocation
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
