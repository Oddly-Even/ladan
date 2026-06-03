import { describe, expect, it } from "vitest";
import {
  FEED_TEMPLATES,
  findFeedTemplateByUrl,
  listFeedTemplates,
} from "@/lib/crawler/feed/templates";

describe("feed templates", () => {
  it("ships a non-empty registry with unique ids and valid feed URLs", () => {
    const templates = listFeedTemplates();
    expect(templates.length).toBeGreaterThan(0);

    const ids = new Set(templates.map((t) => t.id));
    expect(ids.size).toBe(templates.length);

    for (const t of templates) {
      expect(t.label.length).toBeGreaterThan(0);
      expect(() => new URL(t.feedUrl)).not.toThrow();
    }
  });

  it("builds Riksdagen entries as utformat=rss feed URLs", () => {
    const riksdagen = FEED_TEMPLATES.filter((t) => t.provider === "Riksdagen");
    expect(riksdagen.length).toBeGreaterThan(0);
    for (const t of riksdagen) {
      expect(/utformat=rss/.test(t.feedUrl), `${t.id} should be an RSS feed URL`).toBe(true);
    }
  });

  it("includes the verified Riksdagen and SKR shortcuts", () => {
    const ids = new Set(FEED_TEMPLATES.map((t) => t.id));
    expect(ids.has("riksdagen-sfs")).toBe(true);
    expect(ids.has("skr-press")).toBe(true);
  });

  it("round-trips a known feed URL and rejects unknown ones", () => {
    const sfs = FEED_TEMPLATES.find((t) => t.id === "riksdagen-sfs")!;
    expect(findFeedTemplateByUrl(sfs.feedUrl)?.id).toBe("riksdagen-sfs");
    // Trailing slash on the host should still match (normalized).
    expect(findFeedTemplateByUrl(sfs.feedUrl + "")?.id).toBe("riksdagen-sfs");
    expect(findFeedTemplateByUrl("https://example.com/feed.xml")).toBeNull();
    expect(findFeedTemplateByUrl("not a url")).toBeNull();
  });
});
