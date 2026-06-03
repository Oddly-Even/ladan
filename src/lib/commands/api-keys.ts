/**
 * API-key commands — shared controller for `src/app/actions/api-keys.ts` and
 * the management MCP tools. The validation schemas are discriminated unions
 * (scopeKind), so they can't be a flat MCP `inputSchema`; the `*WireShape`
 * constants give the management tool a flat shape while the union stays the
 * authoritative validator both adapters parse with.
 */
import { z } from "@/lib/openapi/zod";
import { withAudit } from "@/lib/audit/audited";
import type { AuthzContext } from "@/lib/auth/authz-context";
import {
  createApiKey,
  deleteApiKey,
  listApiKeys,
  loadApiKeyWithScope,
  revokeApiKey,
  rotateApiKey,
  setApiKeyScope,
  updateApiKey,
} from "@/lib/auth/api-keys";
import { actorFields } from "./audit";

const NameSchema = z.string().min(1).max(120);

export const ApiKeyCreateSchema = z.discriminatedUnion("scopeKind", [
  z.object({ name: NameSchema, scopeKind: z.literal("all"), apiAccess: z.boolean() }),
  z.object({
    name: NameSchema,
    scopeKind: z.literal("restricted"),
    mcpServerIds: z.array(z.string().uuid()).min(1),
    apiAccess: z.boolean(),
  }),
]);
export type ApiKeyCreateInput = z.infer<typeof ApiKeyCreateSchema>;

/** Flat wire shape for the management tool; the union above is the validator. */
export const ApiKeyCreateWireShape = {
  name: NameSchema,
  scopeKind: z.enum(["all", "restricted"]),
  mcpServerIds: z
    .array(z.string().uuid())
    .optional()
    .describe("Required (≥1) when scopeKind is 'restricted'; omit for 'all'."),
  apiAccess: z.boolean().describe("Whether the key may call the REST API in addition to MCP."),
};

export const ApiKeyUpdateSchema = z.object({ name: NameSchema.optional() });
export const ApiKeyUpdateShape = ApiKeyUpdateSchema.shape;
export type ApiKeyUpdateInput = z.infer<typeof ApiKeyUpdateSchema>;

export const ApiKeyScopeSchema = z.discriminatedUnion("scopeKind", [
  z.object({ scopeKind: z.literal("all"), apiAccess: z.boolean() }),
  z.object({
    scopeKind: z.literal("restricted"),
    mcpServerIds: z.array(z.string().uuid()).min(1),
    apiAccess: z.boolean(),
  }),
]);
export type ApiKeyScopeInput = z.infer<typeof ApiKeyScopeSchema>;

export const ApiKeyScopeWireShape = {
  scopeKind: z.enum(["all", "restricted"]),
  mcpServerIds: z
    .array(z.string().uuid())
    .optional()
    .describe("Required (≥1) when scopeKind is 'restricted'; omit for 'all'."),
  apiAccess: z.boolean(),
};

export function listApiKeysCommand(authz: AuthzContext) {
  authz.require("manage", "ApiKey");
  return listApiKeys();
}

export function loadApiKeyCommand(authz: AuthzContext, id: string) {
  authz.require("manage", "ApiKey");
  return loadApiKeyWithScope(id);
}

export function createApiKeyCommand(authz: AuthzContext, input: ApiKeyCreateInput) {
  authz.require("manage", "ApiKey");
  return withAudit(
    {
      action: "admin.api_key.create",
      ...actorFields(authz),
      targetType: "api_key",
      params: {
        name: input.name,
        scopeKind: input.scopeKind,
        apiAccess: input.apiAccess,
        ...(input.scopeKind === "restricted" ? { mcpServerIds: input.mcpServerIds } : {}),
      },
    },
    () =>
      createApiKey(
        input.scopeKind === "restricted"
          ? {
              name: input.name,
              scopeKind: "restricted",
              mcpServerIds: input.mcpServerIds,
              apiAccess: input.apiAccess,
            }
          : { name: input.name, scopeKind: "all", apiAccess: input.apiAccess },
      ),
  );
}

export function updateApiKeyCommand(authz: AuthzContext, id: string, input: ApiKeyUpdateInput) {
  authz.require("manage", "ApiKey");
  return withAudit(
    {
      action: "admin.api_key.update",
      ...actorFields(authz),
      targetType: "api_key",
      targetId: id,
      params: input,
    },
    async () => {
      const updated = await updateApiKey(id, input);
      if (!updated) throw new Error(`api_key ${id} not found`);
      return updated;
    },
  );
}

export function setApiKeyScopeCommand(authz: AuthzContext, id: string, input: ApiKeyScopeInput) {
  authz.require("manage", "ApiKey");
  return withAudit(
    {
      action: "admin.api_key.set_scope",
      ...actorFields(authz),
      targetType: "api_key",
      targetId: id,
      params: input,
    },
    async () => {
      const updated = await setApiKeyScope(id, {
        scopeKind: input.scopeKind,
        mcpServerIds: input.scopeKind === "restricted" ? input.mcpServerIds : [],
        apiAccess: input.apiAccess,
      });
      if (!updated) throw new Error(`api_key ${id} not found`);
      return updated;
    },
  );
}

export function rotateApiKeyCommand(authz: AuthzContext, id: string) {
  authz.require("manage", "ApiKey");
  return withAudit(
    {
      action: "admin.api_key.rotate",
      ...actorFields(authz),
      targetType: "api_key",
      targetId: id,
      params: { id },
    },
    async () => {
      const rotated = await rotateApiKey(id);
      if (!rotated) throw new Error(`api_key ${id} not found`);
      return rotated;
    },
  );
}

export function revokeApiKeyCommand(authz: AuthzContext, id: string) {
  authz.require("manage", "ApiKey");
  return withAudit(
    {
      action: "admin.api_key.revoke",
      ...actorFields(authz),
      targetType: "api_key",
      targetId: id,
      params: { id },
    },
    async () => {
      const revoked = await revokeApiKey(id);
      if (!revoked) throw new Error(`api_key ${id} not found or already revoked`);
      return revoked;
    },
  );
}

export function deleteApiKeyCommand(authz: AuthzContext, id: string) {
  authz.require("manage", "ApiKey");
  return withAudit(
    {
      action: "admin.api_key.delete",
      ...actorFields(authz),
      targetType: "api_key",
      targetId: id,
      params: { id },
    },
    async () => {
      const ok = await deleteApiKey(id);
      return { found: ok };
    },
  );
}
