/**
 * Unit coverage for the RBAC policy in `src/lib/auth/rbac.ts`. This is the
 * exact `can(action, subject)` matrix that the server gates
 * (`requireCan` / `requireCanApi` in `src/lib/auth/authz.ts`) evaluate, so
 * asserting it here proves the authorization decisions without standing up
 * the HTTP layer.
 */
import { describe, expect, it } from "vitest";

import { USER_ROLES, abilityForRole, defineAbilityFor, isUserRole } from "@/lib/auth/rbac";

const ADMIN_ONLY = ["Provider", "User", "ApiKey", "McpServer", "Recipe"] as const;
const KNOWLEDGE = ["Collection", "Source"] as const;
const WRITES = ["create", "update", "delete"] as const;

describe("defineAbilityFor — admin", () => {
  const a = defineAbilityFor("admin");
  it("can do everything", () => {
    expect(a.can("manage", "all")).toBe(true);
    for (const subject of [...ADMIN_ONLY, ...KNOWLEDGE, "Health", "AuditLog"] as const) {
      for (const action of ["read", "create", "update", "delete"] as const) {
        expect(a.can(action, subject)).toBe(true);
      }
    }
  });
});

describe("defineAbilityFor — editor", () => {
  const a = defineAbilityFor("editor");

  it("has full CRUD on knowledge (collections + sources)", () => {
    for (const subject of KNOWLEDGE) {
      expect(a.can("read", subject)).toBe(true);
      for (const action of WRITES) expect(a.can(action, subject)).toBe(true);
    }
  });

  it("can read observability surfaces", () => {
    expect(a.can("read", "Health")).toBe(true);
    expect(a.can("read", "AuditLog")).toBe(true);
  });

  it("cannot touch admin-only subjects at all", () => {
    for (const subject of ADMIN_ONLY) {
      for (const action of ["read", "create", "update", "delete", "manage"] as const) {
        expect(a.can(action, subject)).toBe(false);
      }
    }
  });
});

describe("defineAbilityFor — viewer", () => {
  const a = defineAbilityFor("viewer");

  it("can read knowledge + observability", () => {
    for (const subject of [...KNOWLEDGE, "Health", "AuditLog"] as const) {
      expect(a.can("read", subject)).toBe(true);
    }
  });

  it("cannot write knowledge", () => {
    for (const subject of KNOWLEDGE) {
      for (const action of WRITES) expect(a.can(action, subject)).toBe(false);
    }
  });

  it("cannot touch admin-only subjects at all", () => {
    for (const subject of ADMIN_ONLY) {
      for (const action of ["read", "create", "update", "delete", "manage"] as const) {
        expect(a.can(action, subject)).toBe(false);
      }
    }
  });
});

describe("abilityForRole", () => {
  it("memoizes a stable ability instance per role", () => {
    expect(abilityForRole("admin")).toBe(abilityForRole("admin"));
    expect(abilityForRole("editor")).not.toBe(abilityForRole("viewer"));
  });
});

describe("isUserRole", () => {
  it("accepts the three roles and rejects anything else", () => {
    for (const r of USER_ROLES) expect(isUserRole(r)).toBe(true);
    expect(isUserRole("superuser")).toBe(false);
    expect(isUserRole("")).toBe(false);
    expect(isUserRole(undefined)).toBe(false);
  });
});
