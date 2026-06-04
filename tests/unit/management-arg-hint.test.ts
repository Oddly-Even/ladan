/**
 * `argHint` turns the two recurring agent mistakes (UUID `id` on a slug-keyed
 * op; a spec without the `spec` wrapper) into self-correcting error messages.
 */
import { describe, expect, it } from "vitest";
import { argHint } from "@/lib/mcp/tools/management/build";
import { MANAGEMENT_OPS } from "@/lib/mcp/tools/management/registry";

function op(name: string) {
  const found = MANAGEMENT_OPS.find((o) => o.name === name);
  if (!found) throw new Error(`management op ${name} not found`);
  return found;
}

describe("argHint", () => {
  it("hints slug-not-id when a slug-keyed op is called with a UUID id", () => {
    expect(argHint(op("get_mcp_server"), { id: "6002d9b7-1507-403a" })).toMatch(/keyed by `slug`/);
    expect(argHint(op("update_mcp_server"), { id: "x" })).toMatch(/not the UUID `id`/);
    expect(argHint(op("delete_mcp_server"), { id: "x" })).toMatch(/keyed by `slug`/);
  });

  it("does not hint when slug is supplied", () => {
    expect(argHint(op("get_mcp_server"), { slug: "hudiksvall" })).toBeNull();
  });

  it("hints the spec wrapper when apply/plan_config is missing spec", () => {
    expect(argHint(op("apply_config"), { version: 1 })).toMatch(/under a `spec` key/);
    expect(argHint(op("apply_config"), { config: {} })).toMatch(/under a `spec` key/);
    expect(argHint(op("plan_config"), {})).toMatch(/under a `spec` key/);
  });

  it("does not hint when spec is present", () => {
    expect(argHint(op("apply_config"), { spec: { version: 1 } })).toBeNull();
  });
});
