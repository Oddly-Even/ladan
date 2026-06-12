import { describe, expect, it } from "vitest";
import {
  type CatalogEntry,
  FULL_LIST_THRESHOLD,
  buildCatalog,
  catalogFallbackText,
} from "@/lib/mcp/catalog-rank";
import type { ToolDefinition } from "@/lib/mcp/types";

function entry(name: string, description: string, group?: string): CatalogEntry {
  return { name, description, ...(group ? { group } : {}), tokens: [] };
}

function toolDef(name: string, group?: string): ToolDefinition {
  return {
    name,
    title: name,
    description: `${name} description`,
    ...(group ? { group } : {}),
    inputSchema: {},
    register() {},
  };
}

describe("buildCatalog", () => {
  it("carries the tool's group onto the catalog entry", () => {
    const catalog = buildCatalog([toolDef("a", "sources"), toolDef("b")]);
    expect(catalog[0]?.group).toBe("sources");
    expect(catalog[1]?.group).toBeUndefined();
  });
});

describe("catalogFallbackText", () => {
  it("lists every tool with the first sentence of its description for small catalogs", () => {
    const catalog = [
      entry("search_knowledge", "Semantic search over a knowledge collection. Pass a query."),
      entry("qa", "Ask a question against uploaded files."),
    ];
    const text = catalogFallbackText(catalog);
    expect(text).toContain("- search_knowledge: Semantic search over a knowledge collection.");
    expect(text).not.toContain("Pass a query");
    expect(text).toContain("- qa: Ask a question against uploaded files.");
  });

  it("digests per group above the full-list threshold", () => {
    const catalog = [
      ...Array.from({ length: 10 }, (_, i) =>
        entry(`source_op_${i}`, "Manage sources.", "sources"),
      ),
      ...Array.from({ length: 8 }, (_, i) => entry(`key_op_${i}`, "Manage keys.", "api-keys")),
    ];
    expect(catalog.length).toBeGreaterThan(FULL_LIST_THRESHOLD);
    const text = catalogFallbackText(catalog);
    expect(text).toContain(
      "- api-keys (8 tools): key_op_0, key_op_1, key_op_2, key_op_3, key_op_4, …",
    );
    expect(text).toContain("- sources (10 tools):");
    // Digest lines, not one line per tool.
    expect(text.split("\n")).toHaveLength(2);
  });

  it("buckets ungrouped tools under 'other' in the digest", () => {
    const catalog = [
      ...Array.from({ length: 16 }, (_, i) => entry(`grouped_${i}`, "Grouped.", "g")),
      entry("loner", "No group."),
    ];
    const text = catalogFallbackText(catalog);
    expect(text).toContain("- other (1 tool): loner");
  });

  it("handles an empty catalog", () => {
    expect(catalogFallbackText([])).toBe("This server has no tools.");
  });
});
