import { describe, expect, it } from "vitest";

import { buildLaunchKit, type LaunchKitSpace } from "@/lib/mcp/launch-kit";

const space = (over: Partial<LaunchKitSpace> = {}): LaunchKitSpace => ({
  name: "Bygglov",
  description: "Svar på frågor om bygglov och detaljplaner.",
  example_questions: ["Vad krävs för bygglov?", "Hur lång är handläggningstiden?"],
  document_count: 120,
  ...over,
});

describe("buildLaunchKit", () => {
  it("renders a Swedish one-pager with org name, space blurbs, and example questions", () => {
    const kit = buildLaunchKit({
      spaces: [
        space(),
        space({
          name: "Avfall",
          description: "Sophämtning och återvinning.",
          example_questions: ["När töms mitt kärl?"],
        }),
      ],
      organizationName: "Kommun X",
      language: "sv",
    });
    expect(kit.onePager).toContain("# Din assistent kan nu svara på frågor om Bygglov och Avfall");
    expect(kit.onePager).toContain("Kommun X");
    expect(kit.onePager).toContain("**Bygglov** — Svar på frågor om bygglov och detaljplaner.");
    expect(kit.onePager).toContain("## Prova att fråga");
    expect(kit.onePager).toContain("Vad krävs för bygglov?");
    // Round-robin: the second space's single question is interleaved.
    expect(kit.onePager).toContain("När töms mitt kärl?");
    expect(kit.bannerText).toContain("Kommun X");
    expect(kit.bannerText).toContain("Bygglov och Avfall");
  });

  it("renders English content for language=en", () => {
    const kit = buildLaunchKit({
      spaces: [space({ name: "Permits", description: "Building permits.", example_questions: [] })],
      organizationName: "Org Y",
      language: "en",
    });
    expect(kit.onePager).toContain("# Your assistant can now answer questions about Permits");
    expect(kit.onePager).toContain("## What it can help you with");
    // No questions → no try-asking section.
    expect(kit.onePager).not.toContain("## Try asking");
    expect(kit.bannerText).toContain("Org Y's assistant");
  });

  it("falls back to a stats blurb when a space has no description", () => {
    const kit = buildLaunchKit({
      spaces: [space({ description: null, document_count: 42 })],
      organizationName: "",
      language: "sv",
    });
    expect(kit.onePager).toContain("**Bygglov** — 42 dokument att söka i.");
    // No org name → generic phrasing, no possessive artifacts.
    expect(kit.onePager).toContain("organisationens kunskapsbas");
    expect(kit.bannerText.startsWith("🔎 Assistenten")).toBe(true);
  });

  it("caps the named spaces at three and marks the overflow", () => {
    const kit = buildLaunchKit({
      spaces: ["A", "B", "C", "D"].map((name) => space({ name })),
      organizationName: "Kommun X",
      language: "sv",
    });
    expect(kit.onePager).toContain("A, B och C med mera");
    // Every space still gets its own bullet.
    expect(kit.onePager).toContain("**D** —");
  });

  it("caps example questions at six, round-robin across spaces", () => {
    const kit = buildLaunchKit({
      spaces: [
        space({ name: "A", example_questions: ["a1", "a2", "a3", "a4"] }),
        space({ name: "B", example_questions: ["b1", "b2", "b3", "b4"] }),
      ],
      organizationName: "",
      language: "en",
    });
    const questions = kit.onePager
      .split("\n")
      .filter((l) => l.startsWith("- “"))
      .map((l) => l.slice(3, -1));
    expect(questions).toEqual(["a1", "b1", "a2", "b2", "a3", "b3"]);
  });

  it("never names a host platform (vendor-neutral)", () => {
    const kit = buildLaunchKit({ spaces: [space()], organizationName: "Kommun X", language: "sv" });
    for (const text of [kit.onePager, kit.bannerText]) {
      expect(text.toLowerCase()).not.toContain("openwebui");
      expect(text.toLowerCase()).not.toContain("eneo");
      expect(text.toLowerCase()).not.toContain("ladan");
    }
  });
});
