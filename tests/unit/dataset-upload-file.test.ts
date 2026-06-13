/**
 * Dataset upload-file builder: CSV passthrough vs. the opt-in Parquet
 * conversion. Runs the REAL DuckDB CSV→Parquet path in-process (no DB/S3).
 */
import { describe, expect, it } from "vitest";

import { datasetUploadFile } from "@/lib/data-sources/dataset-upload-file";
import { parseCsvRows } from "@/lib/source-catalog/projection";
import type { DatasetPullFile } from "@/lib/source-catalog/providers/types";

const FILE: DatasetPullFile = {
  fileName: "kolada-g1.csv",
  externalId: "kolada:G1",
  csv: Buffer.from("kommun,value\nAle,1\nStockholm,2\n", "utf8"),
};

describe("datasetUploadFile", () => {
  it("passes CSV through unchanged when not storing as parquet", async () => {
    const f = await datasetUploadFile(FILE, false);
    expect(f.name).toBe("kolada-g1.csv");
    expect(f.type).toBe("text/csv");
    const text = Buffer.from(await f.arrayBuffer()).toString("utf8");
    expect(parseCsvRows(text)).toHaveLength(2);
  });

  it("converts to a Parquet file with .parquet name and content type", async () => {
    const f = await datasetUploadFile(FILE, true);
    expect(f.name).toBe("kolada-g1.parquet");
    expect(f.type).toBe("application/vnd.apache.parquet");
    const bytes = Buffer.from(await f.arrayBuffer());
    // Parquet files begin and end with the "PAR1" magic.
    expect(bytes.subarray(0, 4).toString("latin1")).toBe("PAR1");
    expect(bytes.subarray(-4).toString("latin1")).toBe("PAR1");
    expect(bytes.length).toBeGreaterThan(8);
  });

  it("keeps the upsert identity (externalId) stable regardless of format", async () => {
    // The job passes externalId separately; the file only changes name + bytes.
    const csv = await datasetUploadFile(FILE, false);
    const pq = await datasetUploadFile(FILE, true);
    expect(csv.name).not.toBe(pq.name);
    expect(FILE.externalId).toBe("kolada:G1"); // unchanged by either path
  });
});
