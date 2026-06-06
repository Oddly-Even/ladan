/**
 * API-key adapter. Natural key = name, but `api_key.name` is NOT unique in the
 * DB — the plan layer enforces uniqueness across live rows (and the authoring
 * transforms reject duplicate names). The token is never exported (spec emits no
 * `tokenRef`) and never rotated by apply: `createApiKey` always mints a fresh
 * secret on create, and update only touches name/scope. The one-time cleartext
 * from create is surfaced via the apply-level `secrets` sink so the operator can
 * copy it from the promote result.
 */
import {
  createApiKeyCommand,
  deleteApiKeyCommand,
  listApiKeysCommand,
  setApiKeyScopeCommand,
  updateApiKeyCommand,
} from "@/lib/commands/api-keys";
import type { ApiKeyWithScope } from "@/lib/auth/api-keys";
import type { ResourceAdapter } from "../resource-adapter";
import type { SpecApiKey } from "../spec";

type TActual = ApiKeyWithScope;

export const apiKeysAdapter: ResourceAdapter<SpecApiKey, TActual> = {
  type: "apiKeys",
  label: "api key",

  specKey: (s) => s.name,
  actualKey: (a) => a.name,

  list: (authz) => listApiKeysCommand(authz),

  refs: (s) => [
    ...(s.scopeKind === "restricted"
      ? s.mcpServers.map((slug) => ({ type: "mcpServers" as const, key: slug }))
      : []),
    ...s.collections.map((slug) => ({ type: "collections" as const, key: slug })),
  ],

  fromDb: (a, ctx) => ({
    name: a.name,
    scopeKind: a.scopeKind,
    mcpServers: a.mcpServerIds
      .map((id) => ctx.mcpServerSlugById(id))
      .filter((slug): slug is string => Boolean(slug)),
    apiAccess: a.apiAccess,
    collections: a.collectionIds
      .map((id) => ctx.collectionSlugById(id))
      .filter((slug): slug is string => Boolean(slug)),
    capabilities: a.capabilities ?? [],
    toolExposure: a.toolExposure,
  }),

  diff: (s, a, ctx) => {
    const out: string[] = [];
    if (s.apiAccess !== a.apiAccess) out.push("apiAccess");
    if (s.scopeKind !== a.scopeKind) out.push("scopeKind");
    if (scopeMembersDiffer(s, a, ctx)) out.push("mcpServers");
    if (collectionsDiffer(s, a, ctx)) out.push("collections");
    if (capabilitiesDiffer(s, a)) out.push("capabilities");
    if (s.toolExposure !== a.toolExposure) out.push("toolExposure");
    return out;
  },

  create: async (authz, s, ctx, secrets) => {
    const mcpServerIds =
      s.scopeKind === "restricted" ? s.mcpServers.map((slug) => ctx.mcpServerIdBySlug(slug)) : [];
    const collectionIds = s.collections.map((slug) => ctx.collectionIdBySlug(slug));
    const ceiling = {
      collections: collectionIds.length > 0 ? collectionIds : undefined,
      capabilities: s.capabilities.length > 0 ? s.capabilities : undefined,
      toolExposure: s.toolExposure,
    };
    const input =
      s.scopeKind === "restricted"
        ? {
            name: s.name,
            scopeKind: "restricted" as const,
            mcpServerIds,
            apiAccess: s.apiAccess,
            ...ceiling,
          }
        : { name: s.name, scopeKind: "all" as const, apiAccess: s.apiAccess, ...ceiling };
    const { cleartext, ...row } = await createApiKeyCommand(authz, input);
    secrets.record({
      resource: "api key",
      key: s.name,
      secret: cleartext,
      note: "store now — the token is not retrievable later",
    });
    return {
      ...row,
      scopeKind: s.scopeKind,
      mcpServerIds,
      collectionIds,
      capabilities: s.capabilities.length > 0 ? s.capabilities : null,
    };
  },

  update: async (authz, s, a, ctx) => {
    let row: TActual = a;
    if (s.name !== a.name) {
      const updated = await updateApiKeyCommand(authz, a.id, { name: s.name });
      row = { ...a, ...updated };
    }
    const scopeChanged =
      s.scopeKind !== a.scopeKind ||
      s.apiAccess !== a.apiAccess ||
      scopeMembersDiffer(s, a, ctx) ||
      collectionsDiffer(s, a, ctx) ||
      capabilitiesDiffer(s, a) ||
      s.toolExposure !== a.toolExposure;
    if (scopeChanged) {
      const mcpServerIds =
        s.scopeKind === "restricted" ? s.mcpServers.map((slug) => ctx.mcpServerIdBySlug(slug)) : [];
      const collectionIds = s.collections.map((slug) => ctx.collectionIdBySlug(slug));
      const ceiling = {
        collections: collectionIds.length > 0 ? collectionIds : undefined,
        capabilities: s.capabilities.length > 0 ? s.capabilities : undefined,
        toolExposure: s.toolExposure,
      };
      row = await setApiKeyScopeCommand(
        authz,
        a.id,
        s.scopeKind === "restricted"
          ? { scopeKind: "restricted", mcpServerIds, apiAccess: s.apiAccess, ...ceiling }
          : { scopeKind: "all", apiAccess: s.apiAccess, ...ceiling },
      );
    }
    return row;
  },

  delete: async (authz, a) => {
    await deleteApiKeyCommand(authz, a.id);
  },
};

function scopeMembersDiffer(
  s: SpecApiKey,
  a: TActual,
  ctx: { mcpServerSlugById(id: string): string | undefined },
): boolean {
  const want = new Set(s.mcpServers);
  const have = new Set(a.mcpServerIds.map((id) => ctx.mcpServerSlugById(id)).filter(Boolean));
  return want.size !== have.size || [...want].some((slug) => !have.has(slug));
}

function collectionsDiffer(
  s: SpecApiKey,
  a: TActual,
  ctx: { collectionSlugById(id: string): string | undefined },
): boolean {
  const want = new Set(s.collections);
  const have = new Set(a.collectionIds.map((id) => ctx.collectionSlugById(id)).filter(Boolean));
  return want.size !== have.size || [...want].some((slug) => !have.has(slug));
}

function capabilitiesDiffer(s: SpecApiKey, a: TActual): boolean {
  // `[]` in the spec and `null` on the row both mean "unrestricted".
  const want = new Set(s.capabilities);
  const have = new Set(a.capabilities ?? []);
  return want.size !== have.size || [...want].some((c) => !have.has(c));
}
