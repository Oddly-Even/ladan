/**
 * `argProblemHint` augments a tool's arg-validation error: it surfaces keys the
 * caller invented (zod silently strips them) with the expected set, plus the two
 * recurring shape mistakes (UUID id on a slug-keyed op; spec without the wrapper).
 */
import { describe, expect, it } from "vitest";
import { argProblemHint } from "@/lib/mcp/arg-hints";

describe("argProblemHint", () => {
  it("flags an invented key and lists the expected set", () => {
    const h = argProblemHint(["spec", "prune", "confirm"], { config: {} });
    expect(h).toContain("unexpected argument(s) `config`");
    expect(h).toContain("expected: `spec`, `prune`, `confirm`");
    expect(h).toContain("under a `spec` key");
  });

  it("flags a spec passed at the top level instead of under `spec`", () => {
    const h = argProblemHint(["spec", "prune", "confirm"], { version: 1, mcpServers: [] });
    expect(h).toContain("unexpected argument(s) `version`, `mcpServers`");
    expect(h).toContain("under a `spec` key");
  });

  it("hints slug-not-id for a slug-keyed op called with a UUID id", () => {
    const h = argProblemHint(["slug", "name"], { id: "6002d9b7" });
    expect(h).toContain("unexpected argument(s) `id`");
    expect(h).toContain("keyed by `slug`");
    expect(h).toContain("not the UUID `id`");
  });

  it("returns null when the args match the schema keys", () => {
    expect(argProblemHint(["slug", "name"], { slug: "x", name: "y" })).toBeNull();
    expect(argProblemHint(["spec", "prune", "confirm"], { spec: {}, confirm: true })).toBeNull();
  });

  it("ignores non-object args", () => {
    expect(argProblemHint(["slug"], undefined)).toBeNull();
    expect(argProblemHint(["slug"], "nope")).toBeNull();
  });
});
