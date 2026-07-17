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
  OpenWebUiConnectionTest,
  OpenWebUiConnectionUpdate,
  OpenWebUiContentInput,
  OpenWebUiProvisioning,
} from "@/lib/schemas/openwebui";
import {
  createConnection,
  deleteConnection,
  listConnections,
  loadConnectionSecret,
  testConnection,
  updateConnection,
} from "@/lib/openwebui/connection";
import { setupConnection, unpairConnection, updateProvisioning } from "@/lib/openwebui/pairing";
import { createOpenWebUiClient } from "@/lib/openwebui/client";
import { isChatBaseModel } from "@/lib/openwebui/model-filter";
import {
  loadOpenWebUiContentOverrides,
  resolveOpenWebUiContent,
  upsertOpenWebUiContentOverrides,
} from "@/lib/openwebui/content";
import { assertConnectionHasNoBindings } from "@/lib/services/ownership";
import { actorFields } from "./audit";

export function listOpenWebUiConnectionsCommand(authz: AuthzContext) {
  authz.require("manage", "McpServer");
  return listConnections();
}

/**
 * Read the base models available in the connected OpenWebUI instance — backs the
 * "create model" base-model picker in the grant-provisioning funnel. Filtered to
 * chat-capable models (see `isChatBaseModel`). A plain read (no audit), gated on
 * the same admin surface as the other connection commands.
 */
export async function listOpenWebUiBaseModelsCommand(
  authz: AuthzContext,
  id: string,
): Promise<{ id: string; name: string }[]> {
  authz.require("manage", "McpServer");
  const secret = await loadConnectionSecret(id);
  if (!secret) throw new Error(`openwebui_connection ${id} not found`);
  const models = await createOpenWebUiClient(secret).listBaseModels();
  return models
    .filter(isChatBaseModel)
    .map((m) => ({ id: m.id, name: typeof m.name === "string" ? m.name : m.id }));
}

/**
 * Probe a candidate OpenWebUI instance (base URL + admin token) before it's
 * stored — backs the wizard's "Test connection" button. Read-only, so no audit,
 * gated on the same admin surface as the other connection commands.
 */
export function testOpenWebUiConnectionCommand(
  authz: AuthzContext,
  input: OpenWebUiConnectionTest,
) {
  authz.require("manage", "McpServer");
  return testConnection({ baseUrl: input.baseUrl, adminToken: input.adminToken });
}

/**
 * Read base models from a candidate instance by cleartext credentials, where the
 * connection isn't stored yet so there's no id to load a secret from. Filtered to
 * chat-capable models. Same admin gate + plain read as the by-id variant.
 */
export async function listOpenWebUiBaseModelsForCredentialsCommand(
  authz: AuthzContext,
  input: OpenWebUiConnectionTest,
): Promise<{ id: string; name: string }[]> {
  authz.require("manage", "McpServer");
  const models = await createOpenWebUiClient({
    baseUrl: input.baseUrl,
    token: input.adminToken,
  }).listBaseModels();
  return models
    .filter(isChatBaseModel)
    .map((m) => ({ id: m.id, name: typeof m.name === "string" ? m.name : m.id }));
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

/**
 * Set up a connection's reverse-direction infrastructure (callback key + file
 * bridge + valves + forward-headers + default knowledge slash-commands). Run
 * once after creating a connection so it's immediately provision-ready.
 * Idempotent — safe to re-run.
 */
export function setupOpenWebUiConnectionCommand(authz: AuthzContext, id: string) {
  authz.require("manage", "McpServer");
  return withAudit(
    {
      action: "admin.openwebui_connection.setup",
      ...actorFields(authz),
      targetType: "openwebui_connection",
      targetId: id,
      params: { connectionId: id },
    },
    () => setupConnection(id),
  );
}

export function updateOpenWebUiProvisioningCommand(
  authz: AuthzContext,
  id: string,
  input: OpenWebUiProvisioning,
) {
  authz.require("manage", "McpServer");
  return withAudit(
    {
      action: "admin.openwebui_connection.update_provisioning",
      ...actorFields(authz),
      targetType: "openwebui_connection",
      targetId: id,
      params: { connectionId: id, ...input },
    },
    () =>
      updateProvisioning(id, {
        provisionPrompts: input.provisionPrompts,
        provisionBanner: input.provisionBanner,
      }),
  );
}

/**
 * Read the deployment-wide curated content: the effective values (overrides ??
 * coded defaults) plus the raw overrides (so the editor can show which fields are
 * customized vs default). Plain read, no audit.
 */
export async function loadOpenWebUiContentCommand(authz: AuthzContext) {
  authz.require("manage", "McpServer");
  const [effective, overrides] = await Promise.all([
    resolveOpenWebUiContent(),
    loadOpenWebUiContentOverrides(),
  ]);
  return { effective, overrides };
}

/** Upsert the deployment-wide curated content overrides (null fields reset to default). */
export function updateOpenWebUiContentCommand(authz: AuthzContext, input: OpenWebUiContentInput) {
  authz.require("manage", "McpServer");
  return withAudit(
    {
      action: "admin.openwebui_content.update",
      ...actorFields(authz),
      targetType: "openwebui_content",
      targetId: "singleton",
      params: input,
    },
    () => upsertOpenWebUiContentOverrides(input),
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
    async () => {
      // Deleting the connection would strand every bearer installed through
      // it — unpublish/unprovision the listed grants first.
      await assertConnectionHasNoBindings(id);
      return deleteConnection(id);
    },
  );
}
