import { describe, expect, it } from "vitest";

import {
  comparisonBounds,
  DEFAULT_PERIOD,
  parseCostPeriod,
  periodBounds,
  ROLLING_30,
  serializeCostPeriod,
  type CostPeriod,
} from "@/lib/usage/period";

// All month assertions assume REPORTING_TIME_ZONE = "Europe/Stockholm" (the
// default). Stockholm is UTC+1 (CET) in winter, UTC+2 (CEST) in summer, so a
// local month start maps to 22:00 or 23:00 UTC on the last day of the prior month.
const iso = (d: Date) => d.toISOString();

describe("periodBounds — rolling", () => {
  it("is a trailing window ending now, open-ended", () => {
    const ref = new Date("2026-06-13T10:00:00Z");
    const { since, until } = periodBounds(ROLLING_30, ref);
    expect(iso(since)).toBe("2026-05-14T10:00:00.000Z");
    expect(until).toBeNull();
  });
});

describe("periodBounds — calendar month (Europe/Stockholm)", () => {
  it("current month (CEST, summer) is open-ended and starts at local midnight", () => {
    const ref = new Date("2026-06-13T10:00:00Z");
    const { since, until } = periodBounds(DEFAULT_PERIOD, ref);
    // 2026-06-01 00:00 CEST (UTC+2) === 2026-05-31 22:00 UTC
    expect(iso(since)).toBe("2026-05-31T22:00:00.000Z");
    expect(until).toBeNull();
  });

  it("previous month is bounded [start prev, start current)", () => {
    const ref = new Date("2026-06-13T10:00:00Z");
    const { since, until } = periodBounds({ kind: "month", offset: 1 }, ref);
    // May 2026 (CEST): 2026-04-30 22:00 UTC .. 2026-05-31 22:00 UTC
    expect(iso(since)).toBe("2026-04-30T22:00:00.000Z");
    expect(iso(until!)).toBe("2026-05-31T22:00:00.000Z");
  });

  it("handles the spring DST month (March starts in CET, April in CEST)", () => {
    const ref = new Date("2026-03-15T10:00:00Z");
    // March 1 00:00 CET (UTC+1) === 2026-02-28 23:00 UTC
    expect(iso(periodBounds(DEFAULT_PERIOD, ref).since)).toBe("2026-02-28T23:00:00.000Z");
    // Following month start: April 1 00:00 CEST (UTC+2) === 2026-03-31 22:00 UTC
    const prevFromApril = periodBounds(
      { kind: "month", offset: 1 },
      new Date("2026-04-15T10:00:00Z"),
    );
    expect(iso(prevFromApril.until!)).toBe("2026-03-31T22:00:00.000Z");
  });

  it("rolls the year over when offsetting past January", () => {
    const ref = new Date("2026-01-10T10:00:00Z");
    const { since, until } = periodBounds({ kind: "month", offset: 1 }, ref);
    // Dec 2025 (CET): 2025-11-30 23:00 UTC .. 2025-12-31 23:00 UTC
    expect(iso(since)).toBe("2025-11-30T23:00:00.000Z");
    expect(iso(until!)).toBe("2025-12-31T23:00:00.000Z");
  });
});

describe("comparisonBounds", () => {
  it("rolling compares against the immediately preceding equal-length window", () => {
    const ref = new Date("2026-06-13T10:00:00Z");
    const { since, until } = comparisonBounds(ROLLING_30, ref);
    expect(iso(since)).toBe("2026-04-14T10:00:00.000Z");
    expect(iso(until)).toBe("2026-05-14T10:00:00.000Z");
  });

  it("month compares against the previous calendar month", () => {
    const ref = new Date("2026-06-13T10:00:00Z");
    const { since, until } = comparisonBounds(DEFAULT_PERIOD, ref);
    expect(iso(since)).toBe("2026-04-30T22:00:00.000Z"); // May start
    expect(iso(until)).toBe("2026-05-31T22:00:00.000Z"); // June start
  });
});

describe("parse / serialize", () => {
  it("maps rolling markers to the rolling window, everything else to the default month", () => {
    expect(parseCostPeriod("rolling")).toEqual(ROLLING_30);
    expect(parseCostPeriod("30d")).toEqual(ROLLING_30);
    expect(parseCostPeriod("month")).toEqual(DEFAULT_PERIOD);
    expect(parseCostPeriod(undefined)).toEqual(DEFAULT_PERIOD);
    expect(parseCostPeriod("garbage")).toEqual(DEFAULT_PERIOD);
  });

  it("round-trips", () => {
    const cases: CostPeriod[] = [ROLLING_30, DEFAULT_PERIOD];
    for (const p of cases) {
      expect(parseCostPeriod(serializeCostPeriod(p))).toEqual(p);
    }
  });
});
