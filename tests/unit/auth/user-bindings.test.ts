import { describe, expect, it } from "vitest";
import { resolveBoundTagKeys, type ApiKeyUserBinding } from "@/lib/auth/identity/bindings";
import type { CallerIdentity } from "@/lib/auth/oauth/types";

function subject(over: Partial<CallerIdentity> = {}): CallerIdentity {
  return {
    sub: "u",
    email: "u@x.se",
    name: null,
    preferredUsername: null,
    issuer: "forwarded:eneo",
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

const BINDINGS: ApiKeyUserBinding[] = [
  { claimType: "role", claimValue: "hr-admin", tagKey: "hr" },
  { claimType: "role", claimValue: "employee", tagKey: "public" },
  { claimType: "group", claimValue: "socialtjanst", tagKey: "social" },
];

describe("resolveBoundTagKeys", () => {
  it("selects tag keys for matching role claims", () => {
    expect(resolveBoundTagKeys(BINDINGS, subject({ roles: ["hr-admin"] }))).toEqual(["hr"]);
  });

  it("selects tag keys for matching group claims", () => {
    expect(resolveBoundTagKeys(BINDINGS, subject({ groups: ["socialtjanst"] }))).toEqual([
      "social",
    ]);
  });

  it("matches case-insensitively and unions role + group", () => {
    expect(
      resolveBoundTagKeys(BINDINGS, subject({ roles: ["HR-Admin"], groups: ["SocialTjanst"] })),
    ).toEqual(["hr", "social"]);
  });

  it("returns [] for a null subject and for no matches", () => {
    expect(resolveBoundTagKeys(BINDINGS, null)).toEqual([]);
    expect(resolveBoundTagKeys(BINDINGS, subject({ roles: ["unknown"] }))).toEqual([]);
  });

  it("does not cross role/group dimensions", () => {
    // 'socialtjanst' is a group binding — presenting it as a role must not match.
    expect(resolveBoundTagKeys(BINDINGS, subject({ roles: ["socialtjanst"] }))).toEqual([]);
  });
});
