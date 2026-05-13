/**
 * Thin wrapper around Crawlee `CheerioCrawler` for Phase 1.
 *
 * - HTTP only (no headless browser).
 * - Respects robots.txt.
 * - Same-hostname depth-limited link enqueuing.
 * - Optional HTTP basic-auth via a pre-navigation hook.
 * - Crawlee's persistent storage is disabled per call (we don't need
 *   resumable runs at this stage; the BullMQ retry config covers job-level
 *   resumption).
 *
 * Returns an array of `{ url, title, rawText }` for the caller (the worker
 * handler) to hash → chunk → embed → persist.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// Direct @crawlee/* subpackage imports — see preview.ts for the reason.
import { CheerioCrawler } from "@crawlee/cheerio";
import { Configuration } from "@crawlee/core";
import { Sitemap } from "@crawlee/utils";
import { isInSeedScope, pathPrefixGlobs } from "./scope";

export type CrawlPage = {
  url: string;
  title: string | null;
  rawText: string;
};

export type CrawlRunnerInput = {
  seedUrl: string;
  crawlType: "crawl" | "sitemap";
  depth: number;
  httpAuth?: { user: string; password: string } | null;
  maxRequestsPerCrawl?: number;
};

export async function runCrawl(input: CrawlRunnerInput): Promise<CrawlPage[]> {
  const pages: CrawlPage[] = [];

  // Isolated per-call storage so concurrent runs (or test re-runs) don't
  // share Crawlee's request-queue/dataset state.
  const storageDir = mkdtempSync(join(tmpdir(), "crawlee-"));
  const config = new Configuration({
    persistStorage: false,
    storageClientOptions: { localDataDirectory: storageDir },
  });

  const basicAuthHeader = input.httpAuth
    ? "Basic " +
      Buffer.from(`${input.httpAuth.user}:${input.httpAuth.password}`).toString("base64")
    : null;

  const crawler = new CheerioCrawler(
    {
      maxConcurrency: 2,
      maxRequestRetries: 3,
      requestHandlerTimeoutSecs: 30,
      respectRobotsTxtFile: true,
      maxRequestsPerCrawl: input.maxRequestsPerCrawl ?? 200,
      ...(basicAuthHeader && {
        preNavigationHooks: [
          async ({ request }) => {
            request.headers = { ...request.headers, Authorization: basicAuthHeader };
          },
        ],
      }),
      async requestHandler({ $, request, enqueueLinks }) {
        const title = $("title").first().text().trim() || null;
        const text = $("body").text().replace(/\s+/g, " ").trim();
        pages.push({
          url: request.loadedUrl ?? request.url,
          title,
          rawText: text,
        });

        if (input.crawlType === "crawl" && input.depth > 0) {
          // Scope link-following to the seed URL's path prefix — matches
          // operator intuition ("I added /upplev because I only care about
          // /upplev"). For a full-site crawl, seed with the site root.
          await enqueueLinks({
            strategy: "same-hostname",
            globs: pathPrefixGlobs(input.seedUrl),
          });
        }
        // sitemap mode: no link-following — the sitemap is the authoritative
        // list of URLs and we already filtered it before queueing.
      },
    },
    config,
  );

  try {
    if (input.crawlType === "sitemap") {
      const { urls } = await Sitemap.load(input.seedUrl);
      // Apply the seed-prefix scope to sitemap URLs too — `crawlType=sitemap`
      // shouldn't bypass the operator's stated intent ("I seeded /upplev,
      // I only want /upplev/* content"). To ingest the whole sitemap, seed
      // with the site root.
      const scopedUrls = urls.filter((u) => isInSeedScope(input.seedUrl, u));
      await crawler.addRequests(scopedUrls);
    } else {
      await crawler.addRequests([input.seedUrl]);
    }

    await crawler.run();
  } finally {
    await crawler.teardown();
    rmSync(storageDir, { recursive: true, force: true });
  }

  return pages;
}
