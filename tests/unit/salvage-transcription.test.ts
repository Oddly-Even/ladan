/**
 * Unit coverage for `salvageTranscription` — recovering a billed transcript
 * from an AI SDK error whose response body the SDK's schema rejected. Pure,
 * no network.
 */
import { describe, expect, it } from "vitest";
import {
  isTimeoutError,
  providerResponseDiagnostic,
  salvageTranscription,
} from "@/lib/files/extractors/audio";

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

  it("providerResponseDiagnostic extracts the zod issues without the transcript", () => {
    // APICallError → TypeValidationError → ZodError chain, as the AI SDK throws it.
    const d = providerResponseDiagnostic({
      message: "Invalid JSON response",
      statusCode: 200,
      url: "https://stt.example/v1/audio/transcriptions",
      responseBody: VERBOSE_JSON,
      cause: {
        message: "Type validation failed",
        cause: {
          issues: [
            {
              path: ["segments", 0, "id"],
              code: "invalid_type",
              message: "Expected number, received string",
            },
          ],
        },
      },
    });
    expect(d.providerError).toBe("Invalid JSON response");
    expect(d.statusCode).toBe(200);
    expect(d.url).toContain("/audio/transcriptions");
    expect(d.responseBytes).toBe(VERBOSE_JSON.length);
    expect(d.validationIssues).toEqual([
      { path: "segments.0.id", code: "invalid_type", message: "Expected number, received string" },
    ]);
    // The diagnostic must never carry the spoken content.
    expect(JSON.stringify(d)).not.toContain("budgeten");
  });

  it("isTimeoutError recognizes AbortSignal.timeout errors, bare and SDK-wrapped", () => {
    const timeout = new DOMException("The operation timed out", "TimeoutError");
    expect(isTimeoutError(timeout)).toBe(true);
    // The AI SDK can rethrow the abort wrapped — the cause chain still counts.
    expect(isTimeoutError(new Error("fetch failed", { cause: timeout }))).toBe(true);
    expect(isTimeoutError(new DOMException("aborted", "AbortError"))).toBe(true);
    expect(isTimeoutError(new Error("Invalid JSON response"))).toBe(false);
    expect(isTimeoutError(null)).toBe(false);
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
