import type { AuthzContext } from "@/lib/auth/authz-context";
import { createOpenWebUiClient } from "@/lib/openwebui/client";
import { getConnectionPublic, loadConnectionSecret } from "@/lib/openwebui/connection";
import type {
  ServiceAccessBoundaryGuidance,
  ServiceIntegrationAdapter,
  ServiceLaunchTarget,
} from "@/lib/integrations/service-adapter";
import type { ProvisionGrantTarget } from "@/lib/schemas/provisioning";

function isOpenWebUiTarget(
  target: ProvisionGrantTarget,
): target is Extract<ProvisionGrantTarget, { type: "openwebui" }> {
  return target.type === "openwebui";
}

async function clientFor(authz: AuthzContext, connectionId: string) {
  authz.require("manage", "McpServer");
  const secret = await loadConnectionSecret(connectionId);
  if (!secret) throw new Error(`openwebui_connection ${connectionId} not found`);
  return createOpenWebUiClient(secret);
}

export const openwebuiServiceAdapter: ServiceIntegrationAdapter = {
  // The model preset IS the end-user surface — nothing extra to pick.
  userSurface: "implicit",
  // OpenWebUI stores one static key per tool server — no per-user brokering.
  endpointAuthModes: ["api_key"],

  async discoverDestinations(authz, connectionId) {
    const models = await (await clientFor(authz, connectionId)).listModels();
    return models.map((model) => ({
      id: model.id,
      name: typeof model.name === "string" ? model.name : model.id,
    }));
  },

  async discoverUserSurfaces() {
    return [];
  },

  async resolveLaunchTarget(target): Promise<ServiceLaunchTarget | null> {
    if (!isOpenWebUiTarget(target)) return null;
    const connection = await getConnectionPublic(target.connectionId);
    if (!connection) return null;
    const origin = connection.baseUrl.replace(/\/$/, "");
    // OpenWebUI preselects the model via the `models` query param. On the
    // create branch the preset id was chosen at publish time, so both modes
    // resolve to a model id.
    const modelId = target.model.mode === "existing" ? target.model.modelId : target.model.id;
    return { kind: "test", href: `${origin}/?models=${encodeURIComponent(modelId)}` };
  },

  accessBoundaryGuidance(target): ServiceAccessBoundaryGuidance | null {
    if (!isOpenWebUiTarget(target)) return null;
    return {
      kind: "external-membership",
      messageKey: "Services.builder.destination.openwebui.accessBoundary",
    };
  },
};
