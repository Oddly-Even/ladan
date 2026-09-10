import type { AuthzContext } from "@/lib/auth/authz-context";
import { createOpenWebUiClient } from "@/lib/openwebui/client";
import { getConnectionPublic, loadConnectionSecret } from "@/lib/openwebui/connection";
import type {
  ServiceAccessBoundaryGuidance,
  ServiceIntegrationAdapter,
  ServiceLaunchTarget,
} from "@/lib/integrations/service-adapter";
import type { ProvisionGrantTarget } from "@/lib/schemas/provisioning";
import { guardProbe, isNotFound } from "@/lib/integrations/probe-errors";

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
  hasUserSurface: () => true,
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

  /**
   * The model preset must still exist AND still have Ladan's tool servers
   * registered. The second half is the one that fails quietly: removing the
   * tool server in OpenWebUI's admin config leaves the model in place, so it
   * still lists, still answers, and simply has no Ladan tools.
   */
  probeProvisionedTarget(authz, binding) {
    return guardProbe(async () => {
      const client = await clientFor(authz, binding.connectionId);

      try {
        await client.getModel(binding.targetRef);
      } catch (err) {
        if (isNotFound(err)) return { state: "target_missing", detail: binding.targetRef };
        throw err;
      }

      const expected = binding.toolServerUrls;
      if (expected.length > 0) {
        const registered = new Set((await client.getToolServers()).map((server) => server.url));
        const missing = expected.filter((url) => !registered.has(url));
        if (missing.length > 0) {
          return {
            state: "tools_detached",
            detail:
              missing.length === expected.length ? null : `${missing.length}/${expected.length}`,
          };
        }
      }

      return { state: "ok", detail: null };
    });
  },

  async resolveLaunchTarget(target): Promise<ServiceLaunchTarget | null> {
    if (!isOpenWebUiTarget(target)) return null;
    const connection = await getConnectionPublic(target.connectionId);
    if (!connection) return null;
    const origin = connection.baseUrl.replace(/\/$/, "");
    // OpenWebUI preselects the model via the `models` query param. On the
    // create branch the preset id was chosen at publish time, so both modes
    // resolve to a model id. `target` is persisted JSON crossing schema
    // versions — tolerate a missing `model` (legacy rows) over crashing.
    if (!target.model) return null;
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
