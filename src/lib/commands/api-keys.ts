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
  assertCollectionsExist,
  createApiKey,
  deleteApiKey,
  listApiKeys,
  loadApiKeyWithScope,
  resolveApiKeyCeiling,
  revokeApiKey,
  rotateApiKey,
  setApiKeyScope,
  updateApiKey,
} from "@/lib/auth/api-keys";
import { CAPABILITIES, type Capability } from "@/lib/mcp/tools/capabilities";
import { actorFields } from "./audit";

const NameSchema = z.string().min(1).max(120);

/**
 * The two caller-scope axes (collections + capabilities), shared by create and
 * set-scope. Both narrow only: omit `collections` for "all collections", omit
 * `capabilities` for "all capabilities". They compose with the server axis
 * (scopeKind / mcpServerIds) — a key can be server-`all` yet collection-scoped.
 */
const CollectionsField = z
  .array(z.string().uuid())
  .optional()
  .describe(
    "Collection-id ceiling. Omit for all collections; otherwise the key's retrieval is clamped to exactly these.",
  );
const CapabilitiesField = z
  .array(z.enum(CAPABILITIES))
  .min(1)
  .optional()
  .describe(
    "Capability-bundle ceiling (knowledge, deep_retrieve, overview, file_workbench, feeds, eservices). Omit for all capabilities. file_workbench is all-or-nothing (includes upload, Q&A, summarize, tables, audio).",
  );
const ToolExposureField = z
  .enum(["flat", "discovery", "code"])
  .optional()
  .describe(
    "How MCP tools are exposed to this integration: 'flat' (default) lists every tool up front — the broadest client compatibility; 'discovery' exposes only search_tools/load_tools so the model loads tools on demand (good for large surfaces; needs a client that supports tools/list_changed); 'code' exposes search_docs/run_code so the model orchestrates the tools by writing sandboxed JS (most token-efficient for large tool sets). Omit for 'flat'.",
  );

export const ApiKeyCreateSchema = z.discriminatedUnion("scopeKind", [
  z.object({
    name: NameSchema,
    scopeKind: z.literal("all"),
    apiAccess: z.boolean(),
    collections: CollectionsField,
    capabilities: CapabilitiesField,
    toolExposure: ToolExposureField,
  }),
  z.object({
    name: NameSchema,
    scopeKind: z.literal("restricted"),
    mcpServerIds: z.array(z.string().uuid()).min(1),
    apiAccess: z.boolean(),
    collections: CollectionsField,
    capabilities: CapabilitiesField,
    toolExposure: ToolExposureField,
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
  collections: CollectionsField,
  capabilities: CapabilitiesField,
  toolExposure: ToolExposureField,
};

export const ApiKeyUpdateSchema = z.object({ name: NameSchema.optional() });
export const ApiKeyUpdateShape = ApiKeyUpdateSchema.shape;
export type ApiKeyUpdateInput = z.infer<typeof ApiKeyUpdateSchema>;

export const ApiKeyScopeSchema = z.discriminatedUnion("scopeKind", [
  z.object({
    scopeKind: z.literal("all"),
    apiAccess: z.boolean(),
    collections: CollectionsField,
    capabilities: CapabilitiesField,
    toolExposure: ToolExposureField,
  }),
  z.object({
    scopeKind: z.literal("restricted"),
    mcpServerIds: z.array(z.string().uuid()).min(1),
    apiAccess: z.boolean(),
    collections: CollectionsField,
    capabilities: CapabilitiesField,
    toolExposure: ToolExposureField,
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
  collections: CollectionsField,
  capabilities: CapabilitiesField,
  toolExposure: ToolExposureField,
};

/**
 * Creator-ceiling attenuation ("Anna can't grant salaries"): when the *calling*
 * credential is itself a scoped api-key, a newly minted/edited child scope must
 * be ⊆ the caller's own collection + capability ceiling. Operators (UI) and
 * unscoped/admin keys are unrestricted. This is the server-side gate behind the
 * UI's picker narrowing — defense-in-depth so a scoped key can never mint a
 * broader one (which would also be a privilege-escalation hole).
 */
async function assertWithinCallerCeiling(
  authz: AuthzContext,
  child: { collections?: string[]; capabilities?: Capability[] },
): Promise<void> {
  if (authz.actorKind !== "api-key" || !authz.actorRef) return;
  const parent = await resolveApiKeyCeiling(authz.actorRef);
  if (parent.collectionIds !== null) {
    const childCols = child.collections ?? [];
    if (childCols.length === 0) {
      throw new Error(
        "a collection-scoped api key cannot mint a key with unrestricted collections",
      );
    }
    const allowed = new Set(parent.collectionIds);
    const outside = childCols.filter((id) => !allowed.has(id));
    if (outside.length > 0) {
      throw new Error(`collection(s) outside the minting key's ceiling: ${outside.join(", ")}`);
    }
  }
  if (parent.capabilities !== null) {
    const childCaps = child.capabilities ?? [];
    if (childCaps.length === 0) {
      throw new Error(
        "a capability-scoped api key cannot mint a key with unrestricted capabilities",
      );
    }
    const allowed = new Set(parent.capabilities);
    const outside = childCaps.filter((c) => !allowed.has(c));
    if (outside.length > 0) {
      throw new Error(`capabilit(ies) outside the minting key's ceiling: ${outside.join(", ")}`);
    }
  }
}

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
        ...(input.collections ? { collections: input.collections } : {}),
        ...(input.capabilities ? { capabilities: input.capabilities } : {}),
        ...(input.toolExposure ? { toolExposure: input.toolExposure } : {}),
      },
    },
    async () => {
      await assertCollectionsExist(input.collections ?? []);
      await assertWithinCallerCeiling(authz, {
        collections: input.collections,
        capabilities: input.capabilities,
      });
      return createApiKey(
        input.scopeKind === "restricted"
          ? {
              name: input.name,
              scopeKind: "restricted",
              mcpServerIds: input.mcpServerIds,
              apiAccess: input.apiAccess,
              collectionIds: input.collections,
              capabilities: input.capabilities,
              toolExposure: input.toolExposure,
            }
          : {
              name: input.name,
              scopeKind: "all",
              apiAccess: input.apiAccess,
              collectionIds: input.collections,
              capabilities: input.capabilities,
              toolExposure: input.toolExposure,
            },
      );
    },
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
      await assertCollectionsExist(input.collections ?? []);
      await assertWithinCallerCeiling(authz, {
        collections: input.collections,
        capabilities: input.capabilities,
      });
      const updated = await setApiKeyScope(id, {
        scopeKind: input.scopeKind,
        mcpServerIds: input.scopeKind === "restricted" ? input.mcpServerIds : [],
        apiAccess: input.apiAccess,
        // Both axes are a full replace from the UI/MCP caller — pass through
        // even when empty/absent so clearing a scope works (empty array ⇒
        // unrestricted collections; `null` capabilities ⇒ all capabilities).
        collectionIds: input.collections ?? [],
        capabilities: input.capabilities ?? null,
        // Full replace too: omitting resets to the default flat exposure.
        toolExposure: input.toolExposure ?? "flat",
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
