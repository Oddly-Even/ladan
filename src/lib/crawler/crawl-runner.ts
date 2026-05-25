/**
 * Thin wrapper around Crawlee `CheerioCrawler` for Phase 1.
 *
 * - HTTP only (no headless browser).
 * - Respects robots.txt.
 * - Same-hostname depth-limited link enqueuing.
 * - Optional HTTP basic-auth via a pre-navigation hook.
 * - Optional conditional-GET via `cacheHints` — when supplied, each request
 *   carries `If-None-Match` / `If-Modified-Since` from a prior response.
 *   A 304 reply lands the URL in `unchanged` instead of `ok`, saving the
 *   parse/chunk/embed pipeline downstream.
 * - Crawlee's persistent storage is disabled per call (we don't need
 *   resumable runs at this stage; the BullMQ retry config covers job-level
 *   resumption).
 *
 * Returns three outcome buckets:
 *   - `ok`        — fetched, parsed, content returned. Includes any
 *                   `etag`/`lastModified` from the response so the caller
 *                   can persist them for the next refresh.
 *   - `unchanged` — server replied 304. Caller should bump `fetched_at` only.
 *   - `failed`    — terminal failure (AFTER retries exhausted).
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
import { extractFileLinks, type FileLink } from "./file-links";

export type CrawlPage = {
  url: string;
  title: string | null;
  rawText: string;
  /** Response `ETag` header, if any. Persisted for the next refresh's `If-None-Match`. */
  etag: string | null;
  /** Response `Last-Modified` header, if any. Persisted verbatim for `If-Modified-Since`. */
  lastModified: string | null;
  fileLinks: FileLink[];
};

/**
 * Per-URL "server said unchanged" outcome. The body was never downloaded;
 * the caller just bumps `page.fetched_at` and skips re-chunking/embedding.
 */
export type UnchangedUrl = {
  url: string;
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
  unchanged: UnchangedUrl[];
  failed: FailedUrl[];
};

export type CacheHint = {
  etag: string | null;
  lastModified: string | null;
};

export type CrawlRunnerInput = {
  seedUrl: string;
  crawlType: "crawl" | "sitemap";
  depth: number;
  httpAuth?: { user: string; password: string } | null;
  maxRequestsPerCrawl?: number;
  /**
   * Conditional-GET hints keyed by URL. When set, the preNavigationHook
   * sends `If-None-Match` / `If-Modified-Since` for matching URLs. Caller
   * passes `undefined` (or an empty map) to skip cache hints entirely
   * (e.g. for a manual `force: true` run).
   */
  cacheHints?: Map<string, CacheHint>;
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
  const unchanged: UnchangedUrl[] = [];
  const failed: FailedUrl[] = [];

  // Isolated per-call storage so concurrent runs (or test re-runs) don't
  // share Crawlee's request-queue/dataset state.
  const storageDir = mkdtempSync(join(tmpdir(), "crawlee-"));
  const config = new Configuration({
    persistStorage: false,
    storageClientOptions: { localDataDirectory: storageDir },
  });

  const basicAuthHeader = input.httpAuth
    ? "Basic " + Buffer.from(`${input.httpAuth.user}:${input.httpAuth.password}`).toString("base64")
    : null;

  const cacheHints = input.cacheHints;

  const crawler = new CheerioCrawler(
    {
      maxConcurrency: 2,
      maxRequestRetries: 3,
      requestHandlerTimeoutSecs: 30,
      respectRobotsTxtFile: true,
      maxRequestsPerCrawl: input.maxRequestsPerCrawl ?? 200,
      // Treat 304 as success so it reaches the requestHandler (default
      // Got behavior throws on non-2xx). Crawlee passes this through.
      additionalMimeTypes: undefined,
      preNavigationHooks: [
        // Disable HTTP/2 — `got` + `http2-wrapper` has a strict origin-vs-server
        // check that rejects responses where the server's `:authority` includes
        // an explicit `:443` and the request URL didn't (some CDN/origin combos
        // do this, e.g. `oddlyeven.se`). Falling back to HTTP/1.1 sidesteps
        // the bug; perf cost is irrelevant for polite crawls.
        async (_ctx, gotOptions) => {
          (gotOptions as { http2?: boolean }).http2 = false;
        },
        // Conditional-GET headers — sent only when a hint exists for the URL.
        async ({ request }: { request: { url: string; headers?: Record<string, string> } }) => {
          if (!cacheHints) return;
          const hint = cacheHints.get(request.url);
          if (!hint) return;
          const headers = { ...(request.headers ?? {}) };
          if (hint.etag) headers["If-None-Match"] = hint.etag;
          if (hint.lastModified) headers["If-Modified-Since"] = hint.lastModified;
          request.headers = headers;
        },
        ...(basicAuthHeader
          ? [
              async ({ request }: { request: { headers?: Record<string, string> } }) => {
                request.headers = { ...(request.headers ?? {}), Authorization: basicAuthHeader };
              },
            ]
          : []),
      ],
      async requestHandler({ $, request, response, enqueueLinks }) {
        const url = request.loadedUrl ?? request.url;

        // 304 short-circuit: server says nothing changed since our last
        // ETag / Last-Modified. Caller bumps fetched_at and skips re-embed.
        if (response?.statusCode === 304) {
          unchanged.push({ url });
          return;
        }

        // Markdown via Readability+Turndown (with cheerio noise-strip fallback).
        // Stops `<script>` contents from polluting chunks and preserves
        // structure (headings, lists, links) for the chunker.
        const extracted = extractContent($.html(), url);
        const responseHeaders = (response?.headers ?? {}) as Record<string, string | undefined>;
        pages.push({
          url,
          title: extracted.title,
          rawText: extracted.markdown,
          etag: responseHeaders.etag ?? null,
          lastModified: responseHeaders["last-modified"] ?? null,
          fileLinks: extractFileLinks($, url, input.seedUrl),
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
          errorMessage: error instanceof Error ? error.message : String(error),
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

  return { ok: pages, unchanged, failed };
}
