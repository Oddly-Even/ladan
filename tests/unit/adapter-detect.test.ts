/**
 * Adapter detection — maps a detected API framework to whether Ladan has an
 * ingest adapter that can turn it into a queryable tabular dataset. Builds on
 * api-framework (tested separately); here we assert the availability mapping.
 */
import { describe, expect, it } from "vitest";

import { detectAdapter, detectAdapterProbed } from "@/lib/source-catalog/adapter-detect";

describe("detectAdapter", () => {
  it("Kolada → available built-in adapter", () => {
    const m = detectAdapter({
      endpointUrls: ["https://api.kolada.se/v3/data/kpi/N00945/municipality/1440"],
    });
    expect(m).toMatchObject({
      framework: "kolada",
      adapterId: "kolada",
      availability: "available",
      tabular: true,
    });
  });

  it("PxWeb → planned adapter (no provider yet, but a known shape)", () => {
    const m = detectAdapter({
      endpointUrls: ["https://statistik.csn.se/PXWeb/api/v1/sv/CSNstat/SU/T.px"],
    });
    expect(m).toMatchObject({ framework: "pxweb", adapterId: "pxweb", availability: "planned" });
  });

  it("generic JSON REST → needs a per-source mapping", () => {
    const m = detectAdapter({
      endpointUrls: ["https://data.riksdagen.se/dokumentlista/?utformat=json"],
    });
    expect(m).toMatchObject({
      framework: "rest_json",
      adapterId: null,
      availability: "needs_mapping",
      tabular: true,
    });
  });

  it("OpenAPI → needs a per-source mapping (operation choice)", () => {
    const m = detectAdapter({
      endpointUrls: ["https://gw.api.bolagsverket.se/ssbtgo/v1"],
      conformsTo: ["https://gw.api.bolagsverket.se/ssbtgo/v1/openapi.json"],
    });
    expect(m).toMatchObject({ framework: "openapi", availability: "needs_mapping" });
  });

  it("OGC WMS → unsupported (geospatial, not a tabular dataset)", () => {
    const m = detectAdapter({
      conformsTo: ["https://resources.geodata.se/codelist/metadata/protokoll.xml#HTTP:OGC:WMS"],
      endpointUrls: ["https://geodata.scb.se/geoserver/stat/wms?service=wms"],
    });
    expect(m).toMatchObject({ framework: "ogc_wms", availability: "unsupported", tabular: false });
  });

  it("ArcGIS → unsupported", () => {
    const m = detectAdapter({
      endpointUrls: ["https://x.lansstyrelsen.se/arcgis/rest/services/LST/Y/MapServer"],
    });
    expect(m?.availability).toBe("unsupported");
  });

  it("returns null for a plain file distribution (no API endpoint)", () => {
    expect(detectAdapter({ endpointUrls: ["https://example.se/befolkning.csv"] })).toBeNull();
    expect(detectAdapter({})).toBeNull();
  });
});

describe("detectAdapterProbed", () => {
  it("sharpens an ambiguous endpoint into an available adapter via the body", async () => {
    // URL alone is generic JSON REST; the body reveals Kolada is not it —
    // here the body reveals PxWeb (planned). Confirms probe → mapping flows.
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ title: "t", variables: [{ code: "Year", values: [] }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch;
    const m = await detectAdapterProbed(
      { endpointUrls: ["https://stats.example.se/api/v1/table"] },
      { fetchImpl },
    );
    expect(m).toMatchObject({ framework: "pxweb", availability: "planned" });
  });

  it("degrades to the metadata verdict when the probe cannot reach the host", async () => {
    const failing = (async () => {
      throw new Error("egress blocked");
    }) as unknown as typeof fetch;
    const m = await detectAdapterProbed(
      { endpointUrls: ["https://api.kolada.se/v3/kpi_groups"] },
      { fetchImpl: failing },
    );
    expect(m).toMatchObject({ adapterId: "kolada", availability: "available" });
  });
});
