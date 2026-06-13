/**
 * API framework classification. Fixtures are taken from REAL dataportal.se data
 * services surveyed June 2026 (Kolada, PxWeb at CSN/SCB, OGC WMS/WFS via the
 * geodata.se protocol codelist, ArcGIS, Riksdagen JSON), so the matchers are
 * pinned against the shapes publishers actually emit.
 */
import { describe, expect, it } from "vitest";

import {
  classifyFromBody,
  classifyFromMetadata,
  frameworkIsTabular,
  probeFramework,
} from "@/lib/source-catalog/api-framework";

describe("classifyFromMetadata", () => {
  it("Kolada by host (tabular, high)", () => {
    const m = classifyFromMetadata({
      endpointUrls: ["https://api.kolada.se/v3/data/kpi/N00945/municipality/1440"],
    });
    expect(m).toMatchObject({ framework: "kolada", confidence: "high", tabular: true });
  });

  it("PxWeb by /PXWeb/api/ path (CSN)", () => {
    const m = classifyFromMetadata({
      endpointUrls: ["https://statistik.csn.se/PXWeb/api/v1/sv/CSNstat/SU/E/SH/UT/SUSHUTE08.px"],
    });
    expect(m).toMatchObject({ framework: "pxweb", confidence: "high", tabular: true });
    expect(m?.hints.tablePath).toContain("SUSHUTE08.px");
  });

  it("PxWeb by SCB doris/ssd path", () => {
    const m = classifyFromMetadata({
      endpointUrls: ["https://api.scb.se/OV0104/v1/doris/sv/ssd/BE/BE0101/BE0101A"],
    });
    expect(m?.framework).toBe("pxweb");
  });

  it("OGC WMS by conformsTo protocol code (high, non-tabular)", () => {
    const m = classifyFromMetadata({
      endpointUrls: [
        "https://geodata.scb.se/geoserver/stat/wms?service=wms&request=GetCapabilities",
      ],
      conformsTo: ["https://resources.geodata.se/codelist/metadata/protokoll.xml#HTTP:OGC:WMS"],
    });
    expect(m).toMatchObject({ framework: "ogc_wms", confidence: "high", tabular: false });
  });

  it("OGC WFS by Trafikverket MapService .axd URL", () => {
    const m = classifyFromMetadata({
      endpointUrls: [
        "http://geo-inspire.trafikverket.se/MapService/wfs.axd/TN_RoadTransportNetwork",
      ],
    });
    expect(m?.framework).toBe("ogc_wfs");
  });

  it("INSPIRE Atom download by conformsTo code", () => {
    const m = classifyFromMetadata({
      conformsTo: [
        "https://resources.geodata.se/codelist/metadata/protokoll.xml#HTTP:Nedladdning:Atom",
      ],
    });
    expect(m).toMatchObject({ framework: "atom", tabular: false });
  });

  it("ArcGIS REST by /arcgis/rest/services/ path", () => {
    const m = classifyFromMetadata({
      endpointUrls: [
        "https://ext-geodata-nationella-visning.lansstyrelsen.se/arcgis/rest/services/LST/X/MapServer",
      ],
    });
    expect(m).toMatchObject({ framework: "arcgis", tabular: false });
  });

  it("bespoke JSON REST (Riksdagen) — low confidence, tabular", () => {
    const m = classifyFromMetadata({
      endpointUrls: ["https://data.riksdagen.se/dokumentlista/?avd=ledamot&utformat=json"],
    });
    expect(m).toMatchObject({ framework: "rest_json", confidence: "low", tabular: true });
  });

  it("OpenAPI by conformsTo spec link, with hint", () => {
    const m = classifyFromMetadata({
      endpointUrls: ["https://gw.api.bolagsverket.se/ssbtgo/v1"],
      conformsTo: ["https://gw.api.bolagsverket.se/ssbtgo/v1/openapi.json"],
    });
    expect(m).toMatchObject({ framework: "openapi", confidence: "medium", tabular: true });
    expect(m?.hints.specUrl).toContain("openapi.json");
  });

  it("protocol code wins over URL shape", () => {
    // A GeoServer URL that also looks JSON-ish: the WFS code is authoritative.
    const m = classifyFromMetadata({
      endpointUrls: ["https://geodata.example.se/geoserver/ows?service=wfs&outputFormat=json"],
      conformsTo: ["https://resources.geodata.se/codelist/metadata/protokoll.xml#HTTP:OGC:WFS"],
    });
    expect(m?.framework).toBe("ogc_wfs");
  });

  it("returns null when no endpoint or code is recognisable", () => {
    expect(classifyFromMetadata({})).toBeNull();
    expect(classifyFromMetadata({ endpointUrls: ["not a url"] })).toBeNull();
    expect(classifyFromMetadata({ endpointUrls: ["https://example.se/page.html"] })).toBeNull();
  });
});

describe("frameworkIsTabular", () => {
  it("statistics + REST are tabular; geo is not", () => {
    expect(frameworkIsTabular("kolada")).toBe(true);
    expect(frameworkIsTabular("pxweb")).toBe(true);
    expect(frameworkIsTabular("rest_json")).toBe(true);
    expect(frameworkIsTabular("ogc_wms")).toBe(false);
    expect(frameworkIsTabular("arcgis")).toBe(false);
  });
});

describe("classifyFromBody", () => {
  it("PxWeb metadata body (variables[].code)", () => {
    const body = JSON.stringify({
      title: "Studiehjälp",
      variables: [{ code: "Region", text: "region", values: ["00"] }],
    });
    expect(classifyFromBody("application/json", body)).toEqual({
      framework: "pxweb",
      confidence: "high",
    });
  });

  it("OpenAPI document", () => {
    expect(classifyFromBody("application/json", '{"openapi":"3.0.3","paths":{}}')).toMatchObject({
      framework: "openapi",
    });
  });

  it("OGC WMS GetCapabilities XML (namespaced root)", () => {
    expect(
      classifyFromBody("application/xml", '<?xml version="1.0"?><WMS_Capabilities>'),
    ).toMatchObject({ framework: "ogc_wms" });
  });

  it("generic JSON falls to rest_json (medium)", () => {
    // The live Kolada body looks like generic JSON — the URL is what makes it Kolada.
    const body = '{"values":[{"id":"G2KPI1","members":[]}]}';
    expect(classifyFromBody("application/json", body)).toEqual({
      framework: "rest_json",
      confidence: "medium",
    });
  });

  it("returns null for uninformative body", () => {
    expect(classifyFromBody("text/html", "<html><body>hello</body></html>")).toBeNull();
  });
});

describe("probeFramework", () => {
  const okFetch = (contentType: string, body: string): typeof fetch =>
    (async () =>
      new Response(body, {
        status: 200,
        headers: { "content-type": contentType },
      })) as unknown as typeof fetch;

  it("upgrades an ambiguous URL using the body (rest_json → pxweb)", async () => {
    const m = await probeFramework(
      { endpointUrls: ["https://stats.example.se/api/v1/table"] },
      {
        fetchImpl: okFetch(
          "application/json",
          JSON.stringify({ title: "t", variables: [{ code: "Year", values: ["2024"] }] }),
        ),
      },
    );
    expect(m).toMatchObject({ framework: "pxweb", confidence: "high" });
    expect(m?.reason).toMatch(/live probe/);
  });

  it("does NOT downgrade a high-confidence metadata match on a generic body", async () => {
    const m = await probeFramework(
      { endpointUrls: ["https://api.kolada.se/v3/kpi_groups"] },
      { fetchImpl: okFetch("application/json", '{"values":[]}') },
    );
    expect(m?.framework).toBe("kolada"); // body rest_json (medium) loses to kolada (high)
  });

  it("falls back to the metadata verdict when the fetch fails (egress blocked)", async () => {
    const failing = (async () => {
      throw new Error("Host resolves to a private/reserved IP");
    }) as unknown as typeof fetch;
    const m = await probeFramework(
      { endpointUrls: ["https://statistik.csn.se/PXWeb/api/v1/sv/x/T.px"] },
      { fetchImpl: failing },
    );
    expect(m).toMatchObject({ framework: "pxweb", confidence: "high" });
  });

  it("falls back on a non-2xx response", async () => {
    const notFound = (async () => new Response("nope", { status: 404 })) as unknown as typeof fetch;
    const m = await probeFramework(
      { endpointUrls: ["https://data.riksdagen.se/dokumentlista/?utformat=json"] },
      { fetchImpl: notFound },
    );
    expect(m?.framework).toBe("rest_json"); // metadata verdict preserved
  });

  it("returns null when there is no endpoint to probe", async () => {
    expect(await probeFramework({})).toBeNull();
  });
});
