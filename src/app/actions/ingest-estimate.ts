"use server";

import { z } from "zod";
import { requireCan } from "@/lib/auth/authz";
import {
  estimateCrawlIngest,
  estimateFileIngest,
  type FileIngestEstimate,
  type IngestEstimate,
} from "@/lib/usage/ingest-estimate";

/**
 * Read-only pre-ingest cost estimates for the source-creation surfaces (crawl
 * dialog + file-upload step). Pure reads over the usage ledger and model
 * pricing — no rows created, no audit entry needed. The REST preview route
 * stays collection-independent by design; pricing needs the target
 * collection's embedding models, so the estimate lives here instead.
 */

const CrawlEstimateSchema = z.object({
  pages: z.number().int().min(0).max(1_000_000),
  collectionSlug: z.string().min(1).nullish(),
});

export async function estimateCrawlIngestAction(input: unknown): Promise<IngestEstimate> {
  await requireCan("update", "Source");
  const parsed = CrawlEstimateSchema.parse(input);
  return estimateCrawlIngest({ pages: parsed.pages, collectionSlug: parsed.collectionSlug });
}

const FileEstimateSchema = z.object({
  collectionSlug: z.string().min(1).nullish(),
  files: z
    .array(
      z.object({
        mime: z.string().min(1).max(200),
        sizeBytes: z.number().int().min(0),
      }),
    )
    .min(1)
    .max(500),
});

export async function estimateFileIngestAction(input: unknown): Promise<FileIngestEstimate> {
  await requireCan("update", "Source");
  const parsed = FileEstimateSchema.parse(input);
  return estimateFileIngest(parsed.files, parsed.collectionSlug);
}
