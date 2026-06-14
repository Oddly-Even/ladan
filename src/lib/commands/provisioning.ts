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
  ProvisionGrantTargetInput,
  UnprovisionGrantTargetInput,
} from "@/lib/schemas/provisioning";
import {
  loadGrantBindingDetail,
  provisionGrantToModel,
  unprovisionGrantFromModel,
  type ProvisionBindingDetail,
} from "@/lib/openwebui/provision-grant";
import { provisionGrantToSpace, unprovisionGrantFromSpace } from "@/lib/eneo/provision-grant";
import { findBindingForGrant, type GrantTargetBinding } from "@/lib/grants/target-bindings";
import { loadConnectionSecret } from "@/lib/openwebui/connection";
import { createOpenWebUiClient } from "@/lib/openwebui/client";
import { loadConnectionSecret as loadEneoConnectionSecret } from "@/lib/eneo/connection";
import { createEneoClient } from "@/lib/eneo/client";
import { actorFields } from "./audit";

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
      switch (input.target.type) {
        case "openwebui":
          return provisionGrantToModel(input.apiKeyId, input.target);
        case "eneo":
          return provisionGrantToSpace(input.apiKeyId, input.target);
      }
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
    // Route on the recorded binding's target type — the input carries only the
    // grant id, and each provisioner owns its own teardown choreography.
    async () => {
      const binding = await findBindingForGrant(input.apiKeyId);
      if (binding?.targetType === "eneo") return unprovisionGrantFromSpace(input.apiKeyId);
      return unprovisionGrantFromModel(input.apiKeyId);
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
