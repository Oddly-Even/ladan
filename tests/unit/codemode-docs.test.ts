/**
 * Unit coverage for the code-mode docs generator (Zod shape → TS interface
 * blocks). Pure functions — no DB. Asserts the args rendering for the construct
 * set the MCP tool schemas use, and the namespace grouping that mirrors the
 * gateway's `<member>__<tool>` prefixes.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { argsTypeFromShape, jsonSchemaToTs } from "@/lib/codemode/zod-to-ts";
import {
  renderCatalogSummary,
  renderCodemodeApi,
  renderSymbolIndex,
  renderToolSignature,
} from "@/lib/codemode/catalog-docs";

describe("argsTypeFromShape", () => {
  it("renders the search_knowledge shape (string/enum/optional-number/nested array)", () => {
    const shape = {
      query: z.string().min(1).max(512).describe("topic to retrieve"),
      mode: z.enum(["precise", "broad"]).default("broad"),
      top_k: z.number().int().min(1).max(25).optional(),
      filters: z.object({ types: z.array(z.enum(["file", "web_page"])).optional() }).optional(),
    };
    const ts = argsTypeFromShape(shape)!;
    expect(ts).toContain("/** topic to retrieve */");
    expect(ts).toContain("query: string;");
    // default + optional both read as optional in the input view.
    expect(ts).toContain('mode?: "precise" | "broad";');
    expect(ts).toContain("top_k?: number;");
    expect(ts).toContain('types?: Array<"file" | "web_page">;');
  });

  it("returns null for an empty shape", () => {
    expect(argsTypeFromShape({})).toBeNull();
  });

  it("renders booleans and required vs optional", () => {
    const ts = argsTypeFromShape({ a: z.boolean(), b: z.string().optional() })!;
    expect(ts).toContain("a: boolean;");
    expect(ts).toContain("b?: string;");
  });
});

describe("jsonSchemaToTs", () => {
  it("renders nullable as a union", () => {
    expect(jsonSchemaToTs({ type: ["string", "null"] })).toBe("string | null");
  });
  it("renders a record from additionalProperties", () => {
    expect(jsonSchemaToTs({ type: "object", additionalProperties: { type: "number" } })).toBe(
      "Record<string, number>",
    );
  });
});

describe("renderToolSignature", () => {
  it("namespaces a gateway-prefixed tool", () => {
    const out = renderToolSignature({
      name: "wiki__search_knowledge",
      description: "Search the wiki.",
      inputSchema: { query: z.string() },
    });
    expect(out).toContain("declare namespace codemode {");
    expect(out).toContain("namespace wiki {");
    expect(out).toContain("function search_knowledge(args: {");
    expect(out).toContain("/** Search the wiki. */");
  });

  it("renders an un-prefixed tool flat", () => {
    const out = renderToolSignature({ name: "ping", description: "Ping.", inputSchema: {} });
    expect(out).toContain("function ping(): Promise<unknown>;");
    expect(out).not.toContain("namespace ping");
  });

  it("renders a typed object return from an output schema", () => {
    const out = renderToolSignature({
      name: "wiki__get_count",
      description: "Get a count.",
      inputSchema: {},
      outputSchema: z.object({ count: z.number(), label: z.string() }),
    });
    expect(out).toContain("function get_count(): Promise<{");
    expect(out).toContain("count: number;");
    expect(out).toContain("label: string;");
  });

  it("renders an array return from an output schema", () => {
    const out = renderToolSignature({
      name: "wiki__list_things",
      description: "List things.",
      inputSchema: {},
      outputSchema: z.array(z.object({ id: z.string() })),
    });
    expect(out).toContain("function list_things(): Promise<Array<{");
    expect(out).toContain("id: string;");
    expect(out).toContain("}>>;");
  });
});

describe("renderCatalogSummary", () => {
  it("lists every tool as one line: codemode.member.fn — description", () => {
    const out = renderCatalogSummary([
      {
        name: "management__create_collection",
        description: "Create a collection.",
        inputSchema: {},
      },
      {
        name: "management__list_collections",
        description: "List all collections.",
        inputSchema: {},
      },
    ]);
    expect(out).toContain("- codemode.management.create_collection — Create a collection.");
    expect(out).toContain("- codemode.management.list_collections — List all collections.");
    // one line per tool
    expect(out.split("\n")).toHaveLength(2);
  });
});

describe("renderSymbolIndex", () => {
  it("groups names by member, one line per namespace, no signatures", () => {
    const out = renderSymbolIndex([
      { name: "wiki__search_knowledge", description: "Search.", inputSchema: { q: z.string() } },
      { name: "wiki__deep_retrieve", description: "Deep.", inputSchema: {} },
      { name: "feeds__search_feeds", description: "Feeds.", inputSchema: {} },
    ]);
    expect(out).toContain("- codemode.wiki: search_knowledge, deep_retrieve");
    expect(out).toContain("- codemode.feeds: search_feeds");
    expect(out).not.toContain("function");
    expect(out.split("\n")).toHaveLength(2);
  });

  it("lists un-namespaced tools on their own line", () => {
    const out = renderSymbolIndex([{ name: "ping", description: "Ping.", inputSchema: {} }]);
    expect(out).toBe("- codemode.ping");
  });
});

describe("renderCodemodeApi", () => {
  it("groups tools under their member namespaces", () => {
    const api = renderCodemodeApi([
      {
        name: "wiki__search_knowledge",
        description: "Search.",
        inputSchema: { query: z.string() },
      },
      { name: "wiki__deep_retrieve", description: "Deep.", inputSchema: { query: z.string() } },
      { name: "feeds__search_feeds", description: "Feeds.", inputSchema: { q: z.string() } },
    ]);
    expect(api.match(/namespace wiki {/g)?.length).toBe(1);
    expect(api).toContain("namespace feeds {");
    expect(api).toContain("function search_knowledge(");
    expect(api).toContain("function deep_retrieve(");
    expect(api).toContain("function search_feeds(");
  });
});
