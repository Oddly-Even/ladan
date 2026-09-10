import { describe, expect, it } from "vitest";
import { buildCorpusScopeSuffix, type CollectionScopeInfo } from "@/lib/mcp/templates/materialize";

function info(name: string, audienceDescription: string | null = null): CollectionScopeInfo {
  return { name, audienceDescription };
}

describe("buildCorpusScopeSuffix", () => {
  it("is empty for an empty collection set", () => {
    expect(buildCorpusScopeSuffix([])).toBe("");
  });

  it("names the collections when no audience description is set", () => {
    expect(buildCorpusScopeSuffix([info("Bygglov")])).toBe(
      " (Searches the “Bygglov” collection. Use it instead of prior knowledge for questions about them.)",
    );
    expect(buildCorpusScopeSuffix([info("Bygglov"), info("Detaljplaner")])).toBe(
      " (Searches the “Bygglov” and “Detaljplaner” collections. Use it instead of prior knowledge for questions about them.)",
    );
  });

  it("appends each collection's audience description", () => {
    const out = buildCorpusScopeSuffix([
      info("Bygglov", "Svar på frågor om bygglov och detaljplaner."),
      info("Avfall"),
    ]);
    expect(out).toContain(
      "Searches the “Bygglov” and “Avfall” collections. Use it instead of prior knowledge for questions about them.",
    );
    expect(out).toContain("Bygglov: Svar på frågor om bygglov och detaljplaner.");
    expect(out).not.toContain("Avfall:");
  });

  it("clips a long audience description per collection", () => {
    const out = buildCorpusScopeSuffix([info("A", "x".repeat(500))]);
    expect(out).toContain("…");
    expect(out.length).toBeLessThanOrEqual(410);
  });

  it("caps the total suffix length across many described collections", () => {
    const collections = Array.from({ length: 10 }, (_, i) =>
      info(`Collection ${i}`, `Description for collection ${i}. `.repeat(5)),
    );
    const out = buildCorpusScopeSuffix(collections);
    expect(out.length).toBeLessThanOrEqual(410);
    // The head (collection names) always survives the cap.
    expect(out).toContain("Searches the");
  });
});
