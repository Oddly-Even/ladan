import { describe, expect, it } from "vitest";

import { parseDraftJson } from "@/lib/ai-helpers/audience-metadata";

describe("parseDraftJson", () => {
  it("parses a clean JSON object", () => {
    const out = parseDraftJson('{"description": "Svar om bygglov.", "questions": ["Vad krävs?"]}');
    expect(out.description).toBe("Svar om bygglov.");
    expect(out.questions).toEqual(["Vad krävs?"]);
  });

  it("tolerates markdown fences and surrounding prose", () => {
    const out = parseDraftJson(
      'Here you go:\n```json\n{"description": "About waste.", "questions": []}\n```\nHope this helps!',
    );
    expect(out.description).toBe("About waste.");
    expect(out.questions).toEqual([]);
  });

  it("defaults questions when the model omits them", () => {
    const out = parseDraftJson('{"description": "Only a description."}');
    expect(out.questions).toEqual([]);
  });

  it("throws when no JSON object is present", () => {
    expect(() => parseDraftJson("I cannot answer that.")).toThrow();
  });

  it("rejects an empty description", () => {
    expect(() => parseDraftJson('{"description": "", "questions": []}')).toThrow();
  });
});
