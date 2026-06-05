/**
 * OpenWebUI-connection commands — the shared controller for the web actions
 * (`src/app/actions/openwebui.ts`). Stores the base URL + admin token of an
 * external OpenWebUI instance the `openwebui-models` MCP integration calls.
 *
 * Connections manage a secret + grant model-admin reach into an external
 * system, so they are admin-only — gated on the `McpServer` subject, the same
 * surface that owns the integration. Commands take already-validated input;
 * the web adapter parses with the shared schemas in `@/lib/schemas/openwebui`.
 */
import { withAudit } from "@/lib/audit/audited";
import type { AuthzContext } from "@/lib/auth/authz-context";
import type {
  OpenWebUiConnectionCreate,
  OpenWebUiConnectionUpdate,
  OpenWebUiPair,
} from "@/lib/schemas/openwebui";
import {
  createConnection,
  deleteConnection,
  listConnections,
  updateConnection,
} from "@/lib/openwebui/connection";
import { pairConnection, unpairConnection } from "@/lib/openwebui/pairing";
import { actorFields } from "./audit";

export function listOpenWebUiConnectionsCommand(authz: AuthzContext) {
  authz.require("manage", "McpServer");
  return listConnections();
}

export function createOpenWebUiConnectionCommand(
  authz: AuthzContext,
  input: OpenWebUiConnectionCreate,
) {
  authz.require("manage", "McpServer");
  return withAudit(
    {
      action: "admin.openwebui_connection.create",
      ...actorFields(authz),
      targetType: "openwebui_connection",
      resolveTargetId: (c) => c.id,
      // Raw input — the audit redactor masks `adminToken`.
      params: input,
    },
    () =>
      createConnection({
        label: input.label,
        baseUrl: input.baseUrl,
        adminToken: input.adminToken,
      }),
  );
}

export function updateOpenWebUiConnectionCommand(
  authz: AuthzContext,
  id: string,
  input: OpenWebUiConnectionUpdate,
) {
  authz.require("manage", "McpServer");
  return withAudit(
    {
      action: "admin.openwebui_connection.update",
      ...actorFields(authz),
      targetType: "openwebui_connection",
      targetId: id,
      params: input,
    },
    async () => {
      const updated = await updateConnection(id, {
        label: input.label,
        baseUrl: input.baseUrl,
        adminToken: input.adminToken,
      });
      if (!updated) throw new Error(`openwebui_connection ${id} not found`);
      return updated;
    },
  );
}

export function pairOpenWebUiConnectionCommand(
  authz: AuthzContext,
  id: string,
  input: OpenWebUiPair,
) {
  authz.require("manage", "McpServer");
  return withAudit(
    {
      action: "admin.openwebui_connection.pair",
      ...actorFields(authz),
      targetType: "openwebui_connection",
      targetId: id,
      params: { connectionId: id, exposedServerIds: input.exposedServerIds },
    },
    () => pairConnection(id, { exposedServerIds: input.exposedServerIds }),
  );
}

export function unpairOpenWebUiConnectionCommand(authz: AuthzContext, id: string) {
  authz.require("manage", "McpServer");
  return withAudit(
    {
      action: "admin.openwebui_connection.unpair",
      ...actorFields(authz),
      targetType: "openwebui_connection",
      targetId: id,
      params: { connectionId: id },
    },
    () => unpairConnection(id),
  );
}

export function deleteOpenWebUiConnectionCommand(authz: AuthzContext, id: string) {
  authz.require("manage", "McpServer");
  return withAudit(
    {
      action: "admin.openwebui_connection.delete",
      ...actorFields(authz),
      targetType: "openwebui_connection",
      targetId: id,
      params: { id },
    },
    () => deleteConnection(id),
  );
}
