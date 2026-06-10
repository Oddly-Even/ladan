/**
 * Unit coverage for `salvageTranscription` — recovering a billed transcript
 * from an AI SDK error whose response body the SDK's schema rejected. Pure,
 * no network.
 */
import { describe, expect, it } from "vitest";
import { salvageTranscription } from "@/lib/files/extractors/audio";

const VERBOSE_JSON = JSON.stringify({
  task: "transcribe",
  language: "sv",
  duration: 7.2,
  text: "Hej och välkommen. Idag pratar vi om budgeten.",
  segments: [
    { id: 0, start: 0, end: 3, text: "Hej och välkommen.", extra_field: "x" },
    { id: 1, start: 3, end: 7.2, text: "Idag pratar vi om budgeten." },
  ],
});

describe("salvageTranscription", () => {
  it("recovers text + segments + language + duration from err.responseBody", () => {
    const r = salvageTranscription({
      message: "Invalid JSON response",
      responseBody: VERBOSE_JSON,
    });
    expect(r?.text).toContain("budgeten");
    expect(r?.segments).toHaveLength(2);
    expect(r?.segments[0]).toMatchObject({ startSecond: 0, endSecond: 3 });
    expect(r?.language).toBe("sv");
    expect(r?.durationInSeconds).toBeCloseTo(7.2, 5);
  });

  it("recovers a plain {text} body without segments", () => {
    const r = salvageTranscription({ responseBody: JSON.stringify({ text: "bara text" }) });
    expect(r?.text).toBe("bara text");
    expect(r?.segments).toEqual([]);
  });

  it("reads the body from err.cause.text when responseBody is absent", () => {
    const r = salvageTranscription({ cause: { text: VERBOSE_JSON } });
    expect(r?.text).toContain("budgeten");
  });

  it("returns null for non-JSON, empty, and text-less bodies", () => {
    expect(salvageTranscription({ responseBody: "<html>502</html>" })).toBeNull();
    expect(salvageTranscription({ responseBody: "" })).toBeNull();
    expect(salvageTranscription({ responseBody: JSON.stringify({ error: "nope" }) })).toBeNull();
    expect(salvageTranscription(new Error("boom"))).toBeNull();
    expect(salvageTranscription(null)).toBeNull();
  });

  it("skips malformed segment entries instead of failing the salvage", () => {
    const r = salvageTranscription({
      responseBody: JSON.stringify({
        text: "ok",
        segments: [
          { start: "0", end: 1, text: "bad" },
          { start: 0, end: 1, text: "good" },
        ],
      }),
    });
    expect(r?.segments).toEqual([{ text: "good", startSecond: 0, endSecond: 1 }]);
  });
});
