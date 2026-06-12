/**
 * Dataset projections — the QuickJS pure-function reshape layer over pulled
 * adapter output. These run the REAL in-process sandbox (no DB / services), so
 * they prove the end-to-end mapping path: parse adapter CSV → batch through a
 * pure function → re-serialize a derived dataset file.
 */
import { describe, expect, it } from "vitest";

import {
  applyProjections,
  parseCsvRows,
  projectedRowsToCsv,
  runProjection,
  type ProjectionSpec,
} from "@/lib/source-catalog/projection";
import type { SavedFunction } from "@/lib/codemode/saved-functions";
import type { DatasetPullFile } from "@/lib/source-catalog/providers/types";

/** A slice of what the Kolada adapter emits: long (muni × kpi × year × gender). */
const KOLADA_CSV =
  "municipality_code,municipality,kpi_id,kpi_title,year,gender,value\n" +
  "1440,Ale,N00945,Kostnad förskola,2022,T,128000\n" +
  "1440,Ale,N00945,Kostnad förskola,2023,T,131500\n" +
  "0180,Stockholm,N00945,Kostnad förskola,2023,T,142000\n" +
  "0180,Stockholm,N00945,Kostnad förskola,2023,K,140000\n";

function pureFn(body: string): SavedFunction {
  return { name: "projection", description: "test", tier: "pure", version: 1, body };
}

describe("parseCsvRows", () => {
  it("parses header-keyed string rows", () => {
    const rows = parseCsvRows(KOLADA_CSV);
    expect(rows).toHaveLength(4);
    expect(rows[0]).toMatchObject({ municipality: "Ale", kpi_id: "N00945", value: "128000" });
  });
});

describe("runProjection (real QuickJS pure sandbox)", () => {
  it("selects + derives columns row-wise", async () => {
    const rows = parseCsvRows(KOLADA_CSV);
    // Keep totals only; project to {kommun, year, value} and tag thousands.
    const fn = pureFn(`
      return input.rows
        .filter((r) => r.gender === "T")
        .map((r) => ({
          kommun: r.municipality,
          year: Number(r.year),
          value_ksek: Number(r.value) / 1000,
        }));
    `);
    const result = await runProjection(fn, rows);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows).toEqual([
      { kommun: "Ale", year: 2022, value_ksek: 128 },
      { kommun: "Ale", year: 2023, value_ksek: 131.5 },
      { kommun: "Stockholm", year: 2023, value_ksek: 142 },
    ]);
  });

  it("accepts the { rows } return shape", async () => {
    const rows = parseCsvRows(KOLADA_CSV);
    const fn = pureFn(`return { rows: input.rows.map((r) => ({ id: r.municipality_code })) };`);
    const result = await runProjection(fn, rows);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.rows.map((r) => r.id)).toEqual(["1440", "1440", "0180", "0180"]);
  });

  it("concatenates across batches in order", async () => {
    const rows = parseCsvRows(KOLADA_CSV);
    const fn = pureFn(`return input.rows.map((r) => ({ y: r.year }));`);
    const result = await runProjection(fn, rows, { batchSize: 1 });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.rows.map((r) => r.y)).toEqual(["2022", "2023", "2023", "2023"]);
  });

  it("rejects a non-pure function", async () => {
    const fn: SavedFunction = { ...pureFn("return input.rows;"), tier: "tools" };
    const result = await runProjection(fn, parseCsvRows(KOLADA_CSV));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/tier 'pure'/);
  });

  it("surfaces a malformed return shape as an error, not silent loss", async () => {
    const fn = pureFn(`return 42;`);
    const result = await runProjection(fn, parseCsvRows(KOLADA_CSV));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/array of rows/);
  });

  it("surfaces a sandbox runtime error", async () => {
    const fn = pureFn(`return input.rows.map((r) => r.missing.deep);`);
    const result = await runProjection(fn, parseCsvRows(KOLADA_CSV));
    expect(result.ok).toBe(false);
  });
});

describe("projectedRowsToCsv", () => {
  it("round-trips through a union header", () => {
    const csv = projectedRowsToCsv([
      { a: "1", b: 2 },
      { a: "3", c: true },
    ]);
    const text = csv.toString("utf8");
    expect(text.split("\n")[0]).toBe("a,b,c");
    const reparsed = parseCsvRows(csv);
    expect(reparsed[1]).toMatchObject({ a: "3", c: "true" });
  });
});

describe("applyProjections", () => {
  const file: DatasetPullFile = {
    fileName: "kolada-g1.csv",
    externalId: "kolada:G1",
    csv: Buffer.from(KOLADA_CSV, "utf8"),
  };
  const spec: ProjectionSpec = {
    id: "totals-only",
    outputFileName: "kolada-g1-totals.csv",
    appliesToPrefix: "kolada:",
    fn: pureFn(
      `return input.rows.filter((r) => r.gender === "T").map((r) => ({ kommun: r.municipality, value: Number(r.value) }));`,
    ),
  };

  it("appends a derived file with its own upsert identity, keeping the raw", async () => {
    const { files, errors } = await applyProjections([file], [spec]);
    expect(errors).toEqual([]);
    expect(files).toHaveLength(2);
    expect(files[0]).toBe(file); // raw preserved, untouched
    expect(files[1]).toMatchObject({
      fileName: "kolada-g1-totals.csv",
      externalId: "kolada:G1::totals-only",
    });
    expect(parseCsvRows(files[1]!.csv)).toHaveLength(3);
  });

  it("skips non-matching files by prefix", async () => {
    const { files } = await applyProjections([file], [{ ...spec, appliesToPrefix: "scb:" }]);
    expect(files).toHaveLength(1);
  });

  it("collects a projection error instead of throwing", async () => {
    const bad: ProjectionSpec = { ...spec, id: "bad", fn: pureFn("return null;") };
    const { files, errors } = await applyProjections([file], [bad]);
    expect(files).toHaveLength(1); // raw only
    expect(errors).toHaveLength(1);
    expect(errors[0]!.projectionId).toBe("bad");
  });
});
