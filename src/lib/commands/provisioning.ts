/**
 * Provisioning commands — the shared controller for the web actions
 * (`src/app/actions/provisioning.ts`) and the management MCP tools. "Provision a
 * grant to an integration target": the grant becomes the bearer the target's tool
 * server presents to Ladan. Gated on `ApiKey` (the subject being provisioned);
 * the OpenWebUI-side choreography lives in `@/lib/openwebui/provision-grant`.
 *
 * Only the `openwebui` target arm ships today. The `switch` on `target.type` is
 * the seam for the `eneo` arm (target = a space) — a new case here, a new
 * provisioner module, no change to this envelope.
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
import { findBindingForGrant, type GrantTargetBinding } from "@/lib/grants/target-bindings";
import { loadConnectionSecret } from "@/lib/openwebui/connection";
import { createOpenWebUiClient } from "@/lib/openwebui/client";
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
        // case "eneo": return provisionGrantToSpace(input.apiKeyId, input.target);  // SEAM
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
    () => unprovisionGrantFromModel(input.apiKeyId),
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
