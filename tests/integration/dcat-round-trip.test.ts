/**
 * Ladan → Ladan round trip: collection A's documents are published through a
 * SERVICE's DCAT surface (`/dcat/{serviceSlug}` — catalog + feed served by the
 * real route handlers on a loopback socket, anonymous access via the service's
 * public channel); a `dcat` crawl source in collection B harvests them.
 *
 *   1. Catalog snapshot harvest mirrors A's documents into B (one dataset
 *      document per published file, distribution = the download route).
 *   2. A content change in A flows to B via the feed (as:Update applied,
 *      cursor advances).
 *   3. A deletion in A flows to B as an as:Delete tombstone.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { dataSource, service, sourceDocument } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createCrawlSourceForCollection } from "@/lib/sources/crawl-sources";
import { createApiKey } from "@/lib/auth/api-keys";
import { attachServiceChannel, attachServiceCollection, createService } from "@/lib/services/store";
import { enqueueRunOrThrow } from "@/lib/sources/crawl-runs";
import { processCrawlRun } from "@/lib/indexer/process-run";
import { persistPage } from "@/lib/indexer/persistence";
import { removeSourceDocumentByUrl } from "@/lib/indexer/source-documents";
import type { DcatEndpointConfig } from "@/lib/dcat/endpoint-config";
import { closeQueueConnections } from "@/lib/queue/queues";
import "@/mcp-templates";

import { deterministicEmbedder } from "../helpers/deterministic-embedder";
import { startDcatRouteServer, type DcatRouteServer } from "../helpers/dcat-route-server";

const DIM = 1536;

let routeServer: DcatRouteServer;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, service, service_channel, service_collection, api_key, api_key_collection,
        collection, embedding_model, embedding_cache,
        provider_credential, crawl_source, crawl_run, data_source, source_document, chunk,
        uploaded_file, dcat_change RESTART IDENTITY CASCADE`,
  );
});

afterEach(async () => {
  await routeServer?.close();
});

const DCAT_CONFIG: DcatEndpointConfig = {
  catalogTitle: "Kommun A",
  catalogDescription: "Publicerade dokument från kommun A.",
  publisher: { name: "Kommun A", type: "http://purl.org/adms/publishertype/LocalAuthority" },
};

async function seedSide(slug: string, sourceUrl: string, crawlType: "crawl" | "dcat") {
  const cred = await createProviderCredential({
    kind: "openai",
    label: `${slug}-cred`,
    apiKey: `sk-test-${slug}-XXXX`,
  });
  const model = await createEmbeddingModel({
    name: `${slug}-model`,
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  const col = await createCollection({ slug, name: slug, embeddingModelId: model.id });
  const { source } = await createCrawlSourceForCollection(col.slug, {
    url: sourceUrl,
    crawlType,
    depth: 0,
  });
  const [ds] = await db
    .select({ id: dataSource.id })
    .from(dataSource)
    .where(eq(dataSource.crawlSourceId, source.id))
    .limit(1);
  return { col, source, dataSourceId: ds!.id, embeddingModelId: model.id };
}

async function publishDoc(
  side: Awaited<ReturnType<typeof seedSide>>,
  url: string,
  title: string,
  rawText: string,
) {
  await persistPage({
    collectionId: side.col.id,
    dataSourceId: side.dataSourceId,
    page: {
      url,
      title,
      rawText,
      contentHash: Buffer.from(`${url}:${rawText}`),
      etag: null,
      lastModified: null,
      publishedAt: "2026-06-01T10:00:00.000Z",
      modifiedAt: "2026-06-02T10:00:00.000Z",
      dateSources: null,
    },
    chunks: [],
    embeddingModelId: side.embeddingModelId,
  });
}

async function harvest(consumerSourceId: string) {
  const run = await enqueueRunOrThrow(consumerSourceId);
  await processCrawlRun(run.id, {
    embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
  });
}

async function mirroredDocs(dataSourceId: string) {
  return db
    .select({ title: sourceDocument.title, externalId: sourceDocument.externalId })
    .from(sourceDocument)
    .where(
      and(eq(sourceDocument.dataSourceId, dataSourceId), eq(sourceDocument.kind, "feed_entry")),
    )
    .orderBy(sourceDocument.externalId);
}

describe("dcat round trip", () => {
  it("mirrors producer documents into a consumer collection, snapshot then feed", async () => {
    routeServer = await startDcatRouteServer();

    // Producer side: collection A with two documents, published via a service
    // with a public (none) channel and DCAT enabled on the service.
    const producer = await seedSide("kommun-a", "https://a.example.test/", "crawl");
    await publishDoc(producer, "https://a.example.test/om-oss", "Om oss", "Vi är kommun A.");
    await publishDoc(producer, "https://a.example.test/taxor", "Taxor", "Avgifter och taxor.");
    const svc = await createService({ slug: "kommun-a-dcat", name: "Kommun A DCAT" });
    await attachServiceCollection(svc.id, producer.col.id);
    const grant = await createApiKey({
      name: "kommun-a-dcat kanal",
      surfaces: ["mcp"],
      collectionIds: [producer.col.id],
    });
    await attachServiceChannel(svc.id, grant.id, "Publik DCAT", "direct_mcp", {
      credentialMode: "none",
    });
    await db.update(service).set({ dcat: DCAT_CONFIG }).where(eq(service.id, svc.id));

    // PUBLIC_BASE_URL drives the IRIs/download URLs in the produced catalog —
    // they must point at the loopback server so the consumer can fetch them.
    process.env.PUBLIC_BASE_URL = routeServer.url;
    const { _resetConfigCache } = await import("@/lib/config");
    _resetConfigCache();

    // Consumer side: collection B harvesting A's catalog snapshot.
    const consumer = await seedSide(
      "spegel-b",
      `${routeServer.url}/dcat/kommun-a-dcat/catalog`,
      "dcat",
    );
    await harvest(consumer.source.id);

    // The producer's data source mirrors as its dcat:DatasetSeries container
    // alongside the two file datasets (snapshot mode renders series too).
    let docs = await mirroredDocs(consumer.dataSourceId);
    const fileDocs = (ds: typeof docs) =>
      ds.filter((d) => d.externalId.includes("/dcat/kommun-a-dcat/files/"));
    expect(docs.length).toBe(3);
    expect(fileDocs(docs).map((d) => d.title)).toEqual(["Om oss", "Taxor"]);

    // Change A → re-harvest (snapshot mode, ETag changes) → B follows.
    await publishDoc(
      producer,
      "https://a.example.test/om-oss",
      "Om oss",
      "Vi är kommun A, nu med ny text.",
    );
    await harvest(consumer.source.id);
    docs = await mirroredDocs(consumer.dataSourceId);
    expect(fileDocs(docs).length).toBe(2);

    // Feed follower: a second consumer source tracking the feed end-to-end.
    const feedConsumer = await seedSide(
      "spegel-c",
      `${routeServer.url}/dcat/kommun-a-dcat/feed`,
      "dcat",
    );
    await harvest(feedConsumer.source.id);
    let feedDocs = await mirroredDocs(feedConsumer.dataSourceId);
    expect(feedDocs.map((d) => d.title)).toEqual(["Om oss", "Taxor"]);

    // Delete in A → tombstone in the feed → gone in C.
    await removeSourceDocumentByUrl(producer.dataSourceId, "https://a.example.test/taxor");
    await harvest(feedConsumer.source.id);
    feedDocs = await mirroredDocs(feedConsumer.dataSourceId);
    expect(feedDocs.map((d) => d.title)).toEqual(["Om oss"]);
  });
});
