import { z } from "@/lib/openapi/zod";

export const CrawlTypeSchema = z.enum(["crawl", "sitemap"]).openapi("CrawlType", {
  description:
    "`crawl` follows links from the seed URL (depth-limited). `sitemap` fetches the URL as an XML sitemap and enqueues every listed location.",
});

/**
 * Minimum 5 minutes guards against accidentally hammering a site or our own
 * worker; max 1 year covers "once a year" archival sources. `null` is
 * "manual-only" — no repeating schedule, runs only when the operator hits
 * POST .../runs.
 */
export const UpdateIntervalMinutesSchema = z
  .number()
  .int()
  .min(5)
  .max(525_600)
  .nullable()
  .openapi("UpdateIntervalMinutes", {
    description:
      "How often the source is automatically re-crawled, in minutes. `null` disables auto-update — runs only happen when an operator triggers them manually.",
  });

export const HttpAuthSchema = z
  .object({
    user: z.string().min(1),
    password: z.string().min(1),
  })
  .openapi("HttpAuth", {
    description: "HTTP Basic Auth credentials. Stored encrypted at rest (AES-256-GCM).",
  });

export const CrawlSourceCreateSchema = z
  .object({
    url: z.string().url(),
    crawlType: CrawlTypeSchema,
    depth: z.number().int().min(0).max(10),
    updateIntervalMinutes: UpdateIntervalMinutesSchema,
    httpAuth: HttpAuthSchema.nullish(),
  })
  .openapi("CrawlSourceCreate");

export const CrawlSourcePublicSchema = z
  .object({
    id: z.uuid(),
    url: z.string().url(),
    crawlType: CrawlTypeSchema,
    depth: z.number().int(),
    updateIntervalMinutes: z.number().int().nullable(),
    httpAuthUser: z.string().nullable(),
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
    updateIntervalMinutes: UpdateIntervalMinutesSchema.optional(),
    httpAuth: HttpAuthSchema.nullish(),
  })
  .openapi("CrawlSourceUpdate");

export type CrawlSourceCreate = z.infer<typeof CrawlSourceCreateSchema>;
export type CrawlSourceUpdate = z.infer<typeof CrawlSourceUpdateSchema>;
export type CrawlSourcePublicSerialized = z.infer<typeof CrawlSourcePublicSchema>;
