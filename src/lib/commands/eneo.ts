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
import { exposeCollectionEndpoint, pairConnection, unpairConnection } from "@/lib/eneo/pairing";
import { resolveCollectionPairedEndpointId } from "./integrations";
import type { ExposeCollectionToIntegration } from "@/lib/schemas/integrations";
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
    () => pairConnection(id, { servers: input.servers }),
  );
}

/**
 * Goal-funnel "Reach": make one knowledge space reachable in Eneo with a single
 * click. Adds the collection's paired endpoint to the connection (union, never
 * replace — see `exposeCollectionEndpoint`); the callback key is re-minted
 * silently, so the operator never handles a bearer token. Audited as a pairing
 * (it IS a pair over a superset).
 */
export function exposeCollectionToEneoCommand(
  authz: AuthzContext,
  input: ExposeCollectionToIntegration,
) {
  authz.require("manage", "McpServer");
  return withAudit(
    {
      action: "admin.eneo_connection.pair",
      ...actorFields(authz),
      targetType: "eneo_connection",
      targetId: input.connectionId,
      params: {
        connectionId: input.connectionId,
        collectionSlug: input.collectionSlug,
        subtype: "expose-collection",
      },
    },
    async () => {
      const endpointId = await resolveCollectionPairedEndpointId(input.collectionSlug);
      return exposeCollectionEndpoint(input.connectionId, endpointId);
    },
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
