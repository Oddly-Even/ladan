/**
 * Adapter detection from DCAT metadata — the seam that decides whether a known
 * built-in adapter can fetch the real data behind a distribution's metadata.
 * Pure and deterministic, so the tests are plain input/output.
 */
import { describe, expect, it } from "vitest";

import { detectAdapter } from "@/lib/source-catalog/adapter-detect";

describe("detectAdapter", () => {
  it("matches Kolada by host and pins a v3 base URL", () => {
    const match = detectAdapter({
      accessUrls: ["https://api.kolada.se/v3/data/kpi/N00945/municipality/1440"],
      formats: ["application/json"],
    });
    expect(match).toMatchObject({
      adapterId: "kolada",
      confidence: "high",
      hints: { baseUrl: "https://api.kolada.se/v3" },
    });
  });

  it("defaults Kolada to v3 when the URL carries no version", () => {
    const match = detectAdapter({ accessUrls: ["https://api.kolada.se/data"] });
    expect(match?.hints.baseUrl).toBe("https://api.kolada.se/v3");
  });

  it("matches SCB by host", () => {
    const match = detectAdapter({
      downloadUrls: ["https://api.scb.se/OV0104/v1/doris/sv/ssd/BE/BE0101"],
      formats: ["application/json"],
    });
    expect(match).toMatchObject({ adapterId: "scb", confidence: "high" });
  });

  it("detects OpenAPI via conformsTo and surfaces the spec URL", () => {
    const match = detectAdapter({
      accessUrls: ["https://example.gov.se/api/things"],
      conformsTo: ["https://example.gov.se/api/openapi.json"],
    });
    expect(match).toMatchObject({
      adapterId: "openapi",
      confidence: "medium",
      hints: { specUrl: "https://example.gov.se/api/openapi.json" },
    });
  });

  it("detects OpenAPI via an endpointDescription document URL", () => {
    const match = detectAdapter({
      endpointDescriptions: ["https://data.example.se/v1/swagger.json"],
    });
    expect(match?.adapterId).toBe("openapi");
  });

  it("falls back to rest_json for a bare JSON endpoint with no file", () => {
    const match = detectAdapter({
      accessUrls: ["https://opendata.example.se/api/v1/records.json"],
      formats: ["application/json"],
    });
    expect(match).toMatchObject({ adapterId: "rest_json", confidence: "low" });
  });

  it("does NOT fall back to rest_json when a direct download exists", () => {
    const match = detectAdapter({
      accessUrls: ["https://opendata.example.se/api"],
      downloadUrls: ["https://opendata.example.se/data.csv"],
      formats: ["text/csv"],
    });
    expect(match).toBeNull();
  });

  it("prefers the known host over a generic OpenAPI signal", () => {
    const match = detectAdapter({
      accessUrls: ["https://api.kolada.se/v3"],
      conformsTo: ["https://api.kolada.se/v3/openapi.json"],
    });
    expect(match?.adapterId).toBe("kolada");
  });

  it("returns null for a plain CSV distribution (existing ingest handles it)", () => {
    const match = detectAdapter({
      downloadUrls: ["https://example.se/befolkning.csv"],
      formats: ["text/csv"],
    });
    expect(match).toBeNull();
  });

  it("returns null on empty / unparseable signals", () => {
    expect(detectAdapter({})).toBeNull();
    expect(detectAdapter({ accessUrls: ["not a url"] })).toBeNull();
  });
});
