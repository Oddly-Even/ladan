/**
 * Fixture <-> source-URL mapping. The URL matters because Readability and
 * Defuddle resolve relative links/images against it, so the harness must feed
 * each fixture the page it was actually fetched from.
 *
 * To add a page: add an entry here, then `bun run extraction:fidelity:fetch`
 * to download it into ./fixtures, then `bun run extraction:fidelity`.
 */
export const FIXTURE_URLS: Record<string, string> = {
  // Municipal homepages — listing/nav-heavy pages where Readability tends to
  // over-prune or bail (the case extract.ts's cheerio fallback exists for).
  "goteborg-home.html": "https://www.goteborg.se/",
  "malmo-home.html": "https://www.malmo.se/",
  "stockholm-home.html": "https://www.stockholm.se/",
  "uppsala-home.html": "https://www.uppsala.se/",
  // Deeper municipal content / service pages — the real RAG ingest target.
  "goteborg-kommun-politik.html": "https://www.goteborg.se/wps/portal/start/kommun-och-politik",
  "malmo-utbildning.html": "https://www.malmo.se/Service/Utbildning-och-forskola.html",
  // Article-shaped page — both extractors should agree closely here.
  "en-wikipedia-web-crawler.html": "https://en.wikipedia.org/wiki/Web_crawler",
};

/** URL for a fixture filename; falls back to a synthetic about:fixture URL. */
export function fixtureUrl(file: string): string {
  return FIXTURE_URLS[file] ?? `https://example.invalid/${file}`;
}
