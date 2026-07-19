/**
 * Import commands — bulk-create crawl sources from a parsed URL set (CSV /
 * pasted list). Shared controller for the web action; a thin batch layer over
 * the existing audited create paths.
 *
 * Two modes, by whether a target collection is given:
 *  - collection set → `createCrawlSourceForCollection` (links + reconcile), and
 *    optionally a first run per created source.
 *  - no collection  → `createOrphanCrawlSource` (staged unlinked in the
 *    registry, inert until linked; no crawl is possible without a collection).
 *
 * Every imported source lands as a plain manual crawl (`crawlType: "crawl"`,
 * `autoRefresh: false`); the operator sets the real mode (sitemap vs crawl,
 * cadence, recurring) afterward on the source. One batch
 * `admin.crawl_source.import` audit entry covers the whole import; each enqueued
 * run still records its own `crawl.run.start`. A single bad row is reported in
 * `results` and never aborts the batch.
 */
import { withAudit } from "@/lib/audit/audited";
import type { AuthzContext } from "@/lib/auth/authz-context";
import { assertSourceTypeEnabled } from "@/lib/instance-settings/source-types";
import type { ImportCrawlSourcesInput } from "@/lib/schemas/import-source";
import {
  createCrawlSourceForCollection,
  createOrphanCrawlSource,
  type CreateCrawlSourceInput,
} from "@/lib/sources/crawl-sources";
import { enqueueRun } from "@/lib/sources/crawl-runs";
import { actorFields } from "./audit";

export type ImportRowOutcome = {
  url: string;
  status: "created" | "reused" | "failed";
  /** Present only when `status === "failed"`. */
  error?: string;
};

export type ImportCrawlSourcesResult = {
  created: number;
  reused: number;
  failed: number;
  /** Runs enqueued when `startCrawlNow` is set (collection imports only). */
  startedRuns: number;
  results: ImportRowOutcome[];
};

export async function importCrawlSourcesCommand(
  authz: AuthzContext,
  /** Target collection slug, or null to stage the sources unlinked. */
  collectionSlug: string | null,
  input: ImportCrawlSourcesInput,
): Promise<ImportCrawlSourcesResult> {
  authz.require("update", "Source");
  await assertSourceTypeEnabled("web");
  // A first crawl is only meaningful for a collection import — an orphan source
  // has no embedding model to embed against.
  const startCrawlNow = input.startCrawlNow && collectionSlug !== null;
  return withAudit(
    {
      action: "admin.crawl_source.import",
      ...actorFields(authz),
      targetType: "crawl_source",
      params: {
        collectionSlug,
        count: input.rows.length,
        startCrawlNow,
      },
    },
    async () => {
      const result: ImportCrawlSourcesResult = {
        created: 0,
        reused: 0,
        failed: 0,
        startedRuns: 0,
        results: [],
      };

      for (const row of input.rows) {
        try {
          // Defaults only — the operator refines mode/cadence post-import.
          const create: CreateCrawlSourceInput = {
            url: row.url,
            crawlType: "crawl",
            name: row.name,
            depth: 0,
            autoRefresh: false,
          };
          // Skip the per-row redirect probe — a live fetch per URL would make a
          // bulk import take minutes. Sources store the URL as given; redirects
          // resolve when the operator configures + crawls each one.
          const { source, reused } = collectionSlug
            ? await createCrawlSourceForCollection(collectionSlug, create, { canonicalize: false })
            : await createOrphanCrawlSource(create, { canonicalize: false });
          if (reused) {
            result.reused += 1;
            result.results.push({ url: row.url, status: "reused" });
          } else {
            result.created += 1;
            result.results.push({ url: row.url, status: "created" });
            if (startCrawlNow) {
              const run = await enqueueRun(source.id);
              if (run) result.startedRuns += 1;
            }
          }
        } catch (err) {
          result.failed += 1;
          result.results.push({
            url: row.url,
            status: "failed",
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      return result;
    },
  );
}
