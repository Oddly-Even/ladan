import { z } from "@/lib/openapi/zod";
import { CrawlScopeSchema, ExcludeUrlPatternsSchema, HttpAuthSchema } from "./crawl-source";

/**
 * Preview is only meaningful for the generic Crawlee-backed paths — it
 * probes seed reachability, robots.txt, sitemap, and runs a tiny sample
 * crawl. None of those apply to specialised crawlers (Open ePlatform
 * fetches one fixed URL and parses), so the input schema deliberately
 * restricts `crawlType` to the generic variants.
 */
const PreviewableCrawlTypeSchema = z.enum(["crawl", "sitemap"]).openapi("PreviewableCrawlType", {
  description:
    "Subset of CrawlType that the preview endpoint supports. Specialised crawlers like `open_eplatform` are not previewable.",
});

export const CrawlSourcePreviewInputSchema = z
  .object({
    url: z.string().url(),
    crawlType: PreviewableCrawlTypeSchema,
    depth: z.number().int().min(0).max(10),
    crawlScope: CrawlScopeSchema.optional(),
    httpAuth: HttpAuthSchema.nullish(),
    excludeUrlPatterns: ExcludeUrlPatternsSchema.optional(),
    maxSampleFetches: z.number().int().min(1).max(200).optional(),
  })
  .openapi("CrawlSourcePreviewInput");

export const SeedProbeSchema = z
  .object({
    reachable: z.boolean(),
    httpStatus: z.number().int().nullable(),
    contentType: z.string().nullable(),
    responseTimeMs: z.number().int().nullable(),
    error: z.string().nullable(),
  })
  .openapi("SeedProbe");

export const SitemapProbeSchema = z
  .object({
    found: z.boolean(),
    locations: z.array(z.string().url()),
    urlCount: z.number().int().openapi({
      description:
        "URLs in the sitemap that match the seed-prefix scope — what we'd actually ingest.",
    }),
    totalUrlsInSitemap: z.number().int().openapi({
      description:
        "Total URLs declared in the discovered sitemap(s), regardless of scope. Lets operators see the proportion of the site they're targeting.",
    }),
    sampleUrls: z.array(z.string().url()),
  })
  .openapi("SitemapProbe");

export const SampleCrawlResultSchema = z
  .object({
    pagesFetched: z.number().int(),
    urlsDiscovered: z.number().int(),
    sampleUrls: z.array(z.string().url()),
    hitCap: z.boolean(),
  })
  .openapi("SampleCrawlResult");

export const RobotsTxtResultSchema = z
  .object({
    found: z.boolean(),
    fetched: z.boolean(),
    allowsSeed: z.boolean(),
    crawlDelaySeconds: z.number().nullable(),
    declaredSitemaps: z.array(z.string()),
  })
  .openapi("RobotsTxtResult");

export const CrawlSourcePreviewSchema = z
  .object({
    method: z.literal("hybrid"),
    seed: SeedProbeSchema,
    robotsTxt: RobotsTxtResultSchema,
    sitemap: SitemapProbeSchema,
    sampleCrawl: SampleCrawlResultSchema,
    warnings: z.array(z.string()),
  })
  .openapi("CrawlSourcePreview");

export type CrawlSourcePreviewInput = z.infer<typeof CrawlSourcePreviewInputSchema>;
export type CrawlSourcePreviewSerialized = z.infer<typeof CrawlSourcePreviewSchema>;
