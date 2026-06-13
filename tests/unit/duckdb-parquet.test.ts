/**
 * Parquet support in the tabular DuckDB layer. Runs the REAL DuckDB engine
 * (in-process, no S3/DB) against a Parquet file written by DuckDB itself, so it
 * covers the actual `describeParquet` (ingest lane) and `runQuery` with
 * `format: "parquet"` (the hardened user-query lane) paths.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DuckDBInstance } from "@duckdb/node-api";

import { csvToParquet, describeParquet, runQuery } from "@/lib/files/tabular/duckdb";

let dir: string;
let parquetPath: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "pq-test-"));
  parquetPath = join(dir, "data.parquet");
  const inst = await DuckDBInstance.create(":memory:");
  const conn = await inst.connect();
  // A small typed table → Parquet (string column needs escaping-safe path).
  await conn.run(
    `COPY (
       SELECT * FROM (VALUES
         ('Ale', 2022, 128000),
         ('Ale', 2023, 131500),
         ('Stockholm', 2023, 142000)
       ) AS t(kommun, year, value)
     ) TO '${parquetPath}' (FORMAT parquet)`,
  );
  conn.closeSync();
  inst.closeSync();
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("describeParquet", () => {
  it("reads schema, row count, and sample rows with no reject concept", async () => {
    const d = await describeParquet(parquetPath);
    expect(d.rowCount).toBe(3);
    expect(d.rejectedRows).toBe(0);
    expect(d.columns.map((c) => c.name)).toEqual(["kommun", "year", "value"]);
    expect(d.columns.find((c) => c.name === "year")?.type).toBe("INTEGER");
    expect(d.sampleRows.length).toBe(3);
  });
});

describe("runQuery (format: parquet)", () => {
  it("queries the parquet via the alias t, with full coverage", async () => {
    const r = await runQuery({
      csvPath: parquetPath,
      format: "parquet",
      sql: "SELECT kommun, value FROM t WHERE year = 2023 ORDER BY value DESC",
    });
    expect(r.columns).toEqual(["kommun", "value"]);
    expect(r.rows).toEqual([
      ["Stockholm", 142000],
      ["Ale", 131500],
    ]);
    expect(r.parsedRows).toBe(3);
    expect(r.rejectedRows).toBe(0); // parquet never rejects
    expect(r.truncated).toBe(false);
  });

  it("supports aggregates over the parquet", async () => {
    const r = await runQuery({
      csvPath: parquetPath,
      format: "parquet",
      sql: "SELECT kommun, SUM(value) AS total FROM t GROUP BY kommun ORDER BY kommun",
    });
    // SUM widens INTEGER → HUGEINT, which DuckDB serializes as a JSON string.
    expect(r.rows).toEqual([
      ["Ale", "259500"],
      ["Stockholm", "142000"],
    ]);
  });

  it("still rejects non-SELECT SQL under the parquet path", async () => {
    await expect(
      runQuery({ csvPath: parquetPath, format: "parquet", sql: "DROP TABLE t" }),
    ).rejects.toThrow();
  });

  it("round-trips CSV → Parquet → query, with read_csv_auto type inference", async () => {
    const csv = Buffer.from(
      "kommun,year,value\nAle,2022,128000\nAle,2023,131500\nStockholm,2023,142000\n",
      "utf8",
    );
    const parquet = await csvToParquet(csv);
    expect(parquet.subarray(0, 4).toString("latin1")).toBe("PAR1"); // Parquet magic

    const out = join(dir, "converted.parquet");
    await rm(out, { force: true });
    await (await import("node:fs/promises")).writeFile(out, parquet);

    const d = await describeParquet(out);
    expect(d.rowCount).toBe(3);
    // year/value inferred numeric by read_csv_auto, not VARCHAR.
    expect(d.columns.find((c) => c.name === "year")?.type).toBe("BIGINT");

    const r = await runQuery({
      csvPath: out,
      format: "parquet",
      sql: "SELECT SUM(value) AS s FROM t WHERE kommun = 'Ale'",
    });
    expect(r.rows).toEqual([["259500"]]); // HUGEINT SUM → string
  });

  it("keeps the filesystem locked down — user SQL cannot read another file", async () => {
    // `t` is materialized before lockdown; the user query runs with
    // enable_external_access = false, so a read_parquet of any other path fails.
    const other = join(dir, "data.parquet");
    await expect(
      runQuery({
        csvPath: parquetPath,
        format: "parquet",
        sql: `SELECT * FROM read_parquet('${other}')`,
      }),
    ).rejects.toThrow();
  });
});
