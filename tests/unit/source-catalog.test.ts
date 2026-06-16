import { describe, expect, it } from "vitest";
import {
  CATALOG_SECTORS,
  listCatalogEntries,
  listFeedTemplates,
  SOURCE_CATALOG,
} from "@/lib/source-catalog";
import { buildDatasetProviderConfig } from "@/lib/source-catalog/providers/config";

describe("source catalog", () => {
  it("ships a non-empty registry with unique ids, valid URLs, and known sectors", () => {
    expect(SOURCE_CATALOG.length).toBeGreaterThan(0);

    const ids = new Set(SOURCE_CATALOG.map((e) => e.id));
    expect(ids.size).toBe(SOURCE_CATALOG.length);

    for (const e of SOURCE_CATALOG) {
      expect(e.label.length).toBeGreaterThan(0);
      expect(e.sectors.length).toBeGreaterThan(0);
      for (const s of e.sectors) expect(CATALOG_SECTORS).toContain(s);
      if (e.kind !== "dataset") {
        expect(() => new URL(e.kind === "feed" ? e.feedUrl : e.seedUrl)).not.toThrow();
      }
    }
  });

  it("filters by kind and sector", () => {
    const feeds = listCatalogEntries({ kind: "feed" });
    const crawls = listCatalogEntries({ kind: "crawl" });
    const datasets = listCatalogEntries({ kind: "dataset" });
    expect(feeds.length).toBeGreaterThan(0);
    expect(crawls.length).toBeGreaterThan(0);
    expect(datasets.length).toBeGreaterThan(0);
    expect(feeds.length + crawls.length + datasets.length).toBe(SOURCE_CATALOG.length);

    const bygg = listCatalogEntries({ sector: "bygg" });
    expect(bygg.length).toBeGreaterThan(0);
    for (const e of bygg) expect(e.sectors).toContain("bygg");

    const byggCrawls = listCatalogEntries({ kind: "crawl", sector: "utbildning" });
    for (const e of byggCrawls) {
      expect(e.kind).toBe("crawl");
      expect(e.sectors).toContain("utbildning");
    }
  });

  it("builds Riksdagen entries as utformat=rss feed URLs", () => {
    const riksdagen = listCatalogEntries({ kind: "feed" }).filter(
      (e) => e.provider === "Riksdagen",
    );
    expect(riksdagen.length).toBeGreaterThan(0);
    for (const e of riksdagen) {
      expect(
        e.kind === "feed" && /utformat=rss/.test(e.feedUrl),
        `${e.id} should be an RSS feed URL`,
      ).toBe(true);
    }
  });

  it("includes the verified shortcuts (feeds and crawl presets)", () => {
    const ids = new Set(SOURCE_CATALOG.map((e) => e.id));
    expect(ids.has("riksdagen-sfs")).toBe(true);
    expect(ids.has("skr-press")).toBe(true);
    expect(ids.has("boverket-pbl-kunskapsbanken")).toBe(true);
    expect(ids.has("skolverket-undervisning")).toBe(true);
  });

  it("rebuilds a dataset config from an edited selection (the /open-data edit path)", () => {
    // The update command resolves provider + catalogEntryId from the existing
    // source and rebuilds the config from the new flat payload — this is that
    // rebuild step. A changed selection lands; provenance + cadence are kept.
    const kolada = buildDatasetProviderConfig("kolada", {
      catalogEntryId: "kolada-default",
      municipalityCodes: ["1480", "0180"],
      kpiGroupIds: ["G1", "G2"],
      refreshIntervalMinutes: 7 * 24 * 60,
    });
    expect(kolada).toMatchObject({
      provider: "kolada",
      catalogEntryId: "kolada-default",
      municipalityCodes: ["1480", "0180"],
      kpiGroupIds: ["G1", "G2"],
      refreshIntervalMinutes: 7 * 24 * 60,
    });

    // SCB: optional municipality filter omitted, cadence defaults to daily.
    const scb = buildDatasetProviderConfig("scb", {
      catalogEntryId: "scb-statistikdatabasen",
      tableIds: ["TAB1267"],
    });
    expect(scb).toMatchObject({
      provider: "scb",
      catalogEntryId: "scb-statistikdatabasen",
      tableIds: ["TAB1267"],
      refreshIntervalMinutes: 24 * 60,
    });

    // Cross-provider junk never reaches the stored config; the omitted
    // optional geo filter carries no value.
    expect(scb).not.toHaveProperty("kpiGroupIds");
    expect((scb as { municipalityCodes?: unknown }).municipalityCodes).toBeUndefined();

    // An invalid selection (kolada requires both fields) is rejected.
    expect(() =>
      buildDatasetProviderConfig("kolada", { municipalityCodes: ["1480"], kpiGroupIds: [] }),
    ).toThrow();
  });

  it("keeps the legacy FeedTemplate projection wire-compatible", () => {
    const templates = listFeedTemplates();
    expect(templates.length).toBe(listCatalogEntries({ kind: "feed" }).length);
    for (const t of templates) {
      expect(Object.keys(t).sort()).toEqual(["description", "feedUrl", "id", "label", "provider"]);
    }
  });
});
