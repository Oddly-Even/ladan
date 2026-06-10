import type { CrawlerRuntimeOptions } from "@oddly-even/kravla";
import { loadConfig } from "@/lib/config";
import { logger } from "@/lib/logger";

/**
 * Shared injection options for every `@oddly-even/kravla` entry point.
 * The `userAgent` token MUST stay `"ladan"`: robots.txt rules on already-crawled
 * hosts target that token, and the package default changed to `"kravla"` at
 * extraction — omitting this silently changes robots matching.
 */
export const CRAWLER_USER_AGENT = "ladan";

export function crawlerRuntime(): Required<CrawlerRuntimeOptions> {
  return {
    logger: logger.child({ module: "kravla" }),
    userAgent: CRAWLER_USER_AGENT,
  };
}

/**
 * The four crawl-tuning knobs, kept as Ladan env vars (`docs/configuration.md`)
 * and forwarded into `runCrawl`/`previewCrawlSource` per call — the library no
 * longer reads any config itself.
 */
export function crawlerKnobs() {
  const config = loadConfig();
  return {
    pageConcurrency: config.CRAWL_PAGE_CONCURRENCY,
    memoryMbytes: config.CRAWLEE_MEMORY_MBYTES,
    requestHandlerTimeoutSecs: config.CRAWL_REQUEST_HANDLER_TIMEOUT_SECS,
    maxHtmlBytes: config.CRAWL_MAX_HTML_BYTES,
  };
}
