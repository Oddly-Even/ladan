/**
 * Eneo-connection commands — the shared controller for the web actions
 * (`src/app/actions/eneo.ts`). Stores the base URL + service key of an external
 * Eneo instance; Ladan reaches into it per-grant via provisioning
 * (`@/lib/eneo/provision-grant`), which the provisioning commands own.
 *
 * Connections manage a secret + grant admin reach into an external system, so
 * they are admin-only — gated on the `McpServer` subject, the same surface that
 * owns the integration. Commands take already-validated input; the web adapter
 * parses with the shared schemas in `@/lib/schemas/eneo`.
 */
import { withAudit } from "@/lib/audit/audited";
import type { AuthzContext } from "@/lib/auth/authz-context";
import type { EneoConnectionCreate, EneoConnectionUpdate } from "@/lib/schemas/eneo";
import {
  createConnection,
  deleteConnection,
  listConnections,
  updateConnection,
} from "@/lib/eneo/connection";
import { assertConnectionHasNoBindings } from "@/lib/services/ownership";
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
    async () => {
      // Deleting the connection would strand every bearer installed through
      // it — unpublish/unprovision the listed grants first.
      await assertConnectionHasNoBindings(id);
      return deleteConnection(id);
    },
  );
}
