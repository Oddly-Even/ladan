import { describe, expect, it } from "vitest";

import { makeOrderedLabel } from "@/lib/lattice/ordered-label";

const LADDER = ["low", "mid", "high"] as const;

describe("makeOrderedLabel", () => {
  const l = makeOrderedLabel(LADDER);

  it("ranks ascending (1-based, last is highest)", () => {
    expect(l.rank("low")).toBe(1);
    expect(l.rank("mid")).toBe(2);
    expect(l.rank("high")).toBe(3);
  });

  it("throws on an unknown value", () => {
    expect(() => l.rank("nope" as (typeof LADDER)[number])).toThrow(/unknown ordered-label/);
  });

  it("compare orders by rank", () => {
    expect(l.compare("high", "low")).toBeGreaterThan(0);
    expect(l.compare("low", "high")).toBeLessThan(0);
    expect(l.compare("mid", "mid")).toBe(0);
  });

  it("max/min pick the higher/lower-ranked value", () => {
    expect(l.max("low", "high")).toBe("high");
    expect(l.max("mid", "mid")).toBe("mid");
    expect(l.min("low", "high")).toBe("low");
  });

  it("VALUES is the source ladder", () => {
    expect(l.VALUES).toEqual(["low", "mid", "high"]);
  });
});

describe("labelEnvelope (via makeOrderedLabel.envelope)", () => {
  const l = makeOrderedLabel(LADDER);

  it("is empty for an empty set", () => {
    const env = l.envelope([]);
    expect(env.low).toBeNull();
    expect(env.high).toBeNull();
    expect(env.mixed).toBe(false);
    expect(env.histogram).toEqual({});
  });

  it("computes low/high water marks, histogram, and mixed", () => {
    const env = l.envelope(["high", "high", "low"]);
    expect(env.low).toBe("low");
    expect(env.high).toBe("high");
    expect(env.mixed).toBe(true);
    expect(env.histogram).toEqual({ high: 2, low: 1 });
  });

  it("is not mixed when every item shares one value", () => {
    const env = l.envelope(["mid", "mid"]);
    expect(env.mixed).toBe(false);
    expect(env.low).toBe("mid");
    expect(env.high).toBe("mid");
  });
});
