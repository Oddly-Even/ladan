/**
 * Unit coverage for `authzFromActor` — the seam that lets the management MCP
 * tools build an `AuthzContext` from the resolved caller. Pure (rbac + audit
 * types only, no DB).
 */
import { describe, expect, it } from "vitest";
import { authzFromActor, AuthzError, type ToolCallerActor } from "@/lib/auth/authz-context";

describe("authzFromActor", () => {
  it("operator gets an ability for their role", () => {
    const admin = authzFromActor({ kind: "operator", userId: "u1", role: "admin" });
    expect(admin.actorKind).toBe("operator");
    expect(admin.actorRef).toBe("u1");
    expect(admin.ability.can("manage", "McpServer")).toBe(true);
    expect(() => admin.require("manage", "McpServer")).not.toThrow();

    const viewer = authzFromActor({ kind: "operator", userId: "u2", role: "viewer" });
    expect(viewer.ability.can("read", "Collection")).toBe(true);
    expect(viewer.ability.can("manage", "McpServer")).toBe(false);
    expect(() => viewer.require("manage", "McpServer")).toThrow(AuthzError);
  });

  it("an api-key actor carries admin authority", () => {
    const key = authzFromActor({ kind: "api-key", apiKeyId: "k1", capabilities: null });
    expect(key.actorKind).toBe("api-key");
    expect(key.actorRef).toBe("k1");
    expect(key.ability.can("manage", "User")).toBe(true);
    expect(key.ability.can("manage", "ApiKey")).toBe(true);
  });

  it("requireCapability is explicit-only for api-key actors", () => {
    const carried = authzFromActor(
      { kind: "api-key", apiKeyId: "k1", capabilities: ["management"] },
      { requireCapability: "management" },
    );
    expect(carried.ability.can("manage", "ApiKey")).toBe(true);

    // A null (all-implicit) scope never confers an explicit-only capability.
    expect(() =>
      authzFromActor(
        { kind: "api-key", apiKeyId: "k1", capabilities: null },
        { requireCapability: "management" },
      ),
    ).toThrow(AuthzError);
    expect(() =>
      authzFromActor(
        { kind: "api-key", apiKeyId: "k1", capabilities: ["knowledge"] },
        { requireCapability: "management" },
      ),
    ).toThrow(AuthzError);

    // Operators are role-gated, not capability-gated.
    const operator = authzFromActor(
      { kind: "operator", userId: "u1", role: "admin" },
      { requireCapability: "management" },
    );
    expect(operator.ability.can("manage", "ApiKey")).toBe(true);
  });

  it("rejects oauth callers (v1) and a missing actor — fail safe", () => {
    const oauth: ToolCallerActor = { kind: "oauth", sub: "abc" };
    expect(() => authzFromActor(oauth)).toThrow(AuthzError);
    expect(() => authzFromActor(null)).toThrow(AuthzError);
    expect(() => authzFromActor(undefined)).toThrow(AuthzError);
  });
});
