/**
 * Pre-ingest cost estimation — the "price tag before the corpus build".
 *
 * Asserts the two bases (deployment history vs forward heuristic), the
 * null-over-guessing rule for unpriced models, the tabular carve-out
 * (csv/xlsx are query data, not embeddings), the never-sum-across-currencies
 * rule, recorded-actual rollups for the builder review row, and the
 * informational cap warning.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { costCap, crawlRun, crawlSource, uploadedFile, usageEvent } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import {
  estimateCrawlIngest,
  estimateFileIngest,
  recordedIndexingCost,
} from "@/lib/usage/ingest-estimate";
import { invalidateCostCapCache } from "@/lib/usage/cost-caps";
import { closeQueueConnections } from "@/lib/queue/queues";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE cost_cap, crawl_run, crawl_source, uploaded_file, collection, embedding_model, provider_credential, usage_event RESTART IDENTITY CASCADE`,
  );
  invalidateCostCapCache();
});

const PDF = "application/pdf";
const CSV = "text/csv";

/** Priced (or unpriced) collection whose slug the estimator resolves models by. */
async function seedCollection(opts: { price?: string | null; currency?: string | null } = {}) {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "est-cred",
    apiKey: "sk-test-ingest-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "est-model",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: 3,
    pricingCurrency: opts.currency === undefined ? "USD" : opts.currency,
    inputPricePerMillion: opts.price === undefined ? "20.00000000" : opts.price,
  });
  const collection = await createCollection({
    slug: "est-space",
    name: "Estimate space",
    embeddingModelId: model.id,
  });
  return { model, collection };
}

async function seedCrawlHistory(opts: { pages: number; costTotal: string; tokens: number }) {
  const [source] = await db
    .insert(crawlSource)
    .values({
      url: "https://history.example.se",
      crawlType: "crawl",
      depth: 1,
      nextRefreshAt: new Date(),
    })
    .returning({ id: crawlSource.id });
  const [run] = await db
    .insert(crawlRun)
    .values({ crawlSourceId: source!.id, status: "completed", pagesCount: opts.pages })
    .returning({ id: crawlRun.id });
  await db.insert(usageEvent).values({
    kind: "embed",
    provider: "openai",
    modelKind: "embedding",
    modelName: "hist-model",
    inputTokens: opts.tokens,
    latencyMs: 50,
    callPhase: "crawl-embed",
    costCurrency: "USD",
    costTotal: opts.costTotal,
    costInput: opts.costTotal,
    crawlRunId: run!.id,
  });
  return run!.id;
}

describe("estimateCrawlIngest", () => {
  it("prices heuristically against the collection's models when there is no history", async () => {
    await seedCollection(); // 20 USD / 1M tokens
    const estimate = await estimateCrawlIngest({ pages: 100, collectionSlug: "est-space" });
    expect(estimate.basis).toBe("heuristic");
    expect(estimate.samples).toBe(0);
    // 250–2500 tokens/page × 100 pages
    expect(estimate.tokens).toEqual({ low: 25_000, high: 250_000 });
    // tokens/1M × 20 USD, floor/ceil at cents
    expect(estimate.cost).toEqual({ low: 0.5, high: 5, currency: "USD" });
    expect(estimate.unpricedModels).toBe(0);
    expect(estimate.capWarning).toBeNull();
  });

  it("returns a token range but null cost for unpriced models (never guesses)", async () => {
    await seedCollection({ price: null, currency: null });
    const estimate = await estimateCrawlIngest({ pages: 50, collectionSlug: "est-space" });
    expect(estimate.cost).toBeNull();
    expect(estimate.unpricedModels).toBe(1);
    expect(estimate.tokens.high).toBeGreaterThan(0);
  });

  it("prefers the deployment's own crawl history over the heuristic band", async () => {
    await seedCollection();
    // 50 pages, 0.10 USD, 50k tokens → 0.002 USD & 1000 tokens per page.
    await seedCrawlHistory({ pages: 50, costTotal: "0.10000000", tokens: 50_000 });
    const estimate = await estimateCrawlIngest({ pages: 100, collectionSlug: "est-space" });
    expect(estimate.basis).toBe("history");
    expect(estimate.samples).toBe(50);
    // center 100k tokens × [0.6, 1.6]
    expect(estimate.tokens).toEqual({ low: 60_000, high: 160_000 });
    // center 0.2 USD × [0.6, 1.6], floor/ceil at cents
    expect(estimate.cost).toEqual({ low: 0.12, high: 0.32, currency: "USD" });
  });

  it("falls back to the default model when no collection is decided yet", async () => {
    await seedCollection(); // first model created claims the default slot
    const estimate = await estimateCrawlIngest({ pages: 10, collectionSlug: null });
    expect(estimate.cost).not.toBeNull();
    expect(estimate.cost!.currency).toBe("USD");
  });

  it("flags the cap when the high end reaches remaining embedding headroom", async () => {
    const { model } = await seedCollection();
    await db.insert(costCap).values({ scope: "embedding", currency: "USD", amount: "1.00000000" });
    // 0.95 USD embedding spend in-window → 0.05 remaining under the cap.
    await db.insert(usageEvent).values({
      kind: "embed",
      provider: "openai",
      modelKind: "embedding",
      modelId: model.id,
      modelName: "est-model",
      inputTokens: 10_000,
      latencyMs: 50,
      callPhase: "search-embed",
      costCurrency: "USD",
      costTotal: "0.95000000",
      costInput: "0.95000000",
    });
    const estimate = await estimateCrawlIngest({ pages: 100, collectionSlug: "est-space" });
    expect(estimate.cost!.high).toBeGreaterThan(0.05);
    expect(estimate.capWarning).toMatchObject({ scope: "embedding", currency: "USD" });
    expect(estimate.capWarning!.remaining).toBeCloseTo(0.05, 2);
  });
});

describe("estimateFileIngest", () => {
  it("breaks the batch down per mime and carves tabular files out of the cost", async () => {
    await seedCollection(); // 20 USD / 1M
    const estimate = await estimateFileIngest(
      [
        { mime: PDF, sizeBytes: 1_000_000 },
        { mime: PDF, sizeBytes: 500_000 },
        { mime: CSV, sizeBytes: 200_000 },
      ],
      "est-space",
    );
    expect(estimate.totalFiles).toBe(3);
    expect(estimate.totalBytes).toBe(1_700_000);

    const pdf = estimate.perType.find((row) => row.mime === PDF)!;
    expect(pdf).toMatchObject({ files: 2, bytes: 1_500_000, tabular: false, basis: "heuristic" });
    // 1.5MB × [0.002, 0.03] tokens/byte
    expect(pdf.tokens).toEqual({ low: 3000, high: 45_000 });
    expect(pdf.cost!.currency).toBe("USD");

    const csv = estimate.perType.find((row) => row.mime === CSV)!;
    expect(csv).toMatchObject({ tabular: true, basis: "tabular", tokens: null, cost: null });

    // Totals cover only the embeddable rows.
    expect(estimate.tokens).toEqual(pdf.tokens);
    expect(estimate.cost).toEqual(pdf.cost);
  });

  it("uses per-mime history once enough files of that mime have been ingested", async () => {
    const { model, collection } = await seedCollection();
    // 5 ingested PDFs, 100kB each, 0.01 USD + 5k tokens per file.
    for (let i = 0; i < 5; i++) {
      const [file] = await db
        .insert(uploadedFile)
        .values({
          collectionId: collection.id,
          name: `hist-${i}.pdf`,
          mimeType: PDF,
          sizeBytes: 100_000,
          status: "ready",
          embeddingModelId: model.id,
          storageKey: `test/hist-${i}.pdf`,
        })
        .returning({ id: uploadedFile.id });
      await db.insert(usageEvent).values({
        kind: "embed",
        provider: "openai",
        modelKind: "embedding",
        modelName: "est-model",
        inputTokens: 5000,
        latencyMs: 50,
        callPhase: "file-ingest-embed",
        costCurrency: "USD",
        costTotal: "0.01000000",
        costInput: "0.01000000",
        uploadedFileId: file!.id,
      });
    }
    const estimate = await estimateFileIngest([{ mime: PDF, sizeBytes: 200_000 }], "est-space");
    const pdf = estimate.perType[0]!;
    expect(pdf.basis).toBe("history");
    expect(pdf.samples).toBe(5);
    // 0.02 USD-per-200kB center × [0.6, 1.6] → 0.01–0.04 after cent rounding.
    expect(pdf.cost).toEqual({ low: 0.01, high: 0.04, currency: "USD" });
    // 10k token center × [0.6, 1.6]
    expect(pdf.tokens).toEqual({ low: 6000, high: 16_000 });
  });

  it("refuses to sum a total across mixed currencies", async () => {
    // Unpriced model so per-type costs come from history alone: PDF history
    // recorded in EUR, DOCX history in USD → rows priced, total refuses to mix.
    const { model, collection } = await seedCollection({ price: null, currency: null });
    const colRow = { id: collection.id };
    const modelRow = { id: model.id };
    const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    let n = 0;
    for (const [mime, currency] of [
      [PDF, "EUR"],
      [DOCX, "USD"],
    ] as const) {
      for (let i = 0; i < 5; i++) {
        const [file] = await db
          .insert(uploadedFile)
          .values({
            collectionId: colRow!.id,
            name: `mix-${n}.bin`,
            mimeType: mime,
            sizeBytes: 100_000,
            status: "ready",
            embeddingModelId: modelRow!.id,
            storageKey: `test/mix-${n}.bin`,
          })
          .returning({ id: uploadedFile.id });
        n++;
        await db.insert(usageEvent).values({
          kind: "embed",
          provider: "openai",
          modelKind: "embedding",
          modelName: "est-model",
          inputTokens: 5000,
          latencyMs: 50,
          callPhase: "file-ingest-embed",
          costCurrency: currency,
          costTotal: "0.01000000",
          costInput: "0.01000000",
          uploadedFileId: file!.id,
        });
      }
    }
    const estimate = await estimateFileIngest(
      [
        { mime: PDF, sizeBytes: 100_000 },
        { mime: DOCX, sizeBytes: 100_000 },
      ],
      "est-space",
    );
    expect(estimate.perType.every((row) => row.cost !== null)).toBe(true);
    expect(estimate.cost).toBeNull();
  });
});

describe("recordedIndexingCost", () => {
  it("sums only indexing phases for the given collections, per currency", async () => {
    const { collection } = await seedCollection();
    const base = {
      kind: "embed" as const,
      provider: "openai" as const,
      modelKind: "embedding" as const,
      modelName: "est-model",
      inputTokens: 1000,
      latencyMs: 50,
      collectionId: collection.id,
    };
    await db.insert(usageEvent).values([
      {
        ...base,
        callPhase: "crawl-embed",
        costCurrency: "USD",
        costTotal: "0.10000000",
        costInput: "0.10000000",
      },
      {
        ...base,
        callPhase: "file-ingest-embed",
        costCurrency: "USD",
        costTotal: "0.05000000",
        costInput: "0.05000000",
      },
      {
        ...base,
        callPhase: "push-ingest-embed",
        costCurrency: "EUR",
        costTotal: "0.02000000",
        costInput: "0.02000000",
      },
      // Retrieval (opex) — must not count.
      {
        ...base,
        callPhase: "search-embed",
        costCurrency: "USD",
        costTotal: "9.00000000",
        costInput: "9.00000000",
      },
    ]);
    const recorded = await recordedIndexingCost([collection.id]);
    expect(recorded).toHaveLength(2);
    expect(recorded.find((r) => r.currency === "USD")!.amount).toBeCloseTo(0.15, 8);
    expect(recorded.find((r) => r.currency === "EUR")!.amount).toBeCloseTo(0.02, 8);
  });

  it("returns empty for no collections and for unpriced-only history", async () => {
    expect(await recordedIndexingCost([])).toEqual([]);
    const { collection } = await seedCollection();
    await db.insert(usageEvent).values({
      kind: "embed",
      provider: "openai",
      modelKind: "embedding",
      modelName: "est-model",
      inputTokens: 1000,
      latencyMs: 50,
      callPhase: "crawl-embed",
      collectionId: collection.id,
    });
    expect(await recordedIndexingCost([collection.id])).toEqual([]);
  });
});
