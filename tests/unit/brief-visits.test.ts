/**
 * Dateline gap math (Europe/Stockholm reporting days) + the query-window rule.
 * "Sedan du var här i fredags" must stay stable all day, count reporting days
 * (not 24h blocks), and degrade to a plain date past a week.
 */
import { describe, expect, it } from "vitest";
import { datelineGap } from "@/lib/brief/visits";
import { windowDaysFor } from "@/lib/brief/facts";

const TZ = "Europe/Stockholm";
// Monday 2026-07-13 10:00 in Stockholm (08:00 UTC, CEST = UTC+2).
const mondayMorning = new Date("2026-07-13T08:00:00Z");

describe("datelineGap", () => {
  it("no previous visit → firstVisit", () => {
    expect(datelineGap(mondayMorning, null, TZ)).toEqual({ kind: "firstVisit" });
  });

  it("previous visit yesterday → yesterday", () => {
    const sunday = new Date("2026-07-12T15:00:00Z");
    expect(datelineGap(mondayMorning, sunday, TZ)).toEqual({ kind: "yesterday" });
  });

  it("previous visit on Friday → weekday 5 (i fredags)", () => {
    const friday = new Date("2026-07-10T14:30:00Z");
    expect(datelineGap(mondayMorning, friday, TZ)).toEqual({
      kind: "weekday",
      weekday: 5,
      at: friday,
    });
  });

  it("reporting-day boundary, not 24h: late Sunday night vs early Monday", () => {
    // 23:30 Sunday Stockholm = 21:30 UTC — under 12h earlier, still 'yesterday'.
    const lateSunday = new Date("2026-07-12T21:30:00Z");
    expect(datelineGap(mondayMorning, lateSunday, TZ)).toEqual({ kind: "yesterday" });
  });

  it("a week or more → plain date", () => {
    const twoWeeksAgo = new Date("2026-06-29T08:00:00Z");
    expect(datelineGap(mondayMorning, twoWeeksAgo, TZ)).toEqual({
      kind: "date",
      at: twoWeeksAgo,
    });
  });
});

describe("windowDaysFor", () => {
  it("first visit → 1 day", () => {
    expect(windowDaysFor(mondayMorning, null)).toBe(1);
  });

  it("Friday → Monday spans 3 reporting days", () => {
    expect(windowDaysFor(mondayMorning, new Date("2026-07-10T14:30:00Z"))).toBe(3);
  });

  it("caps at 7", () => {
    expect(windowDaysFor(mondayMorning, new Date("2026-06-01T08:00:00Z"))).toBe(7);
  });
});
