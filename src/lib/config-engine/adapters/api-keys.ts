/**
 * API-key adapter. Natural key = name, but `api_key.name` is NOT unique in the
 * DB — the plan layer enforces uniqueness across live rows. The token is never
 * exported (spec emits no `tokenRef`) and never rotated by apply: `createApiKey`
 * always mints a fresh secret on create, and update only touches name/scope.
 * The one-time cleartext from create is dropped here — surfacing new tokens
 * needs an apply-level secrets channel the parent owns.
 */
import {
  createApiKeyCommand,
  deleteApiKeyCommand,
  listApiKeysCommand,
  setApiKeyScopeCommand,
  updateApiKeyCommand,
} from "@/lib/commands/api-keys";
import type { ApiKeyWithScope } from "@/lib/auth/api-keys";
import { OPEN_USER_POLICY } from "@/lib/auth/identity/policy";
import { slugify } from "@/lib/text/slug";
import type { ResourceAdapter } from "../resource-adapter";
import type { SpecApiKey } from "../spec";

type TActual = ApiKeyWithScope;

export const apiKeysAdapter: ResourceAdapter<SpecApiKey, TActual> = {
  type: "apiKeys",
  label: "api key",

  specKey: (s) => s.name,
  actualKey: (a) => a.name,

  list: (authz) => listApiKeysCommand(authz),

  fromDb: (a, ctx) => ({
    name: a.name,
    scopeKind: a.scopeKind,
    mcpServers: a.mcpServerIds
      .map((id) => ctx.mcpServerSlugById(id))
      .filter((slug): slug is string => Boolean(slug)),
    apiAccess: a.apiAccess,
  }),

  diff: (s, a, ctx) => {
    const out: string[] = [];
    if (s.apiAccess !== a.apiAccess) out.push("apiAccess");
    if (s.scopeKind !== a.scopeKind) out.push("scopeKind");
    if (scopeMembersDiffer(s, a, ctx)) out.push("mcpServers");
    return out;
  },

  create: async (authz, s, ctx, secrets) => {
    const mcpServerIds =
      s.scopeKind === "restricted" ? s.mcpServers.map((slug) => ctx.mcpServerIdBySlug(slug)) : [];
    const grouping = {
      origin: s.origin ?? "config",
      groupLabel: s.group,
      tags: s.tags,
    };
    const input =
      s.scopeKind === "restricted"
        ? {
            name: s.name,
            scopeKind: "restricted" as const,
            mcpServerIds,
            apiAccess: s.apiAccess,
            ...grouping,
          }
        : { name: s.name, scopeKind: "all" as const, apiAccess: s.apiAccess, ...grouping };
    const { cleartext, ...row } = await createApiKeyCommand(authz, input);
    secrets.record({
      resource: "api key",
      key: s.name,
      secret: cleartext,
      note: "store now — the token is not retrievable later",
    });
    // The declarative spec doesn't (yet) model the collection/capability
    // ceilings or the end-user policy, so config-managed keys are always
    // unrestricted on those axes.
    return {
      ...row,
      scopeKind: s.scopeKind,
      mcpServerIds,
      collectionIds: [],
      capabilities: null,
      tags: (s.tags ?? []).map((label) => ({
        key: slugify(label, "tag"),
        label,
        kind: "user" as const,
      })),
      userPolicy: OPEN_USER_POLICY,
      bindings: [],
    };
  },

  update: async (authz, s, a, ctx) => {
    let row: TActual = a;
    if (s.name !== a.name) {
      const updated = await updateApiKeyCommand(authz, a.id, { name: s.name });
      row = { ...a, ...updated };
    }
    const scopeChanged =
      s.scopeKind !== a.scopeKind || s.apiAccess !== a.apiAccess || scopeMembersDiffer(s, a, ctx);
    if (scopeChanged) {
      const mcpServerIds =
        s.scopeKind === "restricted" ? s.mcpServers.map((slug) => ctx.mcpServerIdBySlug(slug)) : [];
      row = await setApiKeyScopeCommand(
        authz,
        a.id,
        s.scopeKind === "restricted"
          ? { scopeKind: "restricted", mcpServerIds, apiAccess: s.apiAccess }
          : { scopeKind: "all", apiAccess: s.apiAccess },
      );
    }
    return row;
  },

  delete: async (authz, a) => {
    await deleteApiKeyCommand(authz, a.id);
  },

  isExternallyManaged: () => false,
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
