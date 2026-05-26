import { createHash } from "node:crypto";
import { RobotsTxtFile, Sitemap, parseSitemap } from "@crawlee/utils";
import { logger } from "@/lib/logger";

const HEAD_PROBE_TIMEOUT_MS = 4_000;

async function headExists(url: string): Promise<boolean> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), HEAD_PROBE_TIMEOUT_MS);
  try {
    const res = await fetch(url, { method: "HEAD", signal: ac.signal });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Discover sitemap URLs for a given seed. Checks robots.txt first, then
 * falls back to HEAD-probing /sitemap.xml and /sitemap_index.xml.
 * Returns the resolved sitemap location URLs (not the page URLs within them).
 */
export async function discoverSitemapLocations(seedUrl: string): Promise<string[]> {
  const seedOrigin = new URL(seedUrl).origin;

  let candidates: string[] = [];
  try {
    const robots = await RobotsTxtFile.find(seedUrl);
    const fromRobots = robots.getSitemaps?.() ?? [];
    if (fromRobots.length > 0) {
      candidates = fromRobots;
    }
  } catch (err) {
    logger.debug({ err: String(err) }, "robots.txt unreachable during sitemap probe");
  }

  if (candidates.length === 0) {
    const defaults = [`${seedOrigin}/sitemap.xml`, `${seedOrigin}/sitemap_index.xml`];
    candidates = (await Promise.all(defaults.map(headExists))).flatMap((ok, i) =>
      ok && defaults[i] ? [defaults[i]] : [],
    );
  }

  return candidates;
}

/**
 * Load all page URLs from the discovered sitemaps for a seed URL.
 */
export async function loadSitemapUrls(seedUrl: string): Promise<string[]> {
  const locations = await discoverSitemapLocations(seedUrl);
  const urls: string[] = [];

  for (const smUrl of locations) {
    try {
      const sm = await Sitemap.load(smUrl);
      urls.push(...sm.urls);
    } catch (err) {
      logger.debug({ smUrl, err: String(err) }, "sitemap not loadable");
    }
  }

  return urls;
}

export type SitemapEntry = {
  url: string;
  lastmod: Date | null;
};

export type SitemapData = {
  entries: SitemapEntry[];
  hash: string;
};

/**
 * Load sitemap URLs with `lastmod` metadata and compute a deterministic hash
 * of the (url, lastmod) tuples. The hash lets callers short-circuit a refresh
 * run when the sitemap hasn't changed since the last crawl.
 */
export async function loadSitemapData(seedUrl: string): Promise<SitemapData> {
  const locations = await discoverSitemapLocations(seedUrl);
  const entries: SitemapEntry[] = [];

  for (const smUrl of locations) {
    try {
      const sources = [{ type: "url" as const, url: smUrl }];
      for await (const item of parseSitemap(sources)) {
        entries.push({
          url: item.loc,
          lastmod: item.lastmod ?? null,
        });
      }
    } catch (err) {
      logger.debug({ smUrl, err: String(err) }, "sitemap not loadable");
    }
  }

  const hashInput = entries
    .map((e) => `${e.url}\t${e.lastmod?.toISOString() ?? ""}`)
    .sort()
    .join("\n");
  const hash = createHash("sha256").update(hashInput).digest("hex");

  return { entries, hash };
}
