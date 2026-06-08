/**
 * Shared normalization for end-user identity claims, used by BOTH the OAuth2
 * JWT verifier (`../oauth/verify.ts`) and the forwarded-header resolver
 * (`./resolve-subject.ts`). Keeping it here means roles/groups arrive in the
 * same shape (a deduped, trimmed `string[]`) regardless of source — so the
 * policy engine and ABAC bindings never branch on where identity came from.
 */

/**
 * Coerce a role/group claim value into a clean list of names. Accepts:
 *   - a delimited string (comma / space / semicolon) — eneo emits
 *     comma-separated roles, OIDC scopes are space-delimited, etc.
 *   - an array of strings (the common OIDC `groups` / `roles` shape).
 * Anything else → `[]`. Values are trimmed, empties dropped, deduped (order
 * preserved).
 */
export function normalizeNameList(value: unknown): string[] {
  const raw: string[] = [];
  if (typeof value === "string") {
    raw.push(...value.split(/[,;\s]+/));
  } else if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === "string") raw.push(item);
    }
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const trimmed = item.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/**
 * Read a possibly-nested claim by dot-path (e.g. `realm_access.roles` for
 * Keycloak, or just `groups`). Returns `undefined` if any segment is missing
 * or a non-object is traversed into.
 */
export function getClaimByPath(payload: Record<string, unknown>, path: string): unknown {
  if (path.length === 0) return undefined;
  let current: unknown = payload;
  for (const segment of path.split(".")) {
    if (current == null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

/** Normalize an email for comparison: lowercased + trimmed. Null/empty → null. */
export function normalizeEmail(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}
