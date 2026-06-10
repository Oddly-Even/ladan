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
import type { ApiKeySurface } from "@/lib/auth/surfaces";
import { OPEN_USER_POLICY } from "@/lib/auth/identity/policy";
import { slugify } from "@/lib/text/slug";
import type { ResourceAdapter } from "../resource-adapter";
import type { SpecApiKey } from "../spec";

type TActual = ApiKeyWithScope;

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const want = new Set(a);
  return b.every((x) => want.has(x));
}

/** Spec collections (slugs) → ids, dropping unknown slugs (plan validates refs). */
function specCollectionIds(
  s: SpecApiKey,
  ctx: { collectionIdBySlug(slug: string): string },
): string[] {
  return (s.collections ?? []).map((slug) => ctx.collectionIdBySlug(slug));
}

export const apiKeysAdapter: ResourceAdapter<SpecApiKey, TActual> = {
  type: "apiKeys",
  label: "api key",

  specKey: (s) => s.name,
  actualKey: (a) => a.name,

  list: (authz) => listApiKeysCommand(authz),

  fromDb: (a, ctx) => ({
    name: a.name,
    surfaces: a.surfaces.filter((s): s is Exclude<ApiKeySurface, "chat"> => s !== "chat"),
    ...(a.capabilities ? { capabilities: a.capabilities } : {}),
    ...(a.collectionIds.length > 0
      ? {
          collections: a.collectionIds
            .map((id) => ctx.collectionSlugById(id))
            .filter((slug): slug is string => Boolean(slug)),
        }
      : {}),
  }),

  diff: (s, a, ctx) => {
    const out: string[] = [];
    if (!sameSet(s.surfaces, a.surfaces)) out.push("surfaces");
    const wantCaps = s.capabilities ?? null;
    const haveCaps = a.capabilities ?? null;
    if ((wantCaps === null) !== (haveCaps === null)) out.push("capabilities");
    else if (wantCaps && haveCaps && !sameSet(wantCaps, haveCaps)) out.push("capabilities");
    if (!sameSet(specCollectionIds(s, ctx), a.collectionIds)) out.push("collections");
    return out;
  },

  create: async (authz, s, ctx, secrets) => {
    const collections = specCollectionIds(s, ctx);
    const { cleartext, ...row } = await createApiKeyCommand(authz, {
      name: s.name,
      surfaces: s.surfaces,
      capabilities: s.capabilities,
      collections: collections.length > 0 ? collections : undefined,
      origin: s.origin ?? "config",
      groupLabel: s.group,
      tags: s.tags,
    });
    secrets.record({
      resource: "api key",
      key: s.name,
      secret: cleartext,
      note: "store now — the token is not retrievable later",
    });
    // The declarative spec doesn't (yet) model the end-user policy or ABAC
    // bindings, so config-managed keys are always open on that plane.
    return {
      ...row,
      collectionIds: collections,
      capabilities: s.capabilities ?? null,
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
    const changed = apiKeysAdapter.diff(s, a, ctx).length > 0;
    if (changed) {
      const collections = specCollectionIds(s, ctx);
      row = await setApiKeyScopeCommand(authz, a.id, {
        surfaces: s.surfaces,
        capabilities: s.capabilities,
        collections: collections.length > 0 ? collections : undefined,
      });
    }
    return row;
  },

  delete: async (authz, a) => {
    await deleteApiKeyCommand(authz, a.id);
  },

  isExternallyManaged: () => false,
};
