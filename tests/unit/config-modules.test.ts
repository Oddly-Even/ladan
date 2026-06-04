/**
 * Module expansion (Terraform-module layer). Pure: expandSpec reads the in-memory
 * template registry, no DB. Covers a parameter_form template (→ one mcp server)
 * and a collection_source template (→ collection + crawl source + bound server).
 */
import { describe, expect, it } from "vitest";
import { expandSpec } from "@/lib/config-engine/modules";
import "@/mcp-templates";

describe("expandSpec()", () => {
  it("expands a parameter_form module into one template server", () => {
    const spec = expandSpec({
      version: 1,
      modules: [{ use: "knowledge", name: "kb", with: { name: "KB", collections: ["docs"] } }],
    });
    expect(spec.modules).toEqual([]);
    expect(spec.mcpServers).toHaveLength(1);
    const server = spec.mcpServers[0]!;
    expect(server.kind).toBe("template");
    expect(server.slug).toBe("kb");
    if (server.kind === "template") {
      expect(server.templateId).toBe("knowledge");
      // `name` is consumed as the display name, not passed as a parameter.
      expect(server.parameterValues).toEqual({ collections: ["docs"] });
      expect(server.name).toBe("KB");
    }
  });

  it("expands a collection_source module into collection + source + bound server", () => {
    const spec = expandSpec({
      version: 1,
      modules: [
        {
          use: "feeds",
          name: "riksdagen",
          with: { name: "Riksdagen", url: "https://data.riksdagen.se/dokumentlista/?utformat=rss" },
        },
      ],
    });

    expect(spec.collections).toHaveLength(1);
    expect(spec.collections[0]!.slug).toBe("riksdagen");

    expect(spec.crawlSources).toHaveLength(1);
    expect(spec.crawlSources[0]!.crawlType).toBe("feed");
    expect(spec.crawlSources[0]!.collections).toEqual(["riksdagen"]);

    expect(spec.mcpServers).toHaveLength(1);
    const server = spec.mcpServers[0]!;
    if (server.kind === "template") {
      expect(server.templateId).toBe("feeds");
      // collection_source binds the dedicated collection via the setup's param.
      expect(server.parameterValues.collection).toBe("riksdagen");
    }
  });

  it("throws on an unknown module template", () => {
    expect(() =>
      expandSpec({ version: 1, modules: [{ use: "nope", name: "x", with: {} }] }),
    ).toThrow(/unknown module template/);
  });
});
