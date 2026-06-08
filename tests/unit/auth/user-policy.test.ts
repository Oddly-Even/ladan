import { describe, expect, it } from "vitest";
import {
  evaluateUserPolicy,
  ipInAnyCidr,
  OPEN_USER_POLICY,
  type UserPolicy,
} from "@/lib/auth/identity/policy";
import type { CallerIdentity, IdentityAssurance } from "@/lib/auth/oauth/types";

function subject(over: Partial<CallerIdentity> = {}): CallerIdentity {
  return {
    sub: "u-1",
    email: "alice@example.com",
    name: "Alice",
    preferredUsername: null,
    issuer: "forwarded:openwebui",
    scopes: [],
    roles: [],
    groups: [],
    tenant: null,
    assurance: "asserted",
    source: "forwarded_header",
    raw: {},
    ...over,
  };
}

function policy(over: Partial<UserPolicy> = {}): UserPolicy {
  return { ...OPEN_USER_POLICY, ...over };
}

describe("evaluateUserPolicy", () => {
  it("open policy admits a machine call (no subject)", () => {
    expect(evaluateUserPolicy(null, policy(), null).ok).toBe(true);
  });

  it("requireUser with no subject → subject_required (401-mapped)", () => {
    const v = evaluateUserPolicy(null, policy({ requireUser: true }), null);
    expect(v).toMatchObject({ ok: false, code: "subject_required" });
  });

  it("minAssurance>none with no subject → subject_required", () => {
    const v = evaluateUserPolicy(null, policy({ minAssurance: "asserted" }), null);
    expect(v).toMatchObject({ ok: false, code: "subject_required" });
  });

  it("asserted subject fails a verified floor → subject_forbidden (403-mapped)", () => {
    const v = evaluateUserPolicy(
      subject({ assurance: "asserted" }),
      policy({ minAssurance: "verified" }),
      null,
    );
    expect(v).toMatchObject({ ok: false, code: "subject_forbidden" });
  });

  it("verified subject satisfies a verified floor", () => {
    expect(
      evaluateUserPolicy(
        subject({ assurance: "verified" }),
        policy({ minAssurance: "verified" }),
        null,
      ).ok,
    ).toBe(true);
  });

  it("denylist wins over everything", () => {
    const v = evaluateUserPolicy(
      subject({ email: "alice@example.com" }),
      policy({ allowDomains: ["example.com"], denyEmails: ["alice@example.com"] }),
      null,
    );
    expect(v).toMatchObject({ ok: false, code: "subject_forbidden" });
  });

  it("domain allowlist admits a matching subject and rejects others", () => {
    expect(
      evaluateUserPolicy(
        subject({ email: "x@kommun.se" }),
        policy({ allowDomains: ["kommun.se"] }),
        null,
      ).ok,
    ).toBe(true);
    expect(
      evaluateUserPolicy(
        subject({ email: "x@gmail.com" }),
        policy({ allowDomains: ["kommun.se"] }),
        null,
      ),
    ).toMatchObject({ ok: false, code: "subject_forbidden" });
  });

  it("email allowlist matches case-insensitively", () => {
    expect(
      evaluateUserPolicy(
        subject({ email: "Alice@Example.com" }),
        policy({ allowEmails: ["alice@example.com"] }),
        null,
      ).ok,
    ).toBe(true);
  });

  it("tenant allowlist matches id or name, rejects others", () => {
    const eneo = subject({ tenant: { id: "t-42", name: "Storstad" } });
    expect(evaluateUserPolicy(eneo, policy({ allowedTenants: ["t-42"] }), null).ok).toBe(true);
    expect(evaluateUserPolicy(eneo, policy({ allowedTenants: ["Storstad"] }), null).ok).toBe(true);
    expect(evaluateUserPolicy(eneo, policy({ allowedTenants: ["other"] }), null)).toMatchObject({
      ok: false,
      code: "subject_forbidden",
    });
  });

  it("ip allowlist gates regardless of subject", () => {
    expect(
      evaluateUserPolicy(subject(), policy({ ipAllowCidrs: ["10.0.0.0/8"] }), "10.1.2.3").ok,
    ).toBe(true);
    expect(
      evaluateUserPolicy(subject(), policy({ ipAllowCidrs: ["10.0.0.0/8"] }), "192.168.1.1"),
    ).toMatchObject({ ok: false, code: "subject_forbidden" });
    // No source ip but a CIDR gate set → forbidden.
    expect(evaluateUserPolicy(subject(), policy({ ipAllowCidrs: ["10.0.0.0/8"] }), null).ok).toBe(
      false,
    );
  });
});

describe("ipInAnyCidr", () => {
  it("matches IPv4 and IPv6 ranges", () => {
    expect(ipInAnyCidr("10.1.2.3", ["10.0.0.0/8"])).toBe(true);
    expect(ipInAnyCidr("2001:db8::1", ["2001:db8::/32"])).toBe(true);
    expect(ipInAnyCidr("192.168.0.1", ["10.0.0.0/8"])).toBe(false);
  });

  it("does not match a v4 address against a v6 range (no throw)", () => {
    expect(ipInAnyCidr("10.1.2.3", ["2001:db8::/32"])).toBe(false);
  });

  it("ignores malformed input", () => {
    expect(ipInAnyCidr("not-an-ip", ["10.0.0.0/8"])).toBe(false);
    expect(ipInAnyCidr("10.1.2.3", ["garbage"])).toBe(false);
    expect(ipInAnyCidr(null, ["10.0.0.0/8"])).toBe(false);
  });
});

describe("assurance ranking sanity", () => {
  it("none < asserted < verified", () => {
    const order: IdentityAssurance[] = ["none", "asserted", "verified"];
    // Each higher floor rejects the rank below it but admits its own.
    for (let i = 1; i < order.length; i++) {
      const floor = order[i];
      const below = order[i - 1];
      expect(
        evaluateUserPolicy(subject({ assurance: below }), policy({ minAssurance: floor }), null).ok,
      ).toBe(false);
      expect(
        evaluateUserPolicy(subject({ assurance: floor }), policy({ minAssurance: floor }), null).ok,
      ).toBe(true);
    }
  });
});
