import { describe, expect, it } from "vitest";
import {
  CATALOG_SECTORS,
  findCatalogEntryByUrl,
  findFeedTemplateByUrl,
  listCatalogEntries,
  listFeedTemplates,
  SOURCE_CATALOG,
} from "@/lib/source-catalog";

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

  it("keeps the legacy FeedTemplate projection wire-compatible", () => {
    const templates = listFeedTemplates();
    expect(templates.length).toBe(listCatalogEntries({ kind: "feed" }).length);
    for (const t of templates) {
      expect(Object.keys(t).sort()).toEqual(["description", "feedUrl", "id", "label", "provider"]);
    }
  });

  it("round-trips known URLs and rejects unknown ones", () => {
    const sfs = listFeedTemplates().find((t) => t.id === "riksdagen-sfs")!;
    expect(findFeedTemplateByUrl(sfs.feedUrl)?.id).toBe("riksdagen-sfs");

    const boverket = listCatalogEntries({ kind: "crawl" }).find(
      (e) => e.id === "boverket-pbl-kunskapsbanken",
    )!;
    if (boverket.kind !== "crawl") throw new Error("unreachable");
    expect(findCatalogEntryByUrl(boverket.seedUrl)?.id).toBe("boverket-pbl-kunskapsbanken");
    // Trailing-slash difference still matches (normalized).
    expect(findCatalogEntryByUrl(boverket.seedUrl.replace(/\/$/, ""))?.id).toBe(
      "boverket-pbl-kunskapsbanken",
    );
    // The feed-only lookup never returns a crawl entry.
    expect(findFeedTemplateByUrl(boverket.seedUrl)).toBeNull();

    expect(findCatalogEntryByUrl("https://example.com/feed.xml")).toBeNull();
    expect(findCatalogEntryByUrl("not a url")).toBeNull();
  });
});
