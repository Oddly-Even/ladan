/**
 * Dataset-pull pipeline end-to-end (Kolada HTTP stubbed via `fetch`):
 *
 *   1. Create a dataset source → `processDatasetPull` lands one CSV per KPI
 *      group as collection-owned `uploaded_file` rows; tabular ingest fills
 *      `tabular_metadata`, zero chunks; `next_refresh_at` bumped to the future.
 *   2. Re-pull with identical upstream data → content-hash no-op (same row id,
 *      no new ingest).
 *   3. Re-pull with changed data → replace in place (new row, old gone).
 *   4. The refresh sweep enqueues due, unpaused dataset sources (and skips
 *      paused ones).
 *   5. A failing upstream still bumps `next_refresh_at` and records an error
 *      audit row.
 *   6. `deleteDatasetSource` removes the rows and their files.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { auditLog, chunk, dataSource, uploadedFile } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import {
  createDatasetSourceForCollection,
  deleteDatasetSource,
} from "@/lib/data-sources/data-sources";
import { processDatasetPull } from "@/lib/data-sources/process-dataset-pull";
import { processFileIngest } from "@/lib/files/process-file-ingest";
import { runRefreshSweep } from "@/lib/queue/refresh-sweep";
import { fileIngestQueue } from "@/lib/queue/file-ingest-queue";
import { closeQueueConnections } from "@/lib/queue/queues";

const DIM = 1536;
const BASE = "https://api.kolada.se/v3";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE collection, embedding_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk, uploaded_file, audit_log RESTART IDENTITY CASCADE`,
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const GROUPS = {
  values: [
    {
      id: "G1",
      title: "Befolkning",
      members: [{ member_id: "N01", member_title: "Folkmängd" }],
    },
  ],
  next_url: null,
};
const MUNIS = {
  values: [{ id: "1440", title: "Ale", type: "K" }],
  next_url: null,
};
const dataWithValue = (value: number) => ({
  values: [
    {
      kpi: "N01",
      period: 2024,
      municipality: "1440",
      values: [{ gender: "T", value, isdeleted: false }],
    },
  ],
  next_url: null,
});

function stubKolada(opts: { value?: number; fail?: boolean } = {}) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL) => {
      const href = String(url);
      if (opts.fail) return new Response("boom", { status: 503 });
      if (href.startsWith(`${BASE}/kpi_groups`)) return Response.json(GROUPS);
      if (href.startsWith(`${BASE}/municipality`)) return Response.json(MUNIS);
      if (href.startsWith(`${BASE}/data/kpi/`))
        return Response.json(dataWithValue(opts.value ?? 1));
      return new Response("not found", { status: 404 });
    }),
  );
}

async function fixtures(slug: string) {
  const cred = await createProviderCredential({
    kind: "openai",
    label: `${slug}-cred`,
    apiKey: `sk-test-${slug}-XXXX`,
  });
  const model = await createEmbeddingModel({
    name: `${slug}-model`,
    providerCredentialId: cred.id,
    modelName: "fake-embed-1536",
    dim: DIM,
  });
  await createCollection({ slug, name: slug, embeddingModelId: model.id });
  return createDatasetSourceForCollection(slug, {
    name: "Kolada KPIs",
    config: {
      provider: "kolada",
      catalogEntryId: "kolada-kpi",
      municipalityCodes: ["1440"],
      kpiGroupIds: ["G1"],
      refreshIntervalMinutes: 24 * 60,
    },
  });
}

async function filesFor(dataSourceId: string) {
  return db.select().from(uploadedFile).where(eq(uploadedFile.dataSourceId, dataSourceId));
}

describe("dataset pull pipeline", () => {
  it("lands one tabular file per KPI group, no chunks, future next_refresh_at", async () => {
    const source = await fixtures("ds-pull");
    stubKolada({ value: 100 });

    const result = await processDatasetPull(source.id);
    expect(result).toEqual({ files: 1, accepted: 1, unchanged: 0 });

    const files = await filesFor(source.id);
    expect(files.length).toBe(1);
    expect(files[0]!.externalId).toBe("kolada:G1");
    expect(files[0]!.mimeType).toBe("text/csv");

    // Run the (queued) ingest synchronously — the worker isn't running here.
    await processFileIngest(files[0]!.id);
    const [ready] = await filesFor(source.id);
    expect(ready!.status).toBe("ready");
    expect(ready!.tabularMetadata?.kind).toBe("csv");
    expect(ready!.tabularMetadata?.sheets[0]?.rowCount).toBe(1);
    const chunks = await db.select().from(chunk).where(eq(chunk.uploadedFileId, ready!.id));
    expect(chunks.length).toBe(0);

    const [row] = await db.select().from(dataSource).where(eq(dataSource.id, source.id));
    expect(row!.nextRefreshAt!.getTime()).toBeGreaterThan(Date.now());

    const audits = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "data_source.dataset.pull"));
    expect(audits.length).toBe(1);
    expect(audits[0]!.result).toBe("ok");
  });

  it("identical re-pull is a no-op; changed data replaces in place", async () => {
    const source = await fixtures("ds-refresh");
    stubKolada({ value: 100 });
    await processDatasetPull(source.id);
    const [first] = await filesFor(source.id);
    await processFileIngest(first!.id);

    // Identical bytes → unchanged, same row.
    stubKolada({ value: 100 });
    const second = await processDatasetPull(source.id);
    expect(second).toEqual({ files: 1, accepted: 0, unchanged: 1 });
    const afterNoop = await filesFor(source.id);
    expect(afterNoop.length).toBe(1);
    expect(afterNoop[0]!.id).toBe(first!.id);

    // Changed value → replaced row under the same externalId.
    stubKolada({ value: 999 });
    const third = await processDatasetPull(source.id);
    expect(third).toEqual({ files: 1, accepted: 1, unchanged: 0 });
    const afterChange = await filesFor(source.id);
    expect(afterChange.length).toBe(1);
    expect(afterChange[0]!.id).not.toBe(first!.id);
    expect(afterChange[0]!.externalId).toBe("kolada:G1");
  });

  it("the refresh sweep enqueues due dataset sources and skips paused ones", async () => {
    const due = await fixtures("ds-due");
    const paused = await fixtures("ds-paused");
    await db.update(dataSource).set({ paused: true }).where(eq(dataSource.id, paused.id));
    // Both were created with next_refresh_at = now() — already due.

    await runRefreshSweep();

    const queue = fileIngestQueue();
    expect(await queue.getJob(`dataset-pull-${due.id}`)).toBeTruthy();
    expect(await queue.getJob(`dataset-pull-${paused.id}`)).toBeFalsy();
    await queue.remove(`dataset-pull-${due.id}`);
  });

  it("a failing upstream bumps next_refresh_at and records an error audit row", async () => {
    const source = await fixtures("ds-fail");
    stubKolada({ fail: true });

    await expect(processDatasetPull(source.id)).rejects.toThrow(/Kolada API 503/);

    const [row] = await db.select().from(dataSource).where(eq(dataSource.id, source.id));
    expect(row!.nextRefreshAt!.getTime()).toBeGreaterThan(Date.now());
    const audits = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "data_source.dataset.pull"));
    expect(audits.length).toBe(1);
    expect(audits[0]!.result).toBe("error");
  });

  it("deleteDatasetSource removes the source and its files", async () => {
    const source = await fixtures("ds-delete");
    stubKolada({ value: 5 });
    await processDatasetPull(source.id);
    const files = await filesFor(source.id);
    expect(files.length).toBe(1);

    const deleted = await deleteDatasetSource(source.id);
    expect(deleted).not.toBeNull();
    expect(await filesFor(source.id)).toEqual([]);
    const [row] = await db.select().from(dataSource).where(eq(dataSource.id, source.id));
    expect(row).toBeUndefined();
  });
});
