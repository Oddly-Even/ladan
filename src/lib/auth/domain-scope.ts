/**
 * Operator-plane domain scoping — the deny-by-default mechanism behind the
 * `scoped_editor` tier (department blast-radius containment, single-tenant).
 *
 * A `scoped_editor`'s administrative authority is confined to the collections
 * tagged with the `dept:*` keys they hold in `user_domain`. This module turns
 * "who is acting" into a concrete collection-id scope that the data layer
 * (reads) and the command layer (writes) enforce:
 *
 * - **readableIds** = collections in the operator's own domains ∪ **shared**
 *   collections (those bearing no `dept:*` tag). Shared org-wide knowledge stays
 *   visible to everyone.
 * - **writableIds** = collections in the operator's own domains ONLY. The
 *   asymmetry is deliberate: a scoped editor reads shared knowledge but cannot
 *   mutate it (only admins edit shared collections).
 *
 * `admin`/`editor`/`viewer` are globally unscoped (`{ unscoped: true }`) — the
 * filters below become no-ops for them. A `scoped_editor` with zero domains
 * resolves to empty sets, i.e. sees and touches nothing (fail closed).
 *
 * Resolved DB-fresh per request (cheap: non-scoped roles short-circuit before
 * any query) by the auth gates in `src/lib/auth/authz.ts`.
 */
import { type AnyColumn, and, eq, inArray, like, notExists, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection, resourceTag, userDomain } from "@/lib/db/schema";
import { listResourceIdsByTagKeys } from "@/lib/resource-tags";
import type { UserRole } from "@/lib/auth/rbac";

/** Tag-key namespace that marks a collection tag as an operator domain. */
export const DOMAIN_KEY_PREFIX = "dept:";

/** True when a collection tag key denotes an operator domain. */
export function isDomainKey(key: string): boolean {
  return key.startsWith(DOMAIN_KEY_PREFIX);
}

/**
 * Normalise a domain key to the `dept:*` namespace: trim, lowercase, and add the
 * prefix when absent (a typed `HR` becomes `dept:hr`). Returns `undefined` for a
 * blank input. Used wherever an operator supplies a domain freehand.
 */
export function normalizeDomainKey(key: string | undefined | null): string | undefined {
  const bare = (key ?? "").trim().toLowerCase();
  if (!bare) return undefined;
  return bare.startsWith(DOMAIN_KEY_PREFIX) ? bare : `${DOMAIN_KEY_PREFIX}${bare}`;
}

/**
 * A display label derived from a `dept:*` key (`dept:hr` → "Hr") — the fallback
 * used when auto-tagging a new collection into a domain. Operators can rename
 * the collection tag afterwards; the key is the stable identity.
 */
export function deriveDomainLabel(key: string): string {
  const bare = key.startsWith(DOMAIN_KEY_PREFIX) ? key.slice(DOMAIN_KEY_PREFIX.length) : key;
  return bare ? bare.charAt(0).toUpperCase() + bare.slice(1) : key;
}

export type DomainScope =
  | { unscoped: true }
  | {
      unscoped: false;
      /** The `dept:*` keys the operator owns (for the create picker + UI). */
      ownedDomainKeys: string[];
      /** Collections the operator may READ (own domains ∪ shared). */
      readableIds: Set<string>;
      /** Collections the operator may MUTATE (own domains only). */
      writableIds: Set<string>;
    };

/** The all-permissive scope. Use for admins, workers, and the MCP api-key path. */
export const UNSCOPED: DomainScope = { unscoped: true };

/**
 * Resolve the domain scope for an operator. Non-`scoped_editor` roles return
 * `UNSCOPED` without touching the DB. `domainKey` matches a
 * `resource_tag.key` (`resourceType='collection'`).
 */
export async function resolveDomainScope(principal: {
  id: string;
  role: UserRole;
}): Promise<DomainScope> {
  if (principal.role !== "scoped_editor") return UNSCOPED;

  const domainRows = await db
    .select({ key: userDomain.domainKey })
    .from(userDomain)
    .where(eq(userDomain.userId, principal.id));
  const ownedDomainKeys = domainRows.map((r) => r.key);

  const ownedIds =
    ownedDomainKeys.length > 0 ? await listResourceIdsByTagKeys("collection", ownedDomainKeys) : [];
  const writableIds = new Set(ownedIds);
  const sharedIds = await listSharedCollectionIds();
  const readableIds = new Set<string>([...writableIds, ...sharedIds]);

  return { unscoped: false, ownedDomainKeys, readableIds, writableIds };
}

/** Collection ids bearing no `dept:*` tag — the globally-shared knowledge. */
async function listSharedCollectionIds(): Promise<string[]> {
  const rows = await db
    .select({ id: collection.id })
    .from(collection)
    .where(
      notExists(
        db
          .select({ one: sql`1` })
          .from(resourceTag)
          .where(
            and(
              eq(resourceTag.resourceType, "collection"),
              eq(resourceTag.resourceId, collection.id),
              like(resourceTag.key, `${DOMAIN_KEY_PREFIX}%`),
            ),
          ),
      ),
    );
  return rows.map((r) => r.id);
}

/**
 * A WHERE condition clamping `idColumn` to the operator's scope, or `undefined`
 * when unscoped (drizzle treats an `undefined` condition as no filter). An
 * empty scoped set yields `FALSE` (deny-all), which is the fail-closed default
 * for a scoped operator with no matching collections. Pass `access: "write"`
 * to clamp to `writableIds`, `"read"` (default) for `readableIds`.
 */
export function collectionScopeFilter(
  scope: DomainScope,
  idColumn: AnyColumn,
  access: "read" | "write" = "read",
): SQL | undefined {
  if (scope.unscoped) return undefined;
  const ids = access === "write" ? scope.writableIds : scope.readableIds;
  if (ids.size === 0) return sql`false`;
  return inArray(idColumn, [...ids]);
}

/** True when the operator may READ this collection id (or is unscoped). */
export function canReadCollection(scope: DomainScope, collectionId: string): boolean {
  return scope.unscoped || scope.readableIds.has(collectionId);
}

/** True when the operator may MUTATE this collection id (or is unscoped). */
export function canWriteCollection(scope: DomainScope, collectionId: string): boolean {
  return scope.unscoped || scope.writableIds.has(collectionId);
}
