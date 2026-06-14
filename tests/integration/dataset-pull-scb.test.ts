/**
 * SCB dataset-pull provider (PxWeb HTTP stubbed via `fetch`):
 *
 *   1. One CSV per configured table id, tabular ingest, future
 *      `next_refresh_at`, ok audit row.
 *   2. Time batching: when cells-per-period × periods exceeds the per-call
 *      cell budget, the pull splits `valueCodes[Tid]` over several data calls
 *      and merges to one file (single header, sorted body, BOM/CRLF
 *      normalized — the stable-bytes guarantee the upsert no-op depends on).
 *   3. Region filtering applies only when the table has the geo dimension.
 *   4. A selection over the cell budget even for a single period rejects with
 *      a narrow-your-selection error (error audit, next_refresh_at bumped).
 *   5. Identical re-pull is a content-hash no-op; changed data replaces.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { auditLog, dataSource, uploadedFile } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createDatasetSourceForCollection } from "@/lib/data-sources/data-sources";
import { processDatasetPull } from "@/lib/data-sources/process-dataset-pull";
import { processFileIngest } from "@/lib/files/process-file-ingest";
import { s3GetBuffer } from "@/lib/files/storage";
import { closeQueueConnections } from "@/lib/queue/queues";

const DIM = 1536;
const BASE = "https://api.scb.se/OV0104/v2beta/api/v2";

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

/**
 * Metadata fixture: Region (2 kommuner) × Kon (2) × Tid (3 periods).
 * `konSize` inflates the Kon dimension's declared size to drive the
 * cells-per-period math without enumerating categories.
 */
function metadataFixture(konSize: number, withRegion = true) {
  const dims = withRegion ? ["Region", "Kon", "Tid"] : ["Kon", "Tid"];
  const sizes = withRegion ? [2, konSize, 3] : [konSize, 3];
  return {
    label: "Folkmängd efter region",
    id: dims,
    size: sizes,
    role: { time: ["Tid"], ...(withRegion ? { geo: ["Region"] } : {}) },
    dimension: {
      ...(withRegion ? { Region: { category: { index: { "0180": 0, "1480": 1 } } } } : {}),
      Kon: { category: { index: { "1": 0, "2": 1 } } },
      Tid: { category: { index: { "2022": 0, "2023": 1, "2024": 2 } } },
    },
  };
}

/** CSV chunk per Tid batch, deliberately dirty: BOM + CRLF + trailing newline. */
function csvChunk(periods: string[], value: number): string {
  const rows = periods.map((p) => `0180,totalt,${p},${value}`);
  return "\uFEFF" + ["region,kon,tid,varde", ...rows].join("\r\n") + "\r\n";
}

function stubScb(opts: { konSize?: number; withRegion?: boolean; value?: number } = {}) {
  const dataCalls: URL[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL) => {
      const u = new URL(String(url));
      if (u.href.startsWith(`${BASE}/tables/`) && u.pathname.endsWith("/metadata")) {
        return Response.json(metadataFixture(opts.konSize ?? 2, opts.withRegion ?? true));
      }
      if (u.href.startsWith(`${BASE}/tables/`) && u.pathname.endsWith("/data")) {
        dataCalls.push(u);
        const periods = (u.searchParams.get("valueCodes[Tid]") ?? "").split(",");
        return new Response(csvChunk(periods, opts.value ?? 7), {
          headers: { "content-type": "text/csv" },
        });
      }
      return new Response("not found", { status: 404 });
    }),
  );
  return dataCalls;
}

async function fixtures(slug: string, config: Record<string, unknown>) {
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
    name: "SCB tables",
    config: {
      provider: "scb",
      catalogEntryId: "scb-statistikdatabasen",
      tableIds: ["TAB0001"],
      refreshIntervalMinutes: 24 * 60,
      ...config,
    },
  });
}

async function filesFor(dataSourceId: string) {
  return db.select().from(uploadedFile).where(eq(uploadedFile.dataSourceId, dataSourceId));
}

describe("scb dataset pulls", () => {
  it("lands one tabular CSV per table with ok audit and future next_refresh_at", async () => {
    const source = await fixtures("scb-pull", { tableIds: ["TAB0001", "TAB0002"] });
    stubScb();

    const result = await processDatasetPull(source.id);
    expect(result).toEqual({ files: 2, accepted: 2, unchanged: 0 });

    const files = await filesFor(source.id);
    expect(files.map((f) => f.externalId).sort()).toEqual(["scb:TAB0001", "scb:TAB0002"]);
    expect(files.map((f) => f.name).sort()).toEqual([
      "scb-folkmangd-efter-region-tab0001.csv",
      "scb-folkmangd-efter-region-tab0002.csv",
    ]);
    expect(files.every((f) => f.mimeType === "text/csv")).toBe(true);

    await processFileIngest(files[0]!.id);
    const [ready] = await filesFor(source.id);
    expect(ready!.status).toBe("ready");
    expect(ready!.tabularMetadata?.kind).toBe("csv");

    const [row] = await db.select().from(dataSource).where(eq(dataSource.id, source.id));
    expect(row!.nextRefreshAt!.getTime()).toBeGreaterThan(Date.now());

    const audits = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "data_source.dataset.pull"));
    expect(audits.length).toBe(1);
    expect(audits[0]!.result).toBe("ok");
  });

  it("batches the time dimension under the cell budget and merges to one clean file", async () => {
    // cells/period = 2 regions × 25 000 Kon = 50 000 → floor(100 000 / 50 000)
    // = 2 periods per call → batches [2022,2023] + [2024].
    const source = await fixtures("scb-batch", {});
    const dataCalls = stubScb({ konSize: 25_000 });

    await processDatasetPull(source.id);

    expect(dataCalls.length).toBe(2);
    expect(dataCalls.map((u) => u.searchParams.get("valueCodes[Tid]"))).toEqual([
      "2022,2023",
      "2024",
    ]);

    const [file] = await filesFor(source.id);
    const csv = (await s3GetBuffer(file!.storageKey)).toString("utf8");
    const lines = csv.trimEnd().split("\n");
    // Single header, all three periods present, body sorted, no BOM/CR residue.
    expect(lines[0]).toBe("region,kon,tid,varde");
    expect(lines.filter((l) => l.startsWith("region,")).length).toBe(1);
    expect(lines.slice(1)).toEqual([...lines.slice(1)].sort());
    expect(lines.slice(1).map((l) => l.split(",")[2])).toEqual(["2022", "2023", "2024"]);
    expect(csv.includes("\uFEFF")).toBe(false);
    expect(csv.includes("\r")).toBe(false);
  });

  it("applies the kommun filter only on tables that have the geo dimension", async () => {
    const filtered = await fixtures("scb-region", { municipalityCodes: ["0180"] });
    let dataCalls = stubScb();
    await processDatasetPull(filtered.id);
    expect(dataCalls[0]!.searchParams.get("valueCodes[Region]")).toBe("0180");

    vi.unstubAllGlobals();
    const noGeo = await fixtures("scb-nogeo", { municipalityCodes: ["0180"] });
    dataCalls = stubScb({ withRegion: false });
    await processDatasetPull(noGeo.id);
    expect(dataCalls[0]!.searchParams.get("valueCodes[Region]")).toBeNull();
  });

  it("rejects a selection over the cell budget with an error audit", async () => {
    const source = await fixtures("scb-toobig", {});
    stubScb({ konSize: 200_000 });

    await expect(processDatasetPull(source.id)).rejects.toThrow(/exceeds the API limit/);

    const [row] = await db.select().from(dataSource).where(eq(dataSource.id, source.id));
    expect(row!.nextRefreshAt!.getTime()).toBeGreaterThan(Date.now());
    const audits = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "data_source.dataset.pull"));
    expect(audits.length).toBe(1);
    expect(audits[0]!.result).toBe("error");
  });

  it("identical re-pull is a no-op; changed data replaces in place", async () => {
    const source = await fixtures("scb-refresh", {});
    stubScb({ value: 7 });
    await processDatasetPull(source.id);
    const [first] = await filesFor(source.id);
    await processFileIngest(first!.id);

    vi.unstubAllGlobals();
    stubScb({ value: 7 });
    const second = await processDatasetPull(source.id);
    expect(second).toEqual({ files: 1, accepted: 0, unchanged: 1 });
    const afterNoop = await filesFor(source.id);
    expect(afterNoop[0]!.id).toBe(first!.id);

    vi.unstubAllGlobals();
    stubScb({ value: 8 });
    const third = await processDatasetPull(source.id);
    expect(third).toEqual({ files: 1, accepted: 1, unchanged: 0 });
    const afterChange = await filesFor(source.id);
    expect(afterChange.length).toBe(1);
    expect(afterChange[0]!.id).not.toBe(first!.id);
    expect(afterChange[0]!.externalId).toBe("scb:TAB0001");
  });
});
