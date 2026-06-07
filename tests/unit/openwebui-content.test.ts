import { describe, expect, it } from "vitest";
import {
  defaultAssistantName,
  defaultAssistantSystemPrompt,
  defaultBannerContent,
  defaultSuggestionPrompts,
} from "@/lib/openwebui/defaults";
import { mergeOpenWebUiContent } from "@/lib/openwebui/content";
import { OpenWebUiContentSchema } from "@/lib/schemas/openwebui";

const org = { organizationName: "Acme", language: "en" as const };

describe("mergeOpenWebUiContent", () => {
  it("empty overrides resolve to the coded defaults (threaded with org)", () => {
    const eff = mergeOpenWebUiContent({}, org);
    expect(eff.assistantName).toBe(defaultAssistantName("en", "Acme"));
    expect(eff.assistantSystemPrompt).toBe(defaultAssistantSystemPrompt("en", "Acme"));
    expect(eff.suggestionPrompts).toEqual(defaultSuggestionPrompts("en"));
    expect(eff.bannerContent).toBe(defaultBannerContent("en", "Acme"));
    expect(eff.bannerType).toBe("info");
    expect(eff.language).toBe("en");
    expect(eff.organizationName).toBe("Acme");
  });

  it("null fields fall back to defaults; set fields win", () => {
    const eff = mergeOpenWebUiContent(
      {
        assistantName: "Custom Bot",
        assistantSystemPrompt: null,
        bannerContent: "Hi",
        bannerType: "warning",
        suggestionPrompts: null,
      },
      org,
    );
    expect(eff.assistantName).toBe("Custom Bot");
    expect(eff.assistantSystemPrompt).toBe(defaultAssistantSystemPrompt("en", "Acme")); // null ⇒ default
    expect(eff.bannerContent).toBe("Hi");
    expect(eff.bannerType).toBe("warning");
    expect(eff.suggestionPrompts).toEqual(defaultSuggestionPrompts("en")); // null ⇒ default
  });

  it("threads the org's Swedish language into the defaults", () => {
    const eff = mergeOpenWebUiContent({}, { organizationName: "Kommun", language: "sv" });
    expect(eff.bannerContent).toBe(defaultBannerContent("sv", "Kommun"));
  });
});

describe("OpenWebUiContentSchema", () => {
  it("accepts an all-null payload (reset everything to default)", () => {
    expect(
      OpenWebUiContentSchema.parse({
        assistantName: null,
        assistantSystemPrompt: null,
        bannerContent: null,
        bannerType: null,
        suggestionPrompts: null,
      }),
    ).toBeTruthy();
  });

  it("rejects over-long chips", () => {
    expect(() =>
      OpenWebUiContentSchema.parse({
        assistantName: null,
        assistantSystemPrompt: null,
        bannerContent: null,
        bannerType: null,
        suggestionPrompts: ["x".repeat(2001)],
      }),
    ).toThrow();
  });
});
