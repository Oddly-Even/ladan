/**
 * Pure per-grant end-user policy evaluation. The resolver
 * (`src/lib/mcp/mcp-servers.ts`) loads a grant's `UserPolicy`, resolves the
 * subject (forwarded header or verified JWT), and calls `evaluateUserPolicy`.
 * A failing verdict maps to a `ResolveMcpServerFailure`:
 *   - `subject_required`  → 401 (no/insufficient subject when one is required)
 *   - `subject_forbidden` → 403 (subject presented but denied)
 *
 * Claim-based, never row-based: the end-user need not exist in Ladan.
 */
import ipaddr from "ipaddr.js";
import type { CallerIdentity, IdentityAssurance } from "@/lib/auth/oauth/types";
import { normalizeEmail } from "./normalize";
import type { HeaderProfile } from "./header-profiles";

export type UserPolicy = {
  /** Read forwarded identity headers for `forwardedHeaderProfile`. */
  trustForwardedUser: boolean;
  forwardedHeaderProfile: HeaderProfile | null;
  /** Reject calls that present no end-user. */
  requireUser: boolean;
  /** Minimum assurance the subject must meet. */
  minAssurance: IdentityAssurance;
  /** Exact-email allowlist; null/empty = no email-allow constraint. */
  allowEmails: string[] | null;
  /** Email-domain allowlist (matched on the part after `@`); null/empty = none. */
  allowDomains: string[] | null;
  /** Exact-email denylist; always wins over allow rules. */
  denyEmails: string[] | null;
  /** Allowed Eneo tenant id OR name; null/empty = any tenant. */
  allowedTenants: string[] | null;
  /** Source-IP CIDR allowlist (IPv4/IPv6); null/empty = any IP. */
  ipAllowCidrs: string[] | null;
};

export type PolicyVerdict =
  | { ok: true }
  | { ok: false; code: "subject_required" | "subject_forbidden"; message: string };

const ASSURANCE_RANK: Record<IdentityAssurance, number> = {
  none: 0,
  asserted: 1,
  verified: 2,
};

const OK: PolicyVerdict = { ok: true };
const required = (message: string): PolicyVerdict => ({
  ok: false,
  code: "subject_required",
  message,
});
const forbidden = (message: string): PolicyVerdict => ({
  ok: false,
  code: "subject_forbidden",
  message,
});

function nonEmpty(list: string[] | null): string[] | null {
  return list && list.length > 0 ? list : null;
}

/** Whether `ip` falls inside any CIDR in `cidrs`. Malformed inputs never match. */
export function ipInAnyCidr(ip: string | null, cidrs: string[]): boolean {
  if (ip === null) return false;
  let addr: ReturnType<typeof ipaddr.parse>;
  try {
    addr = ipaddr.parse(ip);
  } catch {
    return false;
  }
  for (const cidr of cidrs) {
    try {
      const [range, bits] = ipaddr.parseCIDR(cidr);
      // ipaddr.js throws on cross-kind match (v4 addr vs v6 range), so guard.
      if (range.kind() === addr.kind() && addr.match(range, bits)) return true;
    } catch {
      // ignore malformed CIDR entry
    }
  }
  return false;
}

export function evaluateUserPolicy(
  subject: CallerIdentity | null,
  policy: UserPolicy,
  sourceIp: string | null,
): PolicyVerdict {
  // 1. Network gate — independent of the subject. A grant bound to a proxy's
  //    egress CIDR refuses anything off-path (the strongest mitigation for the
  //    asserted/header tier).
  const cidrs = nonEmpty(policy.ipAllowCidrs);
  if (cidrs && !ipInAnyCidr(sourceIp, cidrs)) {
    return forbidden("source ip not in the grant's allowlist");
  }

  const needsSubject = policy.requireUser || ASSURANCE_RANK[policy.minAssurance] > 0;

  // 2. No subject presented.
  if (subject === null) {
    return needsSubject ? required("this grant requires an authenticated end-user") : OK;
  }

  // 3. Assurance floor.
  if (ASSURANCE_RANK[subject.assurance] < ASSURANCE_RANK[policy.minAssurance]) {
    return forbidden(
      `end-user assurance '${subject.assurance}' is below the required '${policy.minAssurance}'`,
    );
  }

  const email = normalizeEmail(subject.email);

  // 4. Denylist always wins.
  const deny = nonEmpty(policy.denyEmails);
  if (deny && email !== null && deny.map((e) => e.toLowerCase()).includes(email)) {
    return forbidden("end-user email is denied for this grant");
  }

  // 5. Allowlist (email OR domain). If either list is set, the subject must
  //    match one of them.
  const allowEmails = nonEmpty(policy.allowEmails);
  const allowDomains = nonEmpty(policy.allowDomains);
  if (allowEmails || allowDomains) {
    const domain = email !== null ? email.slice(email.lastIndexOf("@") + 1) : null;
    const emailOk =
      allowEmails !== null &&
      email !== null &&
      allowEmails.map((e) => e.toLowerCase()).includes(email);
    const domainOk =
      allowDomains !== null &&
      domain !== null &&
      domain.length > 0 &&
      allowDomains.map((d) => d.toLowerCase().replace(/^@/, "")).includes(domain);
    if (!emailOk && !domainOk) {
      return forbidden("end-user is not in the grant's allowlist");
    }
  }

  // 6. Tenant allowlist (Eneo multi-tenant → Ladan single-tenant boundary).
  const tenants = nonEmpty(policy.allowedTenants);
  if (tenants) {
    const wanted = new Set(tenants.map((t) => t.toLowerCase()));
    const id = subject.tenant?.id?.toLowerCase() ?? null;
    const name = subject.tenant?.name?.toLowerCase() ?? null;
    if (!((id !== null && wanted.has(id)) || (name !== null && wanted.has(name)))) {
      return forbidden("end-user tenant is not allowed for this grant");
    }
  }

  return OK;
}

/** The all-permissive policy — what a grant with no end-user config evaluates as. */
export const OPEN_USER_POLICY: UserPolicy = {
  trustForwardedUser: false,
  forwardedHeaderProfile: null,
  requireUser: false,
  minAssurance: "none",
  allowEmails: null,
  allowDomains: null,
  denyEmails: null,
  allowedTenants: null,
  ipAllowCidrs: null,
};
