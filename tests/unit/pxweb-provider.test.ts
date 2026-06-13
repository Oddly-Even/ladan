/**
 * Generic PxWeb v1 provider. Covers the pure core (JSON-stat2 flattening,
 * selection resolution, cell-guard time batching, query building, table-id
 * derivation) and a full stubbed pull (GET metadata → POST json-stat2 → CSV).
 * No network: `fetch` is stubbed, and the call pacing is set to 0.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  buildQuery,
  cellsPerPeriod,
  flattenJsonStat2,
  pxTableId,
  pxwebProvider,
  resolveSelections,
  timeBatches,
  type JsonStat2Dataset,
  type PxWebMetadata,
} from "@/lib/source-catalog/providers/pxweb";
import { datasetProviderFor } from "@/lib/source-catalog/providers/types";

// Region (2) × Tid (2) × ContentsCode (1), row-major (Region slowest).
const DATASET: JsonStat2Dataset = {
  class: "dataset",
  id: ["Region", "Tid", "ContentsCode"],
  size: [2, 2, 1],
  dimension: {
    Region: {
      category: { index: { "00": 0, "0180": 1 }, label: { "00": "Riket", "0180": "Stockholm" } },
    },
    Tid: {
      category: { index: { "2022": 0, "2023": 1 }, label: { "2022": "2022", "2023": "2023" } },
    },
    ContentsCode: { category: { index: { BE0101N1: 0 }, label: { BE0101N1: "Folkmängd" } } },
  },
  value: [10, 20, 30, 40],
};

const META: PxWebMetadata = {
  title: "Folkmängd",
  variables: [
    { code: "Region", text: "region", values: ["00", "0180"], valueTexts: ["Riket", "Stockholm"] },
    { code: "Tid", text: "år", values: ["2022", "2023"], valueTexts: ["2022", "2023"], time: true },
    { code: "ContentsCode", text: "", values: ["BE0101N1"], valueTexts: ["Folkmängd"] },
  ],
};

describe("flattenJsonStat2", () => {
  it("decodes row-major cells into long code+label rows", () => {
    const { columns, rows } = flattenJsonStat2(DATASET);
    expect(columns).toEqual([
      "Region",
      "Region_label",
      "Tid",
      "Tid_label",
      "ContentsCode",
      "ContentsCode_label",
      "value",
    ]);
    expect(rows).toEqual([
      ["00", "Riket", "2022", "2022", "BE0101N1", "Folkmängd", "10"],
      ["00", "Riket", "2023", "2023", "BE0101N1", "Folkmängd", "20"],
      ["0180", "Stockholm", "2022", "2022", "BE0101N1", "Folkmängd", "30"],
      ["0180", "Stockholm", "2023", "2023", "BE0101N1", "Folkmängd", "40"],
    ]);
  });

  it("emits an empty cell for a null value", () => {
    const { rows } = flattenJsonStat2({ ...DATASET, value: [10, null, 30, 40] });
    expect(rows[1]![6]).toBe("");
  });

  it("throws when value length disagrees with the size product", () => {
    expect(() => flattenJsonStat2({ ...DATASET, value: [1, 2, 3] })).toThrow(/value length/);
  });
});

describe("resolveSelections", () => {
  it("takes all values when no selection is given", () => {
    const sel = resolveSelections(META, undefined);
    expect(sel.get("Region")).toEqual(["00", "0180"]);
  });

  it("narrows to the configured codes, dropping unknown ones", () => {
    const sel = resolveSelections(META, { Region: ["0180", "9999"] });
    expect(sel.get("Region")).toEqual(["0180"]);
  });

  it("throws when a selection matches no known value", () => {
    expect(() => resolveSelections(META, { Region: ["9999"] })).toThrow(/none of the selected/);
  });
});

describe("cell guard helpers", () => {
  it("cellsPerPeriod multiplies non-time dimensions only", () => {
    // Region(2) × ContentsCode(1) = 2; Tid is the time dimension.
    expect(cellsPerPeriod(META, resolveSelections(META, undefined))).toBe(2);
  });

  it("timeBatches splits so each call stays under the guard", () => {
    // guard 5, 2 cells/period → 2 periods per call.
    expect(timeBatches(["2020", "2021", "2022", "2023", "2024"], 2, 5)).toEqual([
      ["2020", "2021"],
      ["2022", "2023"],
      ["2024"],
    ]);
  });

  it("buildQuery overrides the time variable with the batch", () => {
    const sel = resolveSelections(META, undefined);
    const q = buildQuery(sel, "Tid", ["2023"]);
    expect(q.find((i) => i.code === "Tid")!.selection.values).toEqual(["2023"]);
    expect(q.find((i) => i.code === "Region")!.selection.values).toEqual(["00", "0180"]);
  });
});

describe("pxTableId", () => {
  it("derives a stable id from the .px filename", () => {
    expect(
      pxTableId("https://statistik.csn.se/PXWeb/api/v1/sv/CSNstat/SU/E/SH/UT/SUSHUTE08.px"),
    ).toBe("SUSHUTE08");
  });
});

describe("pxweb provider pull (stubbed fetch)", () => {
  beforeEach(() => {
    process.env.PXWEB_CALL_SPACING_MS = "0";
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.PXWEB_CALL_SPACING_MS;
  });

  /** GET → metadata, POST → json-stat2 dataset, both at the table URL. */
  function stub(meta: PxWebMetadata, dataset: JsonStat2Dataset) {
    const calls: { method: string; body?: unknown }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string | URL, init?: RequestInit) => {
        const method = init?.method ?? "GET";
        calls.push({ method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
        const payload = method === "POST" ? dataset : meta;
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }),
    );
    return calls;
  }

  const CONFIG = {
    provider: "pxweb",
    tableUrls: ["https://statistik.csn.se/PXWeb/api/v1/sv/CSNstat/BE/BE0101.px"],
    refreshIntervalMinutes: 24 * 60,
  };

  it("is registered under its id", () => {
    expect(datasetProviderFor("pxweb")?.id).toBe("pxweb");
  });

  it("pulls metadata + data into one long CSV with a stable externalId", async () => {
    const calls = stub(META, DATASET);
    const files = await pxwebProvider.pull(CONFIG);
    expect(files).toHaveLength(1);
    expect(files[0]!.externalId).toBe("pxweb:BE0101");
    expect(files[0]!.fileName).toBe("pxweb-be0101.csv");

    const lines = files[0]!.csv.toString("utf8").trim().split("\n");
    expect(lines[0]).toBe(
      "Region,Region_label,Tid,Tid_label,ContentsCode,ContentsCode_label,value",
    );
    // Sorted body — four cells.
    expect(lines.slice(1)).toEqual([
      "00,Riket,2022,2022,BE0101N1,Folkmängd,10",
      "00,Riket,2023,2023,BE0101N1,Folkmängd,20",
      "0180,Stockholm,2022,2022,BE0101N1,Folkmängd,30",
      "0180,Stockholm,2023,2023,BE0101N1,Folkmängd,40",
    ]);
    // One GET (metadata) + one POST (data), and the POST requested json-stat2.
    expect(calls.map((c) => c.method)).toEqual(["GET", "POST"]);
    expect((calls[1]!.body as { response: { format: string } }).response.format).toBe("json-stat2");
  });

  it("identical upstream yields byte-identical CSV (upsert no-op)", async () => {
    stub(META, DATASET);
    const a = await pxwebProvider.pull(CONFIG);
    stub(META, DATASET);
    const b = await pxwebProvider.pull(CONFIG);
    expect(a[0]!.csv.equals(b[0]!.csv)).toBe(true);
  });

  it("rejects an invalid config before any fetch", async () => {
    const calls = stub(META, DATASET);
    await expect(pxwebProvider.pull({ provider: "pxweb", tableUrls: [] })).rejects.toThrow();
    expect(calls.length).toBe(0);
  });

  it("errors when a non-time dimension blows the cell guard", async () => {
    process.env.PXWEB_CELL_GUARD = "1";
    try {
      stub(META, DATASET);
      await expect(pxwebProvider.pull(CONFIG)).rejects.toThrow(/cells per period exceeds/);
    } finally {
      delete process.env.PXWEB_CELL_GUARD;
    }
  });
});
