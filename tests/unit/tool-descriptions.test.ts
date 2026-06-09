/**
 * Unit coverage for the localized operator-facing MCP tool-description catalog.
 * Pure lookup — no DB. These are the plain-language blurbs shown on the grant
 * "Verktyg" tab, distinct from the English wire prompts in TOOL_KIND_METADATA.
 */
import { describe, expect, it } from "vitest";
import {
  OPERATOR_DESCRIPTION_KINDS,
  operatorToolDescription,
} from "@/lib/mcp/i18n/tool-descriptions";
import { TOOL_KIND_METADATA } from "@/lib/mcp/tools/tool-metadata";

describe("operatorToolDescription", () => {
  it("localizes the search_knowledge description", () => {
    expect(operatorToolDescription("search_knowledge", "sv")).toContain("kunskapsytans");
    expect(operatorToolDescription("search_knowledge", "en")).toContain("collection's content");
  });

  it("has both an sv and an en description for every catalogued kind", () => {
    for (const kind of OPERATOR_DESCRIPTION_KINDS) {
      expect(operatorToolDescription(kind, "sv"), `missing sv description for ${kind}`).toBeTypeOf(
        "string",
      );
      expect(operatorToolDescription(kind, "en"), `missing en description for ${kind}`).toBeTypeOf(
        "string",
      );
    }
  });

  it("covers every metadata-backed tool kind", () => {
    for (const kind of Object.keys(TOOL_KIND_METADATA)) {
      expect(operatorToolDescription(kind, "sv"), `missing sv description for ${kind}`).toBeTypeOf(
        "string",
      );
      expect(operatorToolDescription(kind, "en"), `missing en description for ${kind}`).toBeTypeOf(
        "string",
      );
    }
  });

  it("does not return the engineered English wire prompt", () => {
    // The operator blurb must be its own short copy, never the long LLM prompt.
    const wire = TOOL_KIND_METADATA.search_knowledge!.defaultDescription;
    expect(operatorToolDescription("search_knowledge", "en")).not.toBe(wire);
  });

  it("returns undefined for kinds without a catalog entry (e.g. management_op)", () => {
    expect(operatorToolDescription("management_op", "sv")).toBeUndefined();
    expect(operatorToolDescription("management_op", "en")).toBeUndefined();
  });
});
