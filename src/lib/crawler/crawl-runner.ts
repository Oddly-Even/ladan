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
import { extractContent } from "./extract";

export type CrawlPage = {
  url: string;
  title: string | null;
  rawText: string;
};

/**
 * Per-URL failure surfaced from Crawlee's `failedRequestHandler` — fires
 * AFTER retries are exhausted. Classified into a small enum so the UI can
 * render badge variants + the operator can filter "show only timeouts".
 */
export type FailedUrl = {
  url: string;
  status: "http_error" | "timeout" | "fetch_error";
  httpStatus?: number;
  errorMessage: string;
};

export type CrawlOutcome = {
  ok: CrawlPage[];
  failed: FailedUrl[];
};

export type CrawlRunnerInput = {
  seedUrl: string;
  crawlType: "crawl" | "sitemap";
  depth: number;
  httpAuth?: { user: string; password: string } | null;
  maxRequestsPerCrawl?: number;
};

function classifyError(
  error: unknown,
  httpStatus: number | undefined,
): { status: FailedUrl["status"]; httpStatus?: number } {
  if (httpStatus !== undefined && httpStatus >= 400) {
    return { status: "http_error", httpStatus };
  }
  const name = error instanceof Error ? error.name : "";
  const message = error instanceof Error ? error.message : String(error);
  if (name === "AbortError" || /timeout/i.test(message)) return { status: "timeout" };
  return { status: "fetch_error" };
}

export async function runCrawl(input: CrawlRunnerInput): Promise<CrawlOutcome> {
  const pages: CrawlPage[] = [];
  const failed: FailedUrl[] = [];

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
      preNavigationHooks: [
        // Disable HTTP/2 — `got` + `http2-wrapper` has a strict origin-vs-server
        // check that rejects responses where the server's `:authority` includes
        // an explicit `:443` and the request URL didn't (some CDN/origin combos
        // do this, e.g. `oddlyeven.se`). Falling back to HTTP/1.1 sidesteps
        // the bug; perf cost is irrelevant for polite crawls.
        async (_ctx, gotOptions) => {
          (gotOptions as { http2?: boolean }).http2 = false;
        },
        ...(basicAuthHeader
          ? [
              async ({ request }: { request: { headers?: Record<string, string> } }) => {
                request.headers = { ...(request.headers ?? {}), Authorization: basicAuthHeader };
              },
            ]
          : []),
      ],
      async requestHandler({ $, request, enqueueLinks }) {
        const url = request.loadedUrl ?? request.url;
        // Markdown via Readability+Turndown (with cheerio noise-strip fallback).
        // Stops `<script>` contents from polluting chunks and preserves
        // structure (headings, lists, links) for the chunker.
        const extracted = extractContent($.html(), url);
        pages.push({
          url,
          title: extracted.title,
          rawText: extracted.markdown,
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
      // Fires AFTER `maxRequestRetries` is exhausted, so each URL appears
      // at most once. We classify the error into our enum and pass it back
      // to `process-run.ts` for persistence into `crawl_run_page`.
      failedRequestHandler({ request, response }, error) {
        const url = request.loadedUrl ?? request.url;
        const httpStatus = response?.statusCode;
        const cls = classifyError(error, httpStatus);
        failed.push({
          url,
          status: cls.status,
          httpStatus: cls.httpStatus,
          errorMessage:
            error instanceof Error ? error.message : String(error),
        });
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

  return { ok: pages, failed };
}
