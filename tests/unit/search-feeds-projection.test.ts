import { describe, expect, it } from "vitest";
import { projectToFeeds, withinFilters, type FeedHit } from "@/lib/mcp/tools/search-feeds";
import type { RawSearchHit } from "@/lib/mcp/search-service";
import { FEED_PROVIDER } from "@oddly-even/kravla";

function rawHit(over: Partial<RawSearchHit> & { url: string }): RawSearchHit {
  return {
    text: over.text ?? "body",
    source_url: over.url,
    title: over.title ?? "Title",
    authority_tier: over.authority_tier ?? "general_web",
    score: over.score ?? 0,
    page_metadata: over.page_metadata ?? {
      provider: FEED_PROVIDER,
      link: over.url,
      published: "2025-06-01T00:00:00.000Z",
      updated: null,
      author: "Riksdagen",
      categories: ["sfs"],
      feedTitle: "Riksdagen – SFS",
      feedUrl: "https://data.riksdagen.se/...",
    },
  };
}

describe("search_feeds projection", () => {
  it("collapses multi-chunk hits to one row per entry, keeping the best score", () => {
    const hits = projectToFeeds(
      [
        rawHit({ url: "https://x.se/a", score: 0.3 }),
        rawHit({ url: "https://x.se/a", score: 0.9 }),
        rawHit({ url: "https://x.se/b", score: 0.5 }),
      ],
      { withScore: true },
    );
    expect(hits).toHaveLength(2);
    expect(hits[0]!.link).toBe("https://x.se/a");
    expect(hits[0]!.score).toBe(0.9);
  });

  it("maps feed metadata into structured fields", () => {
    const [h] = projectToFeeds([rawHit({ url: "https://x.se/a" })], { withScore: true });
    expect(h).toMatchObject({
      title: "Title",
      link: "https://x.se/a",
      published: "2025-06-01T00:00:00.000Z",
      author: "Riksdagen",
      categories: ["sfs"],
      source: "Riksdagen – SFS",
    });
  });

  it("nulls the score for recency results", () => {
    const [h] = projectToFeeds([rawHit({ url: "https://x.se/a", score: 0.7 })], {
      withScore: false,
    });
    expect(h!.score).toBeNull();
  });

  it("skips rows whose metadata isn't a feed entry", () => {
    const hits = projectToFeeds(
      [rawHit({ url: "https://x.se/a", page_metadata: { provider: "web" } })],
      {
        withScore: true,
      },
    );
    expect(hits).toHaveLength(0);
  });

  it("filters by since/until/category", () => {
    const h: FeedHit = {
      title: "t",
      link: "u",
      published: "2025-06-02T00:00:00.000Z",
      updated: null,
      author: null,
      categories: ["sfs", "lag"],
      source: null,
      snippet: "",
      authority_tier: "general_web",
      score: null,
    };
    expect(withinFilters(h, { since: "2025-06-01" })).toBe(true);
    expect(withinFilters(h, { since: "2025-06-03" })).toBe(false);
    expect(withinFilters(h, { until: "2025-06-03" })).toBe(true);
    expect(withinFilters(h, { until: "2025-06-01" })).toBe(false);
    expect(withinFilters(h, { category: "lag" })).toBe(true);
    expect(withinFilters(h, { category: "prop" })).toBe(false);
  });
});
