/**
 * Confidentiality axis (Bell-LaPadula): sensitivity inherits onto documents at
 * ingest, the source-level re-label path rewrites documents without re-embedding,
 * the per-collection high-water-mark is computed correctly, and the embedding
 * gate flags an under-cleared (external) model over confidential content. Also
 * checks the credential data-locality auto-default.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chunk, dataSource, sourceDocument } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createCrawlSourceForCollection } from "@/lib/sources/crawl-sources";
import { setDataSourceSensitivity } from "@/lib/data-sources/data-sources";
import { collectionMaxSensitivity } from "@/lib/confidentiality/sql";
import { collectionEmbeddingClearance } from "@/lib/confidentiality/checks";
import { enqueueRunOrThrow as enqueueRun } from "@/lib/sources/crawl-runs";
import { processCrawlRun } from "@/lib/indexer/process-run";
import { closeQueueConnections } from "@/lib/queue/queues";
import { deterministicEmbedder } from "../helpers/deterministic-embedder";
import { startFixtureServer, type FixtureServer } from "../helpers/fixture-server";

const DIM = 1536;

let fixtureServer: FixtureServer;
let collectionId: string;
let webSourceId: string;

afterAll(async () => {
  if (fixtureServer) await fixtureServer.close();
  await closeQueueConnections();
});

async function ingestWebSource(slug: string, path: string): Promise<string> {
  const { source } = await createCrawlSourceForCollection(slug, {
    url: `${fixtureServer.url}${path}`,
    crawlType: "crawl",
    depth: 0,
  });
  const run = await enqueueRun(source.id);
  await processCrawlRun(run.id, {
    embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider-confidentiality"),
  });
  const [ds] = await db.execute(
    sql`SELECT id FROM data_source WHERE crawl_source_id = ${source.id} LIMIT 1`,
  );
  return (ds as { id: string }).id;
}

beforeAll(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, collection, collection_embedding_model, embedding_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk RESTART IDENTITY CASCADE`,
  );
  fixtureServer = await startFixtureServer([
    {
      path: "/handbok",
      title: "Intern handbok",
      bodyHtml: "<p>Interna rutiner för handläggning av ärenden i kommunen.</p>",
    },
  ]);
  const cred = await createProviderCredential({
    kind: "openai",
    label: "confidentiality-cred",
    apiKey: "sk-test-confidentiality-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "confidentiality-model",
    providerCredentialId: cred.id,
    modelName: "fake-embed-confidentiality",
    dim: DIM,
  });
  const col = await createCollection({
    slug: "confidentiality-coll",
    name: "Confidentiality",
    embeddingModelId: model.id,
  });
  collectionId = col.id;
  webSourceId = await ingestWebSource(col.slug, "/handbok");
});

describe("sensitivity inheritance and re-labelling", () => {
  it("a web source and its documents default to public", async () => {
    const [ds] = await db
      .select({ sensitivity: dataSource.sensitivity })
      .from(dataSource)
      .where(eq(dataSource.id, webSourceId));
    expect(ds?.sensitivity).toBe("public");
    const docs = await db
      .select({ sensitivity: sourceDocument.sensitivity })
      .from(sourceDocument)
      .where(eq(sourceDocument.dataSourceId, webSourceId));
    expect(docs.length).toBeGreaterThan(0);
    expect(docs.every((d) => d.sensitivity === "public")).toBe(true);
  });

  it("re-labelling a source rewrites its documents without re-embedding", async () => {
    const countChunks = async (): Promise<number> => {
      const [r] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(chunk)
        .innerJoin(sourceDocument, eq(sourceDocument.id, chunk.sourceDocumentId))
        .where(eq(sourceDocument.dataSourceId, webSourceId));
      return r?.n ?? 0;
    };
    const before = await countChunks();

    await setDataSourceSensitivity(webSourceId, "confidential");

    const docs = await db
      .select({ sensitivity: sourceDocument.sensitivity })
      .from(sourceDocument)
      .where(eq(sourceDocument.dataSourceId, webSourceId));
    expect(docs.every((d) => d.sensitivity === "confidential")).toBe(true);

    // Chunk rows are untouched — sensitivity is not in any content hash.
    expect(await countChunks()).toBe(before);
  });
});

describe("collection high-water-mark and the embedding gate", () => {
  it("collectionMaxSensitivity reflects the most sensitive document", async () => {
    expect(await collectionMaxSensitivity(collectionId)).toBe("confidential");
  });

  it("flags the external embedding model as under-cleared for confidential content", async () => {
    const verdict = await collectionEmbeddingClearance(collectionId);
    expect(verdict).not.toBeNull();
    expect(verdict?.ok).toBe(false);
    expect(verdict?.clearance).toBe("public");
    expect(verdict?.sensitivity).toBe("confidential");
  });
});

describe("credential data-locality default", () => {
  it("defaults every credential kind to external", async () => {
    const compat = await createProviderCredential({
      kind: "openai-compatible",
      label: "compat-cred",
      baseUrl: "https://models.example/v1",
      apiKey: "sk-compat-XXXX",
    });
    expect(compat.dataLocality).toBe("external");
  });
});
