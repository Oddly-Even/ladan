/**
 * Pure-function coverage for the tri-state resolution rule used by
 * both the request resolver and the PRM endpoints. The contract:
 *   - `NULL` row → inherit deployment defaults
 *   - `[]` row → explicit "no scope check" override
 *   - `[...]` row → replace (NOT additive)
 */
import { describe, expect, it } from "vitest";
import { resolveEffectiveScopes } from "@/lib/auth/oauth/resolve-scopes";

describe("resolveEffectiveScopes — tri-state per-server scope resolution", () => {
  it("inherits the deployment default when the row is NULL", () => {
    expect(resolveEffectiveScopes(null, ["mcp:basic"])).toEqual(["mcp:basic"]);
    expect(resolveEffectiveScopes(undefined, ["mcp:basic"])).toEqual(["mcp:basic"]);
  });

  it("inherits an empty default cleanly (no default → no requirement)", () => {
    expect(resolveEffectiveScopes(null, [])).toEqual([]);
  });

  it("treats an explicit empty array as a `disable scope checks` override", () => {
    expect(resolveEffectiveScopes([], ["mcp:basic"])).toEqual([]);
  });

  it("replaces the default with the row's list (no merge)", () => {
    expect(resolveEffectiveScopes(["mcp:admin"], ["mcp:basic"])).toEqual(["mcp:admin"]);
  });

  it("returns a copy — mutating the result must not affect inputs", () => {
    const row = ["mcp:admin"];
    const out = resolveEffectiveScopes(row, ["mcp:basic"]);
    out.push("mcp:rogue");
    expect(row).toEqual(["mcp:admin"]);
  });
});
