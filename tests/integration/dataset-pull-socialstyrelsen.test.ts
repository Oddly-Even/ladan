/**
 * Socialstyrelsen dataset-pull provider (SDB HTTP stubbed via `fetch`):
 *
 *   1. One CSV per pull with id + resolved-text column pairs per dimension,
 *      rows concatenated across `nasta_sida` pages, body sorted.
 *   2. `varde` normalization: Swedish decimal comma → dot, suppressed
 *      non-numeric markers → blank.
 *   3. Configured filters become path segments (`/region/1,2`) in the API's
 *      dimension order; unfiltered dimensions stay out of the path.
 *   4. Results past the page cap reject with a narrow-the-filters error
 *      (error audit, next_refresh_at bumped).
 *   5. Identical re-pull is a content-hash no-op.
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
import { MAX_PAGES } from "@/lib/source-catalog/providers/socialstyrelsen";
import { closeQueueConnections } from "@/lib/queue/queues";

const DIM = 1536;
const BASE = "https://sdb.socialstyrelsen.se/api/v1";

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

const DIMS = [
  { namn: "region", text: "Län" },
  { namn: "matt", text: "Mått" },
  { namn: "ar", text: "År" },
];
const REGION_VALUES = [
  { id: 0, kod: "00", text: "Riket" },
  { id: 1, kod: "01", text: "Stockholms län" },
];
const MATT_VALUES = [
  { id: 1, text: "Antal" },
  { id: 2, text: "Procent" },
];
const AR_VALUES = [
  { id: 2022, text: "2022" },
  { id: 2023, text: "2023" },
];

type SdbRow = { regionId: number; mattId: number; ar: number; varde: string };

function resultPage(rows: SdbRow[], nextUrl: string | null) {
  return { data: rows, amne: "Amning", nasta_sida: nextUrl, sida: 1, per_sida: 5000 };
}

function stubSdb(opts: { pages?: SdbRow[][]; endless?: boolean } = {}) {
  const resultCalls: string[] = [];
  const pages = opts.pages ?? [
    [
      { regionId: 1, mattId: 2, ar: 2022, varde: "5,6" },
      { regionId: 0, mattId: 1, ar: 2022, varde: "4264" },
    ],
    [{ regionId: 1, mattId: 1, ar: 2023, varde: "X" }],
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL) => {
      const href = String(url);
      if (href.includes("/resultat")) {
        resultCalls.push(href);
        if (opts.endless) {
          // Self-linking page: pagination never terminates.
          return Response.json(
            resultPage([{ regionId: 0, mattId: 1, ar: 2022, varde: "1" }], href),
          );
        }
        const sida = Number(new URL(href).searchParams.get("sida") ?? "1");
        const rows = pages[sida - 1] ?? [];
        const next =
          sida < pages.length ? `${href.split("?")[0]}?per_sida=5000&sida=${sida + 1}` : null;
        // The live API echoes plain-http links; the provider must upgrade them.
        return Response.json(resultPage(rows, next ? next.replace("https://", "http://") : null));
      }
      if (href === `${BASE}/sv/amning/region`) return Response.json(REGION_VALUES);
      if (href === `${BASE}/sv/amning/matt`) return Response.json(MATT_VALUES);
      if (href === `${BASE}/sv/amning/ar`) return Response.json(AR_VALUES);
      if (href === `${BASE}/sv/amning`) return Response.json(DIMS);
      return new Response("not found", { status: 404 });
    }),
  );
  return resultCalls;
}

async function fixtures(slug: string, config: Record<string, unknown> = {}) {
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
    name: "Socialstyrelsen statistics",
    config: {
      provider: "socialstyrelsen",
      catalogEntryId: "socialstyrelsen-statistikdatabasen",
      subject: "amning",
      refreshIntervalMinutes: 24 * 60,
      ...config,
    },
  });
}

async function filesFor(dataSourceId: string) {
  return db.select().from(uploadedFile).where(eq(uploadedFile.dataSourceId, dataSourceId));
}

describe("socialstyrelsen dataset pulls", () => {
  it("lands one CSV with id+text columns, paginated rows, normalized values", async () => {
    const source = await fixtures("sdb-pull");
    stubSdb();

    const result = await processDatasetPull(source.id);
    expect(result).toEqual({ files: 1, accepted: 1, unchanged: 0 });

    const files = await filesFor(source.id);
    expect(files[0]!.externalId).toBe("socialstyrelsen:amning");
    expect(files[0]!.name).toBe("socialstyrelsen-amning.csv");

    const csv = (await s3GetBuffer(files[0]!.storageKey)).toString("utf8");
    const lines = csv.trimEnd().split("\n");
    expect(lines[0]).toBe("region_id,region,matt_id,matt,ar,varde");
    // Sorted body; decimal comma → dot; suppressed "X" → blank.
    expect(lines.slice(1)).toEqual([
      "0,Riket,1,Antal,2022,4264",
      "1,Stockholms län,1,Antal,2023,",
      "1,Stockholms län,2,Procent,2022,5.6",
    ]);

    await processFileIngest(files[0]!.id);
    const [ready] = await filesFor(source.id);
    expect(ready!.status).toBe("ready");
    expect(ready!.tabularMetadata?.kind).toBe("csv");

    const audits = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "data_source.dataset.pull"));
    expect(audits[0]!.result).toBe("ok");
  });

  it("builds filter path segments in the API's dimension order", async () => {
    const source = await fixtures("sdb-filter", {
      filters: { matt: [2], region: [1, 0] },
    });
    const resultCalls = stubSdb({
      pages: [[{ regionId: 1, mattId: 2, ar: 2022, varde: "5,6" }]],
    });

    await processDatasetPull(source.id);

    // region before matt (API order), ar absent (unfiltered).
    expect(resultCalls[0]).toContain("/sv/amning/resultat/region/1,0/matt/2?");
    expect(resultCalls[0]).not.toContain("/ar/");
  });

  it("rejects past the page cap with a narrow-the-filters error audit", async () => {
    const source = await fixtures("sdb-toobig");
    stubSdb({ endless: true });

    await expect(processDatasetPull(source.id)).rejects.toThrow(/narrow the filters/);

    const [row] = await db.select().from(dataSource).where(eq(dataSource.id, source.id));
    expect(row!.nextRefreshAt!.getTime()).toBeGreaterThan(Date.now());
    const audits = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "data_source.dataset.pull"));
    expect(audits[0]!.result).toBe("error");
    expect(MAX_PAGES).toBeGreaterThan(0);
  });

  it("identical re-pull is a content-hash no-op", async () => {
    const source = await fixtures("sdb-refresh");
    stubSdb();
    await processDatasetPull(source.id);
    const [first] = await filesFor(source.id);
    await processFileIngest(first!.id);

    vi.unstubAllGlobals();
    stubSdb();
    const second = await processDatasetPull(source.id);
    expect(second).toEqual({ files: 1, accepted: 0, unchanged: 1 });
    const after = await filesFor(source.id);
    expect(after.length).toBe(1);
    expect(after[0]!.id).toBe(first!.id);
  });
});
