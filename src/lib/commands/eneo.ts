/**
 * Eneo-connection commands — the shared controller for the web actions
 * (`src/app/actions/eneo.ts`). Stores the base URL + service key of an external
 * Eneo instance and drives pairing (registering Ladan's MCP servers in Eneo).
 *
 * Connections manage a secret + grant admin reach into an external system, so
 * they are admin-only — gated on the `McpServer` subject, the same surface that
 * owns the integration. Commands take already-validated input; the web adapter
 * parses with the shared schemas in `@/lib/schemas/eneo`.
 */
import { withAudit } from "@/lib/audit/audited";
import type { AuthzContext } from "@/lib/auth/authz-context";
import type { EneoConnectionCreate, EneoConnectionUpdate, EneoPair } from "@/lib/schemas/eneo";
import {
  createConnection,
  deleteConnection,
  listConnections,
  updateConnection,
} from "@/lib/eneo/connection";
import { pairConnection, unpairConnection } from "@/lib/eneo/pairing";
import { actorFields } from "./audit";

export function listEneoConnectionsCommand(authz: AuthzContext) {
  authz.require("manage", "McpServer");
  return listConnections();
}

export function createEneoConnectionCommand(authz: AuthzContext, input: EneoConnectionCreate) {
  authz.require("manage", "McpServer");
  return withAudit(
    {
      action: "admin.eneo_connection.create",
      ...actorFields(authz),
      targetType: "eneo_connection",
      resolveTargetId: (c) => c.id,
      // Raw input — the audit redactor masks `serviceKey`.
      params: input,
    },
    () =>
      createConnection({
        label: input.label,
        baseUrl: input.baseUrl,
        serviceKey: input.serviceKey,
      }),
  );
}

export function updateEneoConnectionCommand(
  authz: AuthzContext,
  id: string,
  input: EneoConnectionUpdate,
) {
  authz.require("manage", "McpServer");
  return withAudit(
    {
      action: "admin.eneo_connection.update",
      ...actorFields(authz),
      targetType: "eneo_connection",
      targetId: id,
      params: input,
    },
    async () => {
      const updated = await updateConnection(id, {
        label: input.label,
        baseUrl: input.baseUrl,
        serviceKey: input.serviceKey,
      });
      if (!updated) throw new Error(`eneo_connection ${id} not found`);
      return updated;
    },
  );
}

export function pairEneoConnectionCommand(authz: AuthzContext, id: string, input: EneoPair) {
  authz.require("manage", "McpServer");
  return withAudit(
    {
      action: "admin.eneo_connection.pair",
      ...actorFields(authz),
      targetType: "eneo_connection",
      targetId: id,
      params: { connectionId: id, ...input },
    },
    () => pairConnection(id, { exposedServerIds: input.exposedServerIds }),
  );
}

export function unpairEneoConnectionCommand(authz: AuthzContext, id: string) {
  authz.require("manage", "McpServer");
  return withAudit(
    {
      action: "admin.eneo_connection.unpair",
      ...actorFields(authz),
      targetType: "eneo_connection",
      targetId: id,
      params: { connectionId: id },
    },
    () => unpairConnection(id),
  );
}

export function deleteEneoConnectionCommand(authz: AuthzContext, id: string) {
  authz.require("manage", "McpServer");
  return withAudit(
    {
      action: "admin.eneo_connection.delete",
      ...actorFields(authz),
      targetType: "eneo_connection",
      targetId: id,
      params: { id },
    },
    () => deleteConnection(id),
  );
}
