import { describe, expect, it } from "vitest";

import { resolveToolDescriptionOverridePolicy } from "@/lib/mcp/templates/description-policy";

describe("resolveToolDescriptionOverridePolicy", () => {
  it("does not allow description overrides unless a template tool opts in", () => {
    expect(
      resolveToolDescriptionOverridePolicy({
        kind: "apps_demo_greeting",
      }),
    ).toEqual({
      enabled: false,
      helperGeneration: false,
    });
  });

  it("allows helper-backed descriptions for explicit opt-in tools", () => {
    expect(
      resolveToolDescriptionOverridePolicy({
        kind: "search_knowledge",
        collections: ["parks"],
        descriptionOverride: { enabled: true, helperGeneration: true },
      }),
    ).toEqual({
      enabled: true,
      helperGeneration: true,
    });
  });
});
