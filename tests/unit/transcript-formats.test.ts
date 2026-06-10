/**
 * Unit coverage for the SRT/WebVTT renderers — pure functions over
 * `TranscriptSegment[]`, no DB / network.
 */
import { describe, expect, it } from "vitest";
import { segmentsToSrt, segmentsToVtt } from "@/lib/files/transcript-formats";

const TWO_SEGMENTS = [
  { start: 0, end: 3, text: "Hej och välkommen." },
  { start: 3.2, end: 7, text: "Idag pratar vi om budgeten." },
];

describe("segmentsToSrt", () => {
  it("renders indexed cues with comma millisecond separators and blank-line separation", () => {
    expect(segmentsToSrt(TWO_SEGMENTS)).toBe(
      [
        "1",
        "00:00:00,000 --> 00:00:03,000",
        "Hej och välkommen.",
        "",
        "2",
        "00:00:03,200 --> 00:00:07,000",
        "Idag pratar vi om budgeten.",
      ].join("\n"),
    );
  });

  it("keeps sub-second precision and carries millisecond rounding into the seconds field", () => {
    const srt = segmentsToSrt([{ start: 1.5, end: 2.25, text: "a" }]);
    expect(srt).toContain("00:00:01,500 --> 00:00:02,250");
    // 0.9995s rounds to 1000ms — must become :01,000, never :00,1000.
    expect(segmentsToSrt([{ start: 0.9995, end: 2, text: "a" }])).toContain(
      "00:00:01,000 --> 00:00:02,000",
    );
  });

  it("rolls over into the hours field", () => {
    expect(segmentsToSrt([{ start: 3673.2, end: 3675, text: "a" }])).toContain(
      "01:01:13,200 --> 01:01:15,000",
    );
  });

  it("returns the empty string for no segments", () => {
    expect(segmentsToSrt([])).toBe("");
  });

  it("strips \\r, collapses blank lines inside a cue, keeps single newlines", () => {
    const srt = segmentsToSrt([{ start: 0, end: 1, text: "first\r\nsecond\n\n\nthird " }]);
    expect(srt).toBe("1\n00:00:00,000 --> 00:00:01,000\nfirst\nsecond\nthird");
  });

  it("skips whitespace-only segments and keeps indexes contiguous", () => {
    const srt = segmentsToSrt([
      { start: 0, end: 1, text: "one" },
      { start: 1, end: 2, text: "   \n " },
      { start: 2, end: 3, text: "three" },
    ]);
    expect(srt).toBe(
      [
        "1",
        "00:00:00,000 --> 00:00:01,000",
        "one",
        "",
        "2",
        "00:00:02,000 --> 00:00:03,000",
        "three",
      ].join("\n"),
    );
  });
});

describe("segmentsToVtt", () => {
  it("renders the WEBVTT header and index-less cues with dot millisecond separators", () => {
    expect(segmentsToVtt(TWO_SEGMENTS)).toBe(
      [
        "WEBVTT",
        "",
        "00:00:00.000 --> 00:00:03.000",
        "Hej och välkommen.",
        "",
        "00:00:03.200 --> 00:00:07.000",
        "Idag pratar vi om budgeten.",
      ].join("\n"),
    );
  });

  it("returns the bare header for no segments", () => {
    expect(segmentsToVtt([])).toBe("WEBVTT\n");
  });
});
