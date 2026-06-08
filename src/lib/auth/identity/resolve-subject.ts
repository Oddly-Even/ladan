/**
 * Resolve an end-user `CallerIdentity` from forwarded HTTP headers, for a
 * grant that has opted into `trustForwardedUser` with a chosen profile. This
 * is the `asserted` assurance tier — only as strong as the bearer's secrecy +
 * network boundary (see docs/end-user-auth.md threat model). The
 * cryptographically `verified` path lives in `../oauth/verify.ts`; both
 * produce the same `CallerIdentity` shape so policy + ABAC never branch on
 * source.
 */
import type { CallerIdentity } from "@/lib/auth/oauth/types";
import { normalizeEmail, normalizeNameList } from "./normalize";
import { HEADER_PROFILE_MAPS, type HeaderProfile } from "./header-profiles";

function header(req: Request, name: string | null): string | null {
  if (name === null) return null;
  const v = req.headers.get(name);
  return v != null && v.trim().length > 0 ? v.trim() : null;
}

/**
 * Returns a `CallerIdentity` (assurance `asserted`) when the request carries
 * at least one identifying header (email or id) for the profile, else `null`
 * (no subject asserted). `tenant` is populated only when the profile carries
 * tenant headers (eneo).
 */
export function resolveForwardedSubject(
  req: Request,
  profile: HeaderProfile,
): CallerIdentity | null {
  const map = HEADER_PROFILE_MAPS[profile];
  const email = normalizeEmail(header(req, map.email));
  const id = header(req, map.id);
  const sub = id ?? email;
  // No identifying header → nothing was asserted.
  if (sub === null) return null;

  const tenantId = header(req, map.tenantId);
  const tenantName = header(req, map.tenantName);
  const tenant =
    tenantId !== null || tenantName !== null ? { id: tenantId, name: tenantName } : null;

  return {
    sub,
    email,
    name: header(req, map.name),
    preferredUsername: header(req, map.preferredUsername),
    issuer: `forwarded:${profile}`,
    scopes: [],
    roles: normalizeNameList(header(req, map.roles)),
    groups: normalizeNameList(header(req, map.groups)),
    tenant,
    assurance: "asserted",
    source: "forwarded_header",
    raw: {},
  };
}
