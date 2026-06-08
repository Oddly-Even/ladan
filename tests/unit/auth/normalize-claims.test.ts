import { describe, expect, it } from "vitest";
import { getClaimByPath, normalizeEmail, normalizeNameList } from "@/lib/auth/identity/normalize";

describe("normalizeNameList", () => {
  it("splits a comma-separated string (eneo X-Eneo-Role shape)", () => {
    expect(normalizeNameList("hr-admin, employee ,  viewer")).toEqual([
      "hr-admin",
      "employee",
      "viewer",
    ]);
  });

  it("splits on spaces and semicolons too", () => {
    expect(normalizeNameList("a b;c")).toEqual(["a", "b", "c"]);
  });

  it("takes a string array as-is, dropping non-strings and empties", () => {
    expect(normalizeNameList(["a", "", "b", 3 as unknown as string])).toEqual(["a", "b"]);
  });

  it("dedupes while preserving first-seen order", () => {
    expect(normalizeNameList(["x", "y", "x"])).toEqual(["x", "y"]);
  });

  it("returns [] for null/undefined/object", () => {
    expect(normalizeNameList(null)).toEqual([]);
    expect(normalizeNameList(undefined)).toEqual([]);
    expect(normalizeNameList({ a: 1 })).toEqual([]);
  });
});

describe("getClaimByPath", () => {
  it("reads a flat claim", () => {
    expect(getClaimByPath({ groups: ["a"] }, "groups")).toEqual(["a"]);
  });

  it("reads a nested claim (Keycloak realm_access.roles)", () => {
    expect(getClaimByPath({ realm_access: { roles: ["r"] } }, "realm_access.roles")).toEqual(["r"]);
  });

  it("returns undefined for a missing segment or traversal into a non-object", () => {
    expect(getClaimByPath({ a: 1 }, "a.b")).toBeUndefined();
    expect(getClaimByPath({}, "x")).toBeUndefined();
    expect(getClaimByPath({ a: 1 }, "")).toBeUndefined();
  });
});

describe("normalizeEmail", () => {
  it("lowercases and trims", () => {
    expect(normalizeEmail("  Alice@Example.COM ")).toBe("alice@example.com");
  });

  it("returns null for empty/non-string", () => {
    expect(normalizeEmail("")).toBeNull();
    expect(normalizeEmail("   ")).toBeNull();
    expect(normalizeEmail(null)).toBeNull();
    expect(normalizeEmail(undefined)).toBeNull();
  });
});
