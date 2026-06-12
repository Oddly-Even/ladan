/**
 * Crawled linked datasets (`index_linked_datasets`) end-to-end:
 *
 *   1. Toggle OFF: a discovered tabular link is counted as `datasets_skipped`
 *      on the run (the operator nudge) and nothing is ingested.
 *   2. Toggle ON: the link is enqueued as a dataset upsert; `processCrawlFile`
 *      downloads the CSV and lands a collection-owned `uploaded_file` keyed by
 *      `(dataSourceId, externalId = fileUrl)` with `linkedFromUrl`; tabular
 *      ingest fills the metadata, zero chunks.
 *   3. Re-crawl with identical bytes → content-hash no-op (same row id).
 *   4. Orphan sweep: the linking page is re-crawled without the link → the
 *      dataset file is deleted. A page NOT touched by the run leaves its
 *      datasets alone.
 *   5. An unchanged (304) page re-marks its datasets as discovered, so they
 *      are not orphaned.
 *   6. Unlinking the source from the collection deletes its dataset files.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import type { CrawlPage } from "@oddly-even/kravla";

import { db } from "@/lib/db/client";
import { chunk, crawlRun, uploadedFile } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import {
  createCrawlSourceForCollection,
  unlinkSourceFromCollection,
} from "@/lib/sources/crawl-sources";
import { enqueueRunOrThrow } from "@/lib/sources/crawl-runs";
import { processCrawlRun, type ProcessRunDeps } from "@/lib/indexer/process-run";
import { processCrawlFile } from "@/lib/indexer/process-crawl-file";
import { processFileIngest } from "@/lib/files/process-file-ingest";
import { fileIngestQueue, type CrawlFileJobData } from "@/lib/queue/file-ingest-queue";
import { closeQueueConnections, crawlQueue } from "@/lib/queue/queues";
import { deterministicEmbedder } from "../helpers/deterministic-embedder";

const DIM = 1536;
const PAGE_URL = "http://datasets.example.test/statistik";
const CSV_URL = "http://datasets.example.test/files/nyckeltal.csv";
const CSV_BODY = "kommun,year,value\nAle,2024,42\nAle,2023,40\n";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE collection, embedding_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk, uploaded_file RESTART IDENTITY CASCADE`,
  );
  const schedulers = await crawlQueue().getJobSchedulers();
  for (const s of schedulers) {
    await crawlQueue().removeJobScheduler(s.key);
  }
  await fileIngestQueue().drain();
});

function page(withCsvLink: boolean): CrawlPage {
  return {
    url: PAGE_URL,
    title: "Statistik",
    rawText: "Kommunens nyckeltal publiceras varje år.",
    etag: null,
    lastModified: null,
    publishedAt: null,
    modifiedAt: null,
    dateSources: null,
    fetchedAt: new Date().toISOString(),
    fileLinks: withCsvLink
      ? [{ url: CSV_URL, anchorText: "Nyckeltal (CSV)", mimeType: "text/csv" }]
      : [],
  };
}

async function setup(indexLinkedDatasets: boolean) {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "ds-cred",
    apiKey: "sk-test-crawl-ds-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "ds-model",
    providerCredentialId: cred.id,
    modelName: "fake-embed-1536",
    dim: DIM,
  });
  const col = await createCollection({
    slug: "crawl-ds",
    name: "Crawl datasets",
    embeddingModelId: model.id,
  });
  const { source } = await createCrawlSourceForCollection(col.slug, {
    url: PAGE_URL,
    crawlType: "crawl",
    depth: 1,
    indexLinkedDatasets,
  });
  return { col, source };
}

type Emit = (input: Parameters<NonNullable<ProcessRunDeps["runCrawl"]>>[0]) => Promise<void>;

async function runWith(sourceId: string, emit: Emit): Promise<string> {
  const run = await enqueueRunOrThrow(sourceId);
  await processCrawlRun(run.id, {
    embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
    runCrawl: async (input) => {
      await emit(input);
      return {
        okCount: 1,
        unchangedCount: 0,
        failedCount: 0,
        skippedCount: 0,
        skippedByContentType: 0,
        robots: null,
      };
    },
  });
  return run.id;
}

/** Pull the enqueued crawl-file job's payload off the queue (worker not running here). */
async function dequeuedJobData(runId: string): Promise<CrawlFileJobData> {
  const jobId = `crawl-file-${runId}-${encodeURIComponent(CSV_URL)}`;
  const job = await fileIngestQueue().getJob(jobId);
  expect(job?.data.crawlFile).toBeTruthy();
  await job!.remove();
  return job!.data.crawlFile!;
}

const csvFetch = (body = CSV_BODY) =>
  async function fetchOverride(): Promise<Response> {
    return new Response(body, { status: 200, headers: { "content-type": "text/csv" } });
  };

async function datasetRows() {
  return db.select().from(uploadedFile).where(eq(uploadedFile.externalId, CSV_URL));
}

describe("crawled linked datasets", () => {
  it("toggle off: counts the discovered tabular link as skipped, ingests nothing", async () => {
    const { source } = await setup(false);
    const runId = await runWith(source.id, async (input) => {
      await input.onPage?.(page(true));
    });

    const [run] = await db.select().from(crawlRun).where(eq(crawlRun.id, runId));
    expect(run?.status).toBe("completed");
    expect(run?.datasetsSkipped).toBe(1);
    expect(run?.datasetsEnqueued).toBe(0);
    expect(await datasetRows()).toEqual([]);
  });

  it("toggle on: upserts the CSV as a collection dataset with linkedFromUrl, no chunks", async () => {
    const { source } = await setup(true);
    const runId = await runWith(source.id, async (input) => {
      await input.onPage?.(page(true));
    });

    const [run] = await db.select().from(crawlRun).where(eq(crawlRun.id, runId));
    expect(run?.datasetsEnqueued).toBe(1);
    expect(run?.datasetsSkipped).toBe(0);

    const jobData = await dequeuedJobData(runId);
    await processCrawlFile(jobData, { fetchOverride: csvFetch() });

    const rows = await datasetRows();
    expect(rows.length).toBe(1);
    expect(rows[0]!.linkedFromUrl).toBe(PAGE_URL);
    expect(rows[0]!.collectionId).not.toBeNull();

    await processFileIngest(rows[0]!.id);
    const [ready] = await datasetRows();
    expect(ready!.status).toBe("ready");
    expect(ready!.tabularMetadata?.sheets[0]?.rowCount).toBe(2);
    const chunks = await db.select().from(chunk).where(eq(chunk.uploadedFileId, ready!.id));
    expect(chunks.length).toBe(0);
  });

  it("re-crawl with identical bytes is a content-hash no-op", async () => {
    const { source } = await setup(true);
    const run1 = await runWith(source.id, async (input) => {
      await input.onPage?.(page(true));
    });
    await processCrawlFile(await dequeuedJobData(run1), { fetchOverride: csvFetch() });
    const [first] = await datasetRows();

    const run2 = await runWith(source.id, async (input) => {
      await input.onPage?.(page(true));
    });
    await processCrawlFile(await dequeuedJobData(run2), { fetchOverride: csvFetch() });

    const rows = await datasetRows();
    expect(rows.length).toBe(1);
    expect(rows[0]!.id).toBe(first!.id);
  });

  it("orphan sweep: linking page re-crawled without the link deletes the dataset", async () => {
    const { source } = await setup(true);
    const run1 = await runWith(source.id, async (input) => {
      await input.onPage?.(page(true));
    });
    await processCrawlFile(await dequeuedJobData(run1), { fetchOverride: csvFetch() });
    expect((await datasetRows()).length).toBe(1);

    // The page is re-crawled and no longer links the CSV.
    await runWith(source.id, async (input) => {
      await input.onPage?.(page(false));
    });
    expect(await datasetRows()).toEqual([]);
  });

  it("a run that does not touch the linking page leaves the dataset alone", async () => {
    const { source } = await setup(true);
    const run1 = await runWith(source.id, async (input) => {
      await input.onPage?.(page(true));
    });
    await processCrawlFile(await dequeuedJobData(run1), { fetchOverride: csvFetch() });

    // Second run touches a DIFFERENT page only — the dataset's linking page
    // was not seen this run, so the sweep must not orphan it.
    await runWith(source.id, async (input) => {
      await input.onPage?.({ ...page(false), url: `${PAGE_URL}/annan-sida` });
    });
    expect((await datasetRows()).length).toBe(1);
  });

  it("an unchanged (304) page re-marks its datasets so they survive the sweep", async () => {
    const { source } = await setup(true);
    const run1 = await runWith(source.id, async (input) => {
      await input.onPage?.(page(true));
    });
    await processCrawlFile(await dequeuedJobData(run1), { fetchOverride: csvFetch() });

    const run2 = await runWith(source.id, async (input) => {
      await input.onUnchanged?.({ url: PAGE_URL });
    });
    const rows = await datasetRows();
    expect(rows.length).toBe(1);
    // The unchanged path re-enqueues the upsert (content hash gates a no-op).
    const requeued = await fileIngestQueue().getJob(
      `crawl-file-${run2}-${encodeURIComponent(CSV_URL)}`,
    );
    expect(requeued).toBeTruthy();
    await requeued!.remove();
  });

  it("unlinking the source from the collection deletes its dataset files", async () => {
    const { col, source } = await setup(true);
    const run1 = await runWith(source.id, async (input) => {
      await input.onPage?.(page(true));
    });
    await processCrawlFile(await dequeuedJobData(run1), { fetchOverride: csvFetch() });
    expect((await datasetRows()).length).toBe(1);

    const result = await unlinkSourceFromCollection(col.slug, source.id);
    expect(result.kind).toBe("unlinked-and-deleted");
    expect(await datasetRows()).toEqual([]);
  });
});
