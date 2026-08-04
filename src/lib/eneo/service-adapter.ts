import type { AuthzContext } from "@/lib/auth/authz-context";
import { createEneoClient } from "@/lib/eneo/client";
import { getConnectionPublic, loadConnectionSecret } from "@/lib/eneo/connection";
import type {
  ServiceAccessBoundaryGuidance,
  ServiceIntegrationAdapter,
  ServiceLaunchTarget,
} from "@/lib/integrations/service-adapter";
import type { ProvisionGrantTarget } from "@/lib/schemas/provisioning";

function isEneoTarget(
  target: ProvisionGrantTarget,
): target is Extract<ProvisionGrantTarget, { type: "eneo" }> {
  return target.type === "eneo";
}

async function clientFor(authz: AuthzContext, connectionId: string) {
  authz.require("manage", "McpServer");
  const secret = await loadConnectionSecret(connectionId);
  if (!secret) throw new Error(`eneo_connection ${connectionId} not found`);
  return createEneoClient(secret);
}

export const eneoServiceAdapter: ServiceIntegrationAdapter = {
  userSurface: "required-unless-overridden",
  // Static bearer for api_key endpoints; per-user SSO (ID-JAG broker) for
  // enterprise_oauth endpoints.
  endpointAuthModes: ["api_key", "enterprise_oauth"],

  async discoverDestinations(authz, connectionId) {
    const spaces = await (await clientFor(authz, connectionId)).listSpaces();
    return spaces.map((space) => ({
      id: space.id,
      name: typeof space.name === "string" ? space.name : space.id,
    }));
  },

  async discoverUserSurfaces(authz, connectionId, destinationId) {
    const space = await (await clientFor(authz, connectionId)).getSpace(destinationId);
    const assistants = new Map<string, string>();
    if (space.default_assistant?.id) {
      assistants.set(
        space.default_assistant.id,
        space.default_assistant.name ?? space.default_assistant.id,
      );
    }
    for (const assistant of space.applications?.assistants?.items ?? []) {
      if (assistant.id) {
        assistants.set(assistant.id, assistant.name ?? assistant.id);
      }
    }
    return [...assistants.entries()].map(([id, name]) => ({ id, name }));
  },

  async resolveLaunchTarget(target): Promise<ServiceLaunchTarget | null> {
    if (!isEneoTarget(target) || target.space.mode !== "existing") return null;
    const connection = await getConnectionPublic(target.connectionId);
    if (!connection) return null;
    const origin = connection.baseUrl.replace(/\/api\/v\d+\/?$/, "").replace(/\/$/, "");
    if (target.assistant?.mode === "existing") {
      return {
        kind: "test",
        href: `${origin}/spaces/${target.space.spaceId}/chat/?type=assistant&id=${target.assistant.assistantId}&tab=chat`,
      };
    }
    return { kind: "open-space", href: `${origin}/spaces/${target.space.spaceId}` };
  },

  accessBoundaryGuidance(target): ServiceAccessBoundaryGuidance | null {
    if (!isEneoTarget(target)) return null;
    return {
      kind: "external-membership",
      messageKey: "Services.builder.destination.accessBoundary",
    };
  },
};
