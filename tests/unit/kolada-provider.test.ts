/**
 * Kolada dataset provider — pure-logic coverage with a stubbed `fetch`:
 * config validation, group→CSV shaping, stable externalIds, pagination,
 * deleted/null filtering, and the sorted byte layout that makes unchanged
 * pulls hash-identical.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { koladaProvider, listKoladaMunicipalities } from "@/lib/source-catalog/providers/kolada";
import { datasetProviderFor } from "@/lib/source-catalog/providers/types";

type Stub = Record<string, unknown | unknown[]>;

/** Map URL-prefix → JSON payload (or a list of payloads for sequential pages). */
function stubFetch(routes: Stub) {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL) => {
      const href = String(url);
      calls.push(href);
      for (const [prefix, payload] of Object.entries(routes)) {
        if (href.startsWith(prefix)) {
          const body = Array.isArray(payload) ? payload.shift() : payload;
          return new Response(JSON.stringify(body), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
      }
      return new Response("not found", { status: 404 });
    }),
  );
  return calls;
}

const BASE = "https://api.kolada.se/v3";

const GROUPS = {
  values: [
    {
      id: "G1",
      title: "Befolkning",
      members: [
        { member_id: "N01", member_title: "Folkmängd" },
        { member_id: "N02", member_title: "Medelålder" },
      ],
    },
  ],
  next_url: null,
};

const MUNIS = {
  values: [
    { id: "1440", title: "Ale", type: "K" },
    { id: "0014", title: "Västra Götaland", type: "L" },
  ],
  next_url: null,
};

const DATA = {
  values: [
    {
      kpi: "N01",
      period: 2024,
      municipality: "1440",
      values: [
        { gender: "T", value: 33000, isdeleted: false },
        { gender: "T", value: null, isdeleted: false }, // null → skipped
      ],
    },
    {
      kpi: "N02",
      period: 2024,
      municipality: "1440",
      values: [{ gender: "T", value: 41.2, isdeleted: true }], // deleted → skipped
    },
  ],
  next_url: null,
};

const CONFIG = {
  provider: "kolada",
  municipalityCodes: ["1440"],
  kpiGroupIds: ["G1"],
  refreshIntervalMinutes: 24 * 60,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("kolada provider", () => {
  it("is registered under its id", () => {
    expect(datasetProviderFor("kolada")?.id).toBe("kolada");
    expect(datasetProviderFor("nope")).toBeNull();
  });

  it("rejects an invalid config before any fetch", async () => {
    const calls = stubFetch({});
    await expect(
      koladaProvider.pull({ provider: "kolada", municipalityCodes: ["x"], kpiGroupIds: [] }),
    ).rejects.toThrow();
    expect(calls.length).toBe(0);
  });

  it("produces one CSV per group with stable externalId and filtered rows", async () => {
    stubFetch({
      [`${BASE}/kpi_groups`]: GROUPS,
      [`${BASE}/municipality`]: MUNIS,
      [`${BASE}/data/kpi/`]: DATA,
    });
    const files = await koladaProvider.pull(CONFIG);
    expect(files.length).toBe(1);
    expect(files[0]!.fileName).toBe("kolada-befolkning-g1.csv");
    expect(files[0]!.externalId).toBe("kolada:G1");

    const lines = files[0]!.csv.toString("utf8").trim().split("\n");
    expect(lines[0]).toBe("municipality_code,municipality,kpi_id,kpi_title,year,gender,value");
    // One surviving row: N01/T/33000 (null value and isdeleted rows dropped).
    expect(lines.slice(1)).toEqual(["1440,Ale,N01,Folkmängd,2024,T,33000"]);
  });

  it("identical upstream data yields byte-identical CSVs (upsert no-op upstream)", async () => {
    stubFetch({
      [`${BASE}/kpi_groups`]: GROUPS,
      [`${BASE}/municipality`]: MUNIS,
      [`${BASE}/data/kpi/`]: DATA,
    });
    const a = await koladaProvider.pull(CONFIG);
    stubFetch({
      [`${BASE}/kpi_groups`]: GROUPS,
      [`${BASE}/municipality`]: MUNIS,
      [`${BASE}/data/kpi/`]: DATA,
    });
    const b = await koladaProvider.pull(CONFIG);
    expect(a[0]!.csv.equals(b[0]!.csv)).toBe(true);
  });

  it("follows next_url pagination on the data endpoint", async () => {
    const page1 = {
      values: [DATA.values[0]],
      next_url: `${BASE}/data/kpi/N01,N02/municipality/1440?page=2`,
    };
    const page2 = { values: [], next_url: null };
    stubFetch({
      [`${BASE}/kpi_groups`]: GROUPS,
      [`${BASE}/municipality`]: MUNIS,
      [`${BASE}/data/kpi/`]: [page1, page2],
    });
    const files = await koladaProvider.pull(CONFIG);
    expect(files[0]!.csv.toString("utf8")).toContain("1440,Ale,N01");
  });

  it("throws on an unknown KPI group", async () => {
    stubFetch({
      [`${BASE}/kpi_groups`]: GROUPS,
      [`${BASE}/municipality`]: MUNIS,
    });
    await expect(koladaProvider.pull({ ...CONFIG, kpiGroupIds: ["NOPE"] })).rejects.toThrow(
      /KPI group NOPE not found/,
    );
  });

  it("listKoladaMunicipalities returns kommuner only", async () => {
    stubFetch({ [`${BASE}/municipality`]: MUNIS });
    const munis = await listKoladaMunicipalities();
    expect(munis).toEqual([{ id: "1440", title: "Ale" }]);
  });

  it("escapes CSV fields containing commas and quotes", async () => {
    stubFetch({
      [`${BASE}/kpi_groups`]: {
        values: [
          {
            id: "G2",
            title: "Special",
            members: [{ member_id: "N03", member_title: 'Kostnad, kr/inv "total"' }],
          },
        ],
        next_url: null,
      },
      [`${BASE}/municipality`]: MUNIS,
      [`${BASE}/data/kpi/`]: {
        values: [
          {
            kpi: "N03",
            period: 2024,
            municipality: "1440",
            values: [{ gender: "T", value: 12.5 }],
          },
        ],
        next_url: null,
      },
    });
    const files = await koladaProvider.pull({ ...CONFIG, kpiGroupIds: ["G2"] });
    expect(files[0]!.csv.toString("utf8")).toContain('"Kostnad, kr/inv ""total"""');
  });
});
