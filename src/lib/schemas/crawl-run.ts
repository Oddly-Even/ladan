import { z } from "@/lib/openapi/zod";

export const CrawlRunStatusSchema = z
  .enum(["queued", "running", "completed", "failed", "cancelled"])
  .openapi("CrawlRunStatus");

export const CrawlRunPublicSchema = z
  .object({
    id: z.uuid(),
    crawlSourceId: z.uuid(),
    status: CrawlRunStatusSchema,
    pagesCount: z.number().int(),
    skippedByRobots: z.number().int(),
    startedAt: z.iso.datetime().nullable(),
    finishedAt: z.iso.datetime().nullable(),
    terminationReason: z.string().nullable(),
    error: z.string().nullable(),
    createdAt: z.iso.datetime(),
  })
  .openapi("CrawlRunPublic");

export type CrawlRunPublicSerialized = z.infer<typeof CrawlRunPublicSchema>;
