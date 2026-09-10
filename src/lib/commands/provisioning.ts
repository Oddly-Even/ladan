/**
 * Provisioning commands — the shared controller for the web actions
 * (`src/app/actions/provisioning.ts`) and the management MCP tools. "Provision a
 * grant to an integration target": the grant becomes the bearer the target's tool
 * server presents to Ladan. Gated on `ApiKey` (the subject being provisioned).
 *
 * Two arms ship: `openwebui` (target = a model preset,
 * `@/lib/openwebui/provision-grant`) and `eneo` (target = a space + optional
 * assistant, `@/lib/eneo/provision-grant`). The `switch` on `target.type` routes
 * provision; unprovision routes on the recorded binding's `targetType`. This
 * envelope owns only authz + audit.
 */
import { withAudit } from "@/lib/audit/audited";
import type { AuthzContext } from "@/lib/auth/authz-context";
import type {
  EneoSurface,
  ProvisionGrantTarget,
  ProvisionGrantTargetInput,
  UnprovisionGrantTargetInput,
} from "@/lib/schemas/provisioning";
import {
  loadGrantBindingDetail,
  provisionGrantToModel,
  unprovisionGrantFromModel,
  type ProvisionBindingDetail,
} from "@/lib/openwebui/provision-grant";
import { provisionGrantToEneo, unprovisionGrantFromEneo } from "@/lib/eneo/provision-grant";
import { findBindingForGrant, type GrantTargetBinding } from "@/lib/grants/target-bindings";
import {
  buildProvisionCanonical,
  computeProvisionFingerprint,
  diffProvisionCanonical,
  fingerprintCanonical,
  type ProvisionChanges,
} from "@/lib/grants/provision-fingerprint";
import { loadConnectionSecret } from "@/lib/openwebui/connection";
import { createOpenWebUiClient } from "@/lib/openwebui/client";
import { loadConnectionSecret as loadEneoConnectionSecret } from "@/lib/eneo/connection";
import { createEneoClient } from "@/lib/eneo/client";
import { assertGrantNotServiceOwned } from "@/lib/services/ownership";
import { actorFields } from "./audit";

/**
 * Non-public mutation cores — the provisioner routing WITHOUT authz, audit, or
 * the service-ownership guard. The generic commands below wrap them with the
 * guard + `admin.api_key.*` audit; the service commands
 * (`src/lib/commands/services.ts`) wrap them with their own `admin.service.*`
 * audit + channel bookkeeping. Never expose a core as a tool or action.
 */
export function provisionGrantToTargetCore(input: ProvisionGrantTargetInput) {
  switch (input.target.type) {
    case "openwebui":
      return provisionGrantToModel(input.apiKeyId, input.target);
    case "eneo":
      return provisionGrantToEneo(input.apiKeyId, input.target);
  }
}

/**
 * Route on the recorded binding's target type — the input carries only the
 * grant id, and each provisioner owns its own teardown choreography.
 */
export async function unprovisionGrantFromTargetCore(apiKeyId: string) {
  const binding = await findBindingForGrant(apiKeyId);
  if (binding?.targetType === "eneo") return unprovisionGrantFromEneo(apiKeyId);
  return unprovisionGrantFromModel(apiKeyId);
}

/**
 * Re-push the grant's CURRENT state to its recorded target. Reconstructs an
 * `existing`-mode provision target from the binding and re-runs the same
 * provisioner, which re-installs the bearer, rebinds the tool servers,
 * refreshes the steering prompt (OpenWebUI), and re-records the fingerprint
 * so drift clears.
 */
export async function syncGrantProvisioningCore(apiKeyId: string) {
  const binding = await findBindingForGrant(apiKeyId);
  if (!binding) throw new Error("this grant is not provisioned to any target");
  const target = targetFromBinding(binding);
  if (target.type === "eneo") return provisionGrantToEneo(apiKeyId, target);
  return provisionGrantToModel(apiKeyId, target);
}

/**
 * The `existing`-mode provision target a recorded binding stands for — what a
 * re-sync re-runs, and what the service page shows as the channel's
 * destination. An Eneo binding whose meta carries `personalChat` and no space
 * is a personal-chat-only channel; otherwise the recorded space (and the
 * assistant, when one was bound).
 */
export function targetFromBinding(binding: GrantTargetBinding): ProvisionGrantTarget {
  if (binding.targetType === "eneo") {
    const meta = binding.targetMeta;
    const surface: EneoSurface =
      meta?.personalChat && !meta.spaceId
        ? { kind: "personal_chat", enabledByDefault: meta.personalChat.enabledByDefault }
        : {
            kind: "space",
            space: { mode: "existing", spaceId: meta?.spaceId ?? binding.targetRef },
            // Re-wire the same assistant when one was bound; space-level only otherwise.
            ...(meta?.assistantId
              ? { assistant: { mode: "existing" as const, assistantId: meta.assistantId } }
              : {}),
          };
    return { type: "eneo", connectionId: binding.connectionId, surface };
  }
  return {
    type: "openwebui",
    connectionId: binding.connectionId,
    model: { mode: "existing", modelId: binding.targetRef },
    // The file-bridge tool, if present, is preserved by the existing-model
    // union path — no need to re-request it here.
    bindBridge: false,
  };
}

export function provisionGrantToTargetCommand(
  authz: AuthzContext,
  input: ProvisionGrantTargetInput,
) {
  authz.require("manage", "ApiKey");
  return withAudit(
    {
      action: "admin.api_key.provision_target",
      ...actorFields(authz),
      targetType: "api_key",
      targetId: input.apiKeyId,
      params: { target: input.target },
    },
    async () => {
      // A service channel's destination is the service's publication intent —
      // publish/retry from the service instead.
      await assertGrantNotServiceOwned(input.apiKeyId);
      return provisionGrantToTargetCore(input);
    },
  );
}

export function unprovisionGrantFromTargetCommand(
  authz: AuthzContext,
  input: UnprovisionGrantTargetInput,
) {
  authz.require("manage", "ApiKey");
  return withAudit(
    {
      action: "admin.api_key.unprovision_target",
      ...actorFields(authz),
      targetType: "api_key",
      targetId: input.apiKeyId,
      params: { apiKeyId: input.apiKeyId },
    },
    async () => {
      // Tearing down a service channel's destination is the service's
      // unpublish operation — it also revokes and detaches.
      await assertGrantNotServiceOwned(input.apiKeyId);
      return unprovisionGrantFromTargetCore(input.apiKeyId);
    },
  );
}

/** The target a grant is provisioned to (null when not provisioned). Plain read. */
export function getGrantTargetBindingCommand(
  authz: AuthzContext,
  apiKeyId: string,
): Promise<GrantTargetBinding | null> {
  authz.require("read", "ApiKey");
  return findBindingForGrant(apiKeyId);
}

export type GrantProvisionDrift = {
  /** Whether the grant is provisioned to any target. */
  provisioned: boolean;
  /**
   * Whether the grant's current state differs from what was last pushed to the
   * target — i.e. a re-sync is needed. Always false when not provisioned. A
   * binding recorded before fingerprinting (null fingerprint) reads as stale so
   * the operator is nudged to push the current state once.
   */
  stale: boolean;
};

/**
 * Whether a provisioned grant has drifted from its downstream target. Compares a
 * freshly computed fingerprint of the grant's current state against the one
 * recorded at the last push. Plain read, gated on `ApiKey` (the subject).
 */
export async function getProvisionDriftCommand(
  authz: AuthzContext,
  apiKeyId: string,
): Promise<GrantProvisionDrift> {
  authz.require("read", "ApiKey");
  const binding = await findBindingForGrant(apiKeyId);
  if (!binding) return { provisioned: false, stale: false };
  const current = await computeProvisionFingerprint(apiKeyId, binding.targetType);
  // current === null ⇒ grant vanished; treat as not-stale (nothing to push).
  const stale = current !== null && current !== binding.provisionedFingerprint;
  return { provisioned: true, stale };
}

export type GrantProvisionChanges = {
  provisioned: boolean;
  stale: boolean;
  /** The field-level diff (null when not stale, not provisioned, or no snapshot). */
  changes: ProvisionChanges | null;
  /**
   * True when the grant is stale but was provisioned before snapshots existed, so
   * there is nothing to diff against — the operator gets a generic "sync to see
   * details" message and the next sync records a snapshot for future diffs.
   */
  snapshotMissing: boolean;
};

/**
 * What a re-sync would change downstream — the detail behind the drift nudge.
 * Diffs the binding's stored snapshot against the grant's current canonical.
 * Lazy by design (the grant page only fetches it when the operator opens the
 * "what changed" view), so it recomputes the canonical rather than caching it.
 * Plain read, gated on `ApiKey`.
 */
export async function getProvisionChangesCommand(
  authz: AuthzContext,
  apiKeyId: string,
): Promise<GrantProvisionChanges> {
  authz.require("read", "ApiKey");
  const none = { provisioned: false, stale: false, changes: null, snapshotMissing: false };
  const binding = await findBindingForGrant(apiKeyId);
  if (!binding) return none;
  const current = await buildProvisionCanonical(apiKeyId, binding.targetType);
  if (!current) return { ...none, provisioned: true }; // grant vanished
  const stale = fingerprintCanonical(current) !== binding.provisionedFingerprint;
  if (!stale) return { provisioned: true, stale: false, changes: null, snapshotMissing: false };
  const snapshot = binding.provisionedSnapshot;
  if (!snapshot) return { provisioned: true, stale: true, changes: null, snapshotMissing: true };
  return {
    provisioned: true,
    stale: true,
    changes: diffProvisionCanonical(snapshot, current),
    snapshotMissing: false,
  };
}

/**
 * Re-push a provisioned grant's CURRENT state to its existing target — the
 * "sync" action behind the grant page's drift nudge. Reconstructs an
 * `existing`-mode provision target from the recorded binding and re-runs the
 * same provisioner, which re-installs the bearer, rebinds the tool servers,
 * refreshes the steering prompt (OpenWebUI), and re-records the fingerprint so
 * drift clears. Routes on the recorded binding's target type; owns authz + audit.
 */
export function syncGrantProvisioningCommand(authz: AuthzContext, apiKeyId: string) {
  authz.require("manage", "ApiKey");
  return withAudit(
    {
      action: "admin.api_key.sync_provisioning",
      ...actorFields(authz),
      targetType: "api_key",
      targetId: apiKeyId,
      params: { apiKeyId },
    },
    async () => {
      // A service channel's sync must go through the service
      // (`sync_service_channel`) so the channel's operation state and
      // timestamps stay truthful.
      await assertGrantNotServiceOwned(apiKeyId);
      return syncGrantProvisioningCore(apiKeyId);
    },
  );
}

/**
 * A live, verifiable view of a grant's provisioning (the bound model read back
 * from OpenWebUI, file-upload status, exposed endpoints + reachability). Gated on
 * `McpServer` because it reads the connection secret to query OpenWebUI. Plain read.
 */
export function getProvisionBindingDetailCommand(
  authz: AuthzContext,
  apiKeyId: string,
): Promise<ProvisionBindingDetail | null> {
  authz.require("manage", "McpServer");
  return loadGrantBindingDetail(apiKeyId);
}

/**
 * The OpenWebUI model presets available to provision into — backs the "existing
 * model" picker. Gated on `McpServer` (the surface that owns the connection),
 * plain read. Returns id + display name.
 */
export async function listProvisionableModelsCommand(
  authz: AuthzContext,
  connectionId: string,
): Promise<{ id: string; name: string }[]> {
  authz.require("manage", "McpServer");
  const secret = await loadConnectionSecret(connectionId);
  if (!secret) throw new Error(`openwebui_connection ${connectionId} not found`);
  const models = await createOpenWebUiClient(secret).listModels();
  return models.map((m) => ({ id: m.id, name: typeof m.name === "string" ? m.name : m.id }));
}

/**
 * The OpenWebUI user groups available to scope a new model to — backs the
 * create-time access picker. Gated on `McpServer` (the surface that owns the
 * connection), plain read. Returns id + display name. Lists the full instance
 * group set (admin service-account view); narrowing to the acting user's groups
 * is post-v1 (needs forwarded identity).
 */
export async function listProvisionableGroupsCommand(
  authz: AuthzContext,
  connectionId: string,
): Promise<{ id: string; name: string }[]> {
  authz.require("manage", "McpServer");
  const secret = await loadConnectionSecret(connectionId);
  if (!secret) throw new Error(`openwebui_connection ${connectionId} not found`);
  const groups = await createOpenWebUiClient(secret).listGroups();
  return groups.map((g) => ({ id: g.id, name: typeof g.name === "string" ? g.name : g.id }));
}

/**
 * The Eneo spaces available to provision into — backs the "existing space" picker.
 * Gated on `McpServer` (the surface that owns the connection), plain read.
 */
export async function listProvisionableSpacesCommand(
  authz: AuthzContext,
  connectionId: string,
): Promise<{ id: string; name: string }[]> {
  authz.require("manage", "McpServer");
  const secret = await loadEneoConnectionSecret(connectionId);
  if (!secret) throw new Error(`eneo_connection ${connectionId} not found`);
  const spaces = await createEneoClient(secret).listSpaces();
  return spaces.map((s) => ({ id: s.id, name: typeof s.name === "string" ? s.name : s.id }));
}

/**
 * The assistants inside an Eneo space — backs the "existing assistant" picker.
 * Reads the space (which carries its assistants + default assistant). Gated on
 * `McpServer`, plain read.
 */
export async function listProvisionableAssistantsCommand(
  authz: AuthzContext,
  connectionId: string,
  spaceId: string,
): Promise<{ id: string; name: string }[]> {
  authz.require("manage", "McpServer");
  const secret = await loadEneoConnectionSecret(connectionId);
  if (!secret) throw new Error(`eneo_connection ${connectionId} not found`);
  const space = await createEneoClient(secret).getSpace(spaceId);
  const out = new Map<string, string>();
  if (space.default_assistant?.id) {
    out.set(space.default_assistant.id, space.default_assistant.name ?? space.default_assistant.id);
  }
  for (const a of space.applications?.assistants?.items ?? []) {
    if (a.id) out.set(a.id, a.name ?? a.id);
  }
  return [...out.entries()].map(([id, name]) => ({ id, name }));
}
