import { z } from "@/lib/openapi/zod";

export const CrawlTypeSchema = z
  .enum(["crawl", "sitemap", "open_eplatform", "feed", "dcat"])
  .openapi("CrawlType", {
    description:
      "`crawl` follows links from the seed URL using the configured crawl scope. `sitemap` fetches the URL as an XML sitemap and enqueues every listed location. `open_eplatform` is a specialised crawler for Nordic Peak / Open ePlatform municipal e-service portals — it parses one structured record per e-service instead of generic page text. `feed` polls the URL as an RSS/Atom feed and indexes one document per entry; `depth`/`crawlScope` are ignored. `dcat` harvests the URL as a DCAT-AP catalog snapshot or DCAT-AP Feeds (LDES) stream and indexes one document per dataset, downloading distributions as linked files; `depth`/`crawlScope` are ignored.",
  });

export const CrawlScopeSchema = z.enum(["depth_limited", "path_prefix"]).openapi("CrawlScope", {
  description:
    "`depth_limited` follows links up to the configured depth. `path_prefix` follows all discovered same-host links under the seed URL path prefix.",
});

export const HttpAuthSchema = z
  .object({
    user: z.string().min(1),
    password: z.string().min(1),
  })
  .openapi("HttpAuth", {
    description: "HTTP Basic Auth credentials. Stored encrypted at rest (AES-256-GCM).",
  });

/**
 * Cap on one exclude pattern. Shared with `deleteCrawledPage`, which appends
 * machine-built patterns and must not store one the schema would later reject
 * when the operator round-trips the source settings.
 */
export const EXCLUDE_URL_PATTERN_MAX_LENGTH = 200;

export const ExcludeUrlPatternsSchema = z
  .array(z.string().trim().min(1).max(EXCLUDE_URL_PATTERN_MAX_LENGTH))
  .max(500)
  .openapi("ExcludeUrlPatterns", {
    description:
      "Additive URL exclusion globs matched against pathname + search. `*` matches one segment/search fragment; `**` matches anything.",
  });

/**
 * Refresh cadence bounds. Mirrors the service-layer clamp so invalid input
 * is rejected at the API edge with a useful error rather than silently
 * clamped on write.
 */
const REFRESH_INTERVAL_MIN = 5;
const REFRESH_INTERVAL_MAX = 60 * 24 * 30;

const RefreshIntervalSchema = z
  .number()
  .int()
  .min(REFRESH_INTERVAL_MIN)
  .max(REFRESH_INTERVAL_MAX)
  .openapi("RefreshIntervalMinutes", {
    description:
      "How often the sweep re-runs this source, in minutes. Five minutes to thirty days; defaults to 1440 (one day) on insert. Ignored when `autoRefresh` is false.",
  });

const AutoRefreshSchema = z.boolean().openapi("AutoRefresh", {
  description:
    "When true (the default) the refresh sweep re-crawls this source on its `refreshIntervalMinutes` cadence. When false the source is manual — crawled only on demand, and `refreshIntervalMinutes` is ignored.",
});

/** Rate-limit bounds. Mirrors the values the crawl runner accepts. */
const MAX_REQUESTS_PER_MINUTE_MAX = 600;
const REQUEST_DELAY_SECONDS_MAX = 300;

const MaxRequestsPerMinuteSchema = z
  .number()
  .int()
  .min(1)
  .max(MAX_REQUESTS_PER_MINUTE_MAX)
  .openapi("MaxRequestsPerMinute", {
    description:
      "Per-source crawl rate cap, in requests per minute (1–600). Omit or set null to use the deployment default. A robots.txt `Crawl-delay` still applies on top — the effective rate is the lower of the two.",
  });

const RequestDelaySecondsSchema = z
  .number()
  .int()
  .min(0)
  .max(REQUEST_DELAY_SECONDS_MAX)
  .openapi("RequestDelaySeconds", {
    description:
      "Minimum gap between two requests to the same host, in seconds (0–300). Omit or set null for no enforced gap. Use for sites that lock out aggressive clients.",
  });

export const CrawlSourceCreateSchema = z
  .object({
    url: z.string().url(),
    crawlType: CrawlTypeSchema,
    /** Optional friendly source name (e.g. from a feed template). Falls back to the URL. */
    name: z.string().min(1).max(200).optional(),
    // Irrelevant for feed sources; defaults to 0 so feed callers can omit it.
    depth: z.number().int().min(0).max(10).default(0),
    crawlScope: CrawlScopeSchema.optional(),
    refreshIntervalMinutes: RefreshIntervalSchema.optional(),
    autoRefresh: AutoRefreshSchema.optional(),
    httpAuth: HttpAuthSchema.nullish(),
    indexLinkedFiles: z.boolean().optional(),
    indexLinkedDatasets: z.boolean().optional(),
    excludeUrlPatterns: ExcludeUrlPatternsSchema.optional(),
    maxRequestsPerMinute: MaxRequestsPerMinuteSchema.nullish(),
    requestDelaySeconds: RequestDelaySecondsSchema.nullish(),
  })
  .openapi("CrawlSourceCreate");

export const CrawlSourcePublicSchema = z
  .object({
    id: z.uuid(),
    url: z.string().url(),
    crawlType: CrawlTypeSchema,
    depth: z.number().int(),
    crawlScope: CrawlScopeSchema,
    refreshIntervalMinutes: z.number().int(),
    autoRefresh: z.boolean(),
    httpAuthUser: z.string().nullable(),
    indexLinkedFiles: z.boolean(),
    indexLinkedDatasets: z.boolean(),
    excludeUrlPatterns: ExcludeUrlPatternsSchema,
    maxRequestsPerMinute: z.number().int().nullable(),
    requestDelaySeconds: z.number().int().nullable(),
    createdAt: z.iso.datetime(),
  })
  .openapi("CrawlSourcePublic");

/**
 * Patch shape for editing an existing CrawlSource. Every field is optional;
 * absent fields leave the existing value alone. `httpAuth: null` explicitly
 * clears the stored basic-auth credentials; `httpAuth: undefined` keeps them.
 */
export const CrawlSourceUpdateSchema = z
  .object({
    url: z.string().url().optional(),
    crawlType: CrawlTypeSchema.optional(),
    depth: z.number().int().min(0).max(10).optional(),
    crawlScope: CrawlScopeSchema.optional(),
    refreshIntervalMinutes: RefreshIntervalSchema.optional(),
    autoRefresh: AutoRefreshSchema.optional(),
    httpAuth: HttpAuthSchema.nullish(),
    indexLinkedFiles: z.boolean().optional(),
    indexLinkedDatasets: z.boolean().optional(),
    excludeUrlPatterns: ExcludeUrlPatternsSchema.optional(),
    maxRequestsPerMinute: MaxRequestsPerMinuteSchema.nullish(),
    requestDelaySeconds: RequestDelaySecondsSchema.nullish(),
  })
  .openapi("CrawlSourceUpdate");

/**
 * Delete one indexed page from a crawl source — the right-to-erasure path for
 * crawled content. By default the page's URL is appended to the source's
 * exclude patterns so the next crawl run does not re-ingest it.
 */
export const CrawlPageDeleteSchema = z
  .object({
    sourceId: z.uuid().describe("Crawl source id."),
    url: z
      .string()
      .min(1)
      .describe("The page's URL exactly as indexed (`source_document.external_id`)."),
    excludeFromFutureCrawls: z
      .boolean()
      .default(true)
      .describe(
        "Append the URL to the source's exclude patterns so re-crawls skip it. Ignored for feed sources (entries re-appear while they remain in the feed).",
      ),
  })
  .openapi("CrawlPageDelete");

/**
 * Create a sub-scope: link an existing crawl to a collection for a narrower
 * URL prefix, reusing the parent's already-fetched pages instead of crawling
 * again. `pathPrefix` must be the parent's URL or a descendant of it.
 */
export const SubScopeCreateSchema = z
  .object({
    parentCrawlSourceId: z.uuid(),
    pathPrefix: z.string().url(),
  })
  .openapi("SubScopeCreate");

/**
 * Link an existing crawl source to a collection as a whole-site member,
 * reusing whatever it has already indexed. Identifies the source by id — the
 * operator picked it from a list rather than typing a URL.
 */
export const LinkExistingSourceSchema = z
  .object({
    crawlSourceId: z.uuid(),
  })
  .openapi("LinkExistingSource");

export type CrawlSourceCreate = z.infer<typeof CrawlSourceCreateSchema>;
export type CrawlPageDelete = z.infer<typeof CrawlPageDeleteSchema>;
export type LinkExistingSource = z.infer<typeof LinkExistingSourceSchema>;
export type CrawlSourceUpdate = z.infer<typeof CrawlSourceUpdateSchema>;
export type CrawlSourcePublicSerialized = z.infer<typeof CrawlSourcePublicSchema>;
export type SubScopeCreate = z.infer<typeof SubScopeCreateSchema>;
