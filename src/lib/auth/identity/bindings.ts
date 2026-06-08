/**
 * Pure ABAC binding resolution (the end-user plane's attribute axis). Given a
 * grant's role/group → collection-tag bindings and a resolved subject, compute
 * the set of collection `tagKey`s the subject is entitled to. The DB layer
 * (`src/lib/auth/api-keys.ts`) turns those tag keys into collection ids and
 * intersects them with the grant's ceiling — bindings only ever NARROW.
 */
import type { CallerIdentity } from "@/lib/auth/oauth/types";

export type UserBindingClaimType = "role" | "group";

export type ApiKeyUserBinding = {
  claimType: UserBindingClaimType;
  claimValue: string;
  tagKey: string;
};

/**
 * The collection tag keys a subject's role/group claims select from `bindings`.
 * Matching is case-insensitive. Returns `[]` for a null subject (no claims to
 * match) — the caller decides what an unmapped subject gets via
 * `unmappedUserAccess`.
 */
export function resolveBoundTagKeys(
  bindings: ApiKeyUserBinding[],
  subject: CallerIdentity | null,
): string[] {
  if (subject === null) return [];
  const roles = new Set(subject.roles.map((r) => r.toLowerCase()));
  const groups = new Set(subject.groups.map((g) => g.toLowerCase()));
  const out: string[] = [];
  const seen = new Set<string>();
  for (const b of bindings) {
    const pool = b.claimType === "role" ? roles : groups;
    if (pool.has(b.claimValue.toLowerCase()) && !seen.has(b.tagKey)) {
      seen.add(b.tagKey);
      out.push(b.tagKey);
    }
  }
  return out;
}
