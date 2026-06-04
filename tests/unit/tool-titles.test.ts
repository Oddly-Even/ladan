/**
 * Unit coverage for the localized MCP tool-title catalog. Pure lookup — no DB.
 */
import { describe, expect, it } from "vitest";
import { defaultToolTitle } from "@/lib/mcp/i18n/tool-titles";
import { TOOL_KIND_METADATA } from "@/lib/mcp/tools/tool-metadata";

describe("defaultToolTitle", () => {
  it("localizes the ask_user title", () => {
    expect(defaultToolTitle("ask_user", "sv")).toBe("Fråga användaren om mer information");
    expect(defaultToolTitle("ask_user", "en")).toBe("Ask the user a multiple-choice question");
  });

  it("sources English titles for metadata-backed kinds from TOOL_KIND_METADATA", () => {
    for (const [kind, meta] of Object.entries(TOOL_KIND_METADATA)) {
      expect(defaultToolTitle(kind, "en")).toBe(meta.defaultTitle);
    }
  });

  it("has a Swedish title for every English-titled kind", () => {
    const enKinds = [
      ...Object.keys(TOOL_KIND_METADATA),
      "ask_user",
      "apps_demo_greeting",
      "get_document",
      "browse_documents",
      "list_recent_changes",
      "search_eservices",
      "search_feeds",
      "search_docs",
      "run_code",
      "search_tools",
      "load_tools",
    ];
    for (const kind of enKinds) {
      expect(defaultToolTitle(kind, "sv"), `missing sv title for ${kind}`).toBeTypeOf("string");
    }
  });

  it("returns undefined for kinds without a catalog entry (e.g. management_op)", () => {
    expect(defaultToolTitle("management_op", "sv")).toBeUndefined();
    expect(defaultToolTitle("management_op", "en")).toBeUndefined();
  });
});
