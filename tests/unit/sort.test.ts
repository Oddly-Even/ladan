/**
 * Unit coverage for the list sorting toolkit. Pure functions — no DB. Asserts
 * the two rules every list relies on: nullish dates sort last in BOTH
 * directions, and a composed tiebreaker keeps equal keys in a stable order.
 */
import { describe, expect, it } from "vitest";
import { byDate, byNumber, byString, sortRows, thenBy, type SortOption } from "@/lib/sort";

type Row = { id: string; name: string; n: number; used: string | null };

const rows: Row[] = [
  { id: "c", name: "Beta", n: 2, used: "2026-01-10T00:00:00Z" },
  { id: "a", name: "alpha", n: 1, used: null },
  { id: "b", name: "alpha", n: 3, used: "2026-03-01T00:00:00Z" },
  { id: "d", name: "Gamma", n: 2, used: null },
];

const options: SortOption<Row>[] = [
  {
    value: "nameAsc",
    compare: thenBy(
      byString<Row>((r) => r.name),
      byString<Row>((r) => r.id),
    ),
  },
  {
    value: "usedDesc",
    compare: thenBy(
      byDate<Row>((r) => r.used, "desc"),
      byString<Row>((r) => r.id),
    ),
  },
  {
    value: "usedAsc",
    compare: thenBy(
      byDate<Row>((r) => r.used, "asc"),
      byString<Row>((r) => r.id),
    ),
  },
  {
    value: "nDesc",
    compare: thenBy(
      byNumber<Row>((r) => r.n, "desc"),
      byString<Row>((r) => r.id),
    ),
  },
];

const ids = (rs: Row[]) => rs.map((r) => r.id);

describe("sortRows", () => {
  it("does not mutate the input array", () => {
    const before = ids(rows);
    sortRows(rows, options, "nameAsc", "nameAsc");
    expect(ids(rows)).toEqual(before);
  });

  it("falls back when the value is unknown or absent", () => {
    expect(ids(sortRows(rows, options, "bogus", "nameAsc"))).toEqual(
      ids(sortRows(rows, options, "nameAsc", "nameAsc")),
    );
    expect(ids(sortRows(rows, options, null, "nameAsc"))).toEqual(
      ids(sortRows(rows, options, "nameAsc", "nameAsc")),
    );
  });

  it("sorts by name with id as a stable tiebreaker (locale-aware, case-insensitive)", () => {
    // "alpha" (a) and "alpha" (b) tie on name → id breaks the tie; Beta, Gamma follow.
    expect(ids(sortRows(rows, options, "nameAsc", "nameAsc"))).toEqual(["a", "b", "c", "d"]);
  });

  it("keeps nullish dates last when sorting descending", () => {
    const out = sortRows(rows, options, "usedDesc", "nameAsc");
    expect(ids(out)).toEqual(["b", "c", "a", "d"]); // newest real date first, nulls (a,d) last by id
  });

  it("keeps nullish dates last when sorting ascending too", () => {
    const out = sortRows(rows, options, "usedAsc", "nameAsc");
    expect(ids(out)).toEqual(["c", "b", "a", "d"]); // oldest real date first, nulls still last
  });

  it("sorts numerically with the id tiebreaker", () => {
    // n: b=3, then c=2 & d=2 (tie → id), then a=1.
    expect(ids(sortRows(rows, options, "nDesc", "nameAsc"))).toEqual(["b", "c", "d", "a"]);
  });
});
