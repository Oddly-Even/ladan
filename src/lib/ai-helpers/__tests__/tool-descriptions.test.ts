import { describe, expect, it } from "vitest";
import { buildToolDescriptionPrompt } from "@/lib/ai-helpers/tool-descriptions";

describe("buildToolDescriptionPrompt", () => {
  it("includes knowledge collection boundaries and source URLs", () => {
    const { prompt, system } = buildToolDescriptionPrompt({
      templateId: "knowledge",
      templateName: "Knowledge search",
      serverName: "Parks MCP",
      serverSlug: "parks",
      toolName: "search_knowledge",
      toolKind: "search_knowledge",
      toolTitle: "Search knowledge",
      defaultDescription: "Semantic search over a knowledge collection.",
      parameterValues: { collections: ["parks"] },
      collections: [
        {
          slug: "parks",
          name: "Parks and recreation",
          crawlTypes: ["crawl"],
          sourceUrls: ["https://example.test/parks"],
        },
      ],
    });

    expect(system).toMatch(/MCP tool descriptions/);
    expect(prompt).toContain("Parks MCP (/mcp/parks)");
    expect(prompt).toContain("Parks and recreation (parks)");
    expect(prompt).toContain("https://example.test/parks");
    expect(prompt).toContain("when to use it and when not to use it");
  });

  it("falls back cleanly when no source context is available", () => {
    const { prompt } = buildToolDescriptionPrompt({
      templateId: "grounding",
      templateName: "Chat grounding",
      serverName: "Grounding",
      serverSlug: "grounding",
      toolName: "get_chat_grounding",
      toolKind: "grounding",
      toolTitle: "Get chat grounding",
      defaultDescription: "Returns date and organization-specific context.",
      parameterValues: { organizationName: "Oddly Even AB" },
      collections: [],
    });

    expect(prompt).toContain("No collection/source context is available");
    expect(prompt).toContain("Oddly Even AB");
  });
});
