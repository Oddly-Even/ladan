import { z } from "@/lib/openapi/zod";

export const CrawlTypeSchema = z.enum(["crawl", "sitemap", "open_eplatform"]).openapi("CrawlType", {
  description:
    "`crawl` follows links from the seed URL using the configured crawl scope. `sitemap` fetches the URL as an XML sitemap and enqueues every listed location. `open_eplatform` is a specialised crawler for Nordic Peak / Open ePlatform municipal e-service portals — it parses one structured record per e-service instead of generic page text.",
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

export const ExcludeUrlPatternsSchema = z
  .array(z.string().trim().min(1).max(200))
  .max(50)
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
      "How often the sweep re-runs this source, in minutes. Five minutes to thirty days; defaults to 1440 (one day) on insert.",
  });

export const CrawlSourceCreateSchema = z
  .object({
    url: z.string().url(),
    crawlType: CrawlTypeSchema,
    depth: z.number().int().min(0).max(10),
    crawlScope: CrawlScopeSchema.optional(),
    refreshIntervalMinutes: RefreshIntervalSchema.optional(),
    httpAuth: HttpAuthSchema.nullish(),
    indexLinkedFiles: z.boolean().optional(),
    excludeUrlPatterns: ExcludeUrlPatternsSchema.optional(),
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
    httpAuthUser: z.string().nullable(),
    indexLinkedFiles: z.boolean(),
    excludeUrlPatterns: ExcludeUrlPatternsSchema,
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
    httpAuth: HttpAuthSchema.nullish(),
    indexLinkedFiles: z.boolean().optional(),
    excludeUrlPatterns: ExcludeUrlPatternsSchema.optional(),
  })
  .openapi("CrawlSourceUpdate");

export type CrawlSourceCreate = z.infer<typeof CrawlSourceCreateSchema>;
export type CrawlSourceUpdate = z.infer<typeof CrawlSourceUpdateSchema>;
export type CrawlSourcePublicSerialized = z.infer<typeof CrawlSourcePublicSchema>;
