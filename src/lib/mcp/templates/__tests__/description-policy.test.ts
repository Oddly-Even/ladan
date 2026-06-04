import { describe, expect, it } from "vitest";

// Side-effect import FIRST: populate the registry before the barrel's
// materialize→provisioning→registration cycle is re-entered (see
// tool-capabilities.test.ts).
import "@/mcp-templates";
import { assertUniqueTemplateToolNames, getMcpTemplate } from "@/lib/mcp/templates";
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

describe("assertUniqueTemplateToolNames (save-path guard)", () => {
  const knowledge = getMcpTemplate("knowledge")!;

  it("rejects a tool enabled without its required model", () => {
    // This runs on the update path (updateMcpServerParameters → here) via
    // materialize, so it doubles as the guard that a save can never persist an
    // 'enabled but unconfigured' config that would break the live /mcp/{slug}.
    expect(() =>
      assertUniqueTemplateToolNames(knowledge, {
        collections: ["parks"],
        enable_overview: true,
      }),
    ).toThrow(/overview_model_id/);
  });

  it("accepts an enabled tool once its model is set", () => {
    expect(() =>
      assertUniqueTemplateToolNames(knowledge, {
        collections: ["parks"],
        enable_overview: true,
        overview_model_id: "00000000-0000-0000-0000-000000000000",
      }),
    ).not.toThrow();
  });
});
