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
  getConnectionPublic,
  listConnections,
  loadConnectionSecret,
  testConnection,
  testStoredConnection,
  updateConnection,
} from "@/lib/eneo/connection";
import { ConnectionProbeError } from "@/lib/integrations/connection-probe";
import { createEneoClient, EneoApiError } from "@/lib/eneo/client";
import { eneoPersonalChatAdminHref } from "@/lib/eneo/service-adapter";
import type { EneoPersonalChatStatus, EneoPersonalChatStatusInput } from "@/lib/schemas/eneo";
import { assertConnectionHasNoBindings } from "@/lib/services/ownership";
import { actorFields } from "./audit";

export function listEneoConnectionsCommand(authz: AuthzContext) {
  authz.require("manage", "McpServer");
  return listConnections();
}

/**
 * Report whether a stored connection's credential still works. The integration
 * page and the service builder both ask before showing a destination picker, so
 * a key that has expired or been revoked in Eneo is named here rather than
 * surfacing later as a bare 401 from whatever call happened to run first.
 */
export async function probeEneoConnectionCommand(authz: AuthzContext, id: string) {
  authz.require("manage", "McpServer");
  const probe = await testStoredConnection(id);
  if (!probe) throw new Error(`eneo_connection ${id} not found`);
  return probe;
}

/**
 * What the connected Eneo says about publishing to its personal chat: whether
 * the instance has the personal-assistant governance policy at all (PR #417),
 * whether the tenant's "allow tools in the personal assistant" switch is on,
 * and whether one of Ladan's registered servers (by id) is allowlisted there.
 * Read-only. The destination step asks before the operator publishes, and the
 * reach row asks to explain a `surface_disabled` verdict — both link to Eneo's
 * admin page rather than flipping the switch from here.
 */
export async function getEneoPersonalChatStatusCommand(
  authz: AuthzContext,
  input: EneoPersonalChatStatusInput,
): Promise<EneoPersonalChatStatus> {
  authz.require("manage", "McpServer");
  const conn = await getConnectionPublic(input.connectionId);
  if (!conn) throw new Error(`eneo_connection ${input.connectionId} not found`);
  const secret = await loadConnectionSecret(input.connectionId);
  if (!secret) throw new Error(`eneo_connection ${input.connectionId} not found`);
  const client = createEneoClient(secret);
  const adminHref = eneoPersonalChatAdminHref(conn.baseUrl);
  let policy;
  try {
    policy = await client.getGovernancePolicy();
  } catch (err) {
    if (err instanceof EneoApiError && err.status === 404) {
      return { supported: false, toolsEnabled: false, serverListed: null, adminHref };
    }
    throw err;
  }
  const restriction = policy.mcp_restriction;
  const serverListed =
    input.eneoServerIds && input.eneoServerIds.length > 0
      ? input.eneoServerIds.every((id) =>
          restriction.servers.some((server) => server.mcp_server_id === id),
        )
      : null;
  return { supported: true, toolsEnabled: restriction.enabled, serverListed, adminHref };
}

/**
 * Refuse to store a credential Eneo will not accept. Validating here (rather
 * than in the dialog) means the management-MCP path gets the same guarantee: a
 * persisted connection is one that worked at least once, so a later 401 means
 * "the key was revoked", never "the key was never right".
 */
async function assertCredentialWorks(baseUrl: string, serviceKey: string) {
  const probe = await testConnection({ baseUrl, serviceKey });
  if (!probe.ok) throw new ConnectionProbeError("Eneo", baseUrl, probe.reason, probe.detail);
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
    async () => {
      await assertCredentialWorks(input.baseUrl, input.serviceKey);
      return createConnection({
        label: input.label,
        baseUrl: input.baseUrl,
        serviceKey: input.serviceKey,
      });
    },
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
      const current = await getConnectionPublic(id);
      if (!current) throw new Error(`eneo_connection ${id} not found`);
      // Only re-validate when the credential pair actually changes. Renaming the
      // label must stay possible while the Eneo instance is down; changing the
      // key or the address must not silently persist something unusable.
      const nextKey = input.serviceKey?.trim();
      const nextBaseUrl = input.baseUrl.trim().replace(/\/+$/, "");
      if (nextKey || nextBaseUrl !== current.baseUrl) {
        const secret = nextKey ?? (await loadConnectionSecret(id))?.apiKey;
        if (!secret) throw new Error(`eneo_connection ${id} has no stored key`);
        await assertCredentialWorks(input.baseUrl, secret);
      }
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
