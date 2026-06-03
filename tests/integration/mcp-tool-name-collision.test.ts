/**
 * Within-server tool-name collision guard. Template-materialized tool names had
 * no uniqueness check (only freeform rows + gateway-composed names did). Now
 * that file intake is a reusable bundle any template can opt into, a template
 * could emit two tools with the same name — `assertUniqueTemplateToolNames`
 * rejects that at provision/save.
 */
import { describe, expect, it } from "vitest";
import "@/mcp-templates";
import { registerMcpTemplate } from "@/lib/mcp/templates/registry";
import { assertUniqueTemplateToolNames } from "@/lib/mcp/templates/description-policy";
import { createMcpServerFromTemplate } from "@/lib/mcp/mcp-servers";
import type { McpTemplate } from "@/lib/mcp/templates/types";

// A deliberately broken template that materializes two tools with the same
// default wire name ("ask_user").
const COLLIDING_TEMPLATE: McpTemplate = {
  id: "collision-test",
  name: "Collision test",
  description: "Intentionally emits two same-named tools (test only).",
  parameters: {},
  materialize: () => [{ kind: "ask_user" }, { kind: "ask_user" }],
};
registerMcpTemplate(COLLIDING_TEMPLATE);

describe("template tool-name collision", () => {
  it("assertUniqueTemplateToolNames throws on a duplicate", () => {
    expect(() => assertUniqueTemplateToolNames(COLLIDING_TEMPLATE, {})).toThrow(
      /duplicate tool name/,
    );
  });

  it("createMcpServerFromTemplate rejects a colliding template before insert", async () => {
    await expect(
      createMcpServerFromTemplate({
        slug: "collision-server",
        name: "Collision server",
        templateId: "collision-test",
        parameterValues: {},
        auth: { mode: "none" },
      }),
    ).rejects.toThrow(/duplicate tool name/);
  });
});
