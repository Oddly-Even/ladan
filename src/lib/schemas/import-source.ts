/**
 * Input shape for the bulk crawl-source import (CSV / pasted list). The import
 * is deliberately **URL-only**: deriving crawl type, depth, or cadence from a
 * CSV is unreliable (sitemap-vs-crawl needs a live probe), so every imported
 * source lands as a plain manual crawl and the operator sets the real mode
 * afterward on the source itself.
 *
 * The target collection is optional. With none, rows are staged as unlinked
 * (orphan) sources in the registry and linked to knowledge spaces later — the
 * common case, since a real import rarely belongs in one collection.
 *
 * Only a `url` column is required; an optional `name` is honoured. Every other
 * column in an export (base host, ids, timestamps, status, failure counters) is
 * dropped on the client before posting.
 */
import { z } from "@/lib/openapi/zod";

export const ImportCrawlRowSchema = z.object({
  url: z.string().url(),
  /** Friendly source name; falls back to the URL when omitted. */
  name: z.string().min(1).max(200).optional(),
});

export const ImportCrawlSourcesShape = {
  rows: z.array(ImportCrawlRowSchema).min(1).max(5000),
  /**
   * When true (and a collection is selected), enqueue a first crawl run for
   * every newly created source. Ignored for an orphan import — an unlinked
   * source has no collection to resolve an embedding model, so it can't crawl
   * until it's linked.
   */
  startCrawlNow: z.boolean().default(false),
};

export const ImportCrawlSourcesSchema = z.object(ImportCrawlSourcesShape);

export type ImportCrawlRow = z.infer<typeof ImportCrawlRowSchema>;
export type ImportCrawlSourcesInput = z.infer<typeof ImportCrawlSourcesSchema>;
