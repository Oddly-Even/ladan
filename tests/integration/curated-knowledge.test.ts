import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import JSZip from "jszip";
import type { EmbeddingModelV3 } from "@ai-sdk/provider";

import { db } from "@/lib/db/client";
import { chunk, dcatChange, sourceDocument, sourceDocumentRelation } from "@/lib/db/schema";
import { recordCuratedRenameTombstone } from "@/lib/curated/dcat-sync";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createCuratedDataSourceForCollection } from "@/lib/data-sources/data-sources";
import {
  deleteCuratedDoc,
  getCuratedDoc,
  reconcileCuratedDocRelations,
  renameCuratedDoc,
  upsertCuratedDoc,
  upsertPushDocumentRaw,
} from "@/lib/data-sources/documents";
import { extractOkfLinks } from "@/lib/curated/links";
import { importCuratedBundle } from "@/lib/curated/okf";
import { processPushIngest } from "@/lib/data-sources/process-push-ingest";
import { searchKnowledge } from "@/lib/mcp/search-service";
import { derivedTableName, tableExists } from "@/lib/db/chunk-embedding-tables";
import { closeReconcileQueueConnections } from "@/lib/queue/reconcile-queue";
import { closeFileIngestQueueConnections } from "@/lib/queue/file-ingest-queue";
import { closeQueueConnections } from "@/lib/queue/queues";
import { reconcileCollection } from "../helpers/reconcile";
import { deterministicEmbedder } from "../helpers/deterministic-embedder";

const DIM = 32;

afterAll(async () => {
  await closeReconcileQueueConnections();
  await closeFileIngestQueueConnections();
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE collection, data_source, source_document, source_document_relation, dcat_change, embedding_model, embedding_cache, provider_credential, chunk, usage_event RESTART IDENTITY CASCADE`,
  );
});

async function seedCurated() {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "Curated test",
    apiKey: "sk-test-curated-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "Curated test embedding",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
    chunkSize: 24,
    chunkOverlap: 0,
  });
  const collection = await createCollection({
    slug: "handbook",
    name: "Handbook",
    embeddingModelId: model.id,
  });
  const source = await createCuratedDataSourceForCollection(collection.slug, {
    name: "Service handbook",
  });
  return { collection, model, source };
}

function ingest(dataSourceId: string, embedder: EmbeddingModelV3) {
  return processPushIngest(dataSourceId, { embeddingModelFactory: async () => embedder });
}

async function save(
  sourceId: string,
  conceptId: string,
  frontmatter: Record<string, unknown>,
  body: string,
) {
  const outcome = await upsertCuratedDoc(sourceId, {
    conceptId,
    frontmatter: frontmatter as never,
    body,
  });
  const { resolved } = extractOkfLinks(body, conceptId);
  await reconcileCuratedDocRelations(sourceId, outcome.id, resolved);
  return outcome;
}

describe("curated knowledge spaces", () => {
  it("indexes curated docs, resolves links, and searches the curated partition", async () => {
    const { collection, model, source } = await seedCurated();
    const embedder = deterministicEmbedder(DIM, "curated-provider");

    const building = await save(
      source.id,
      "services/permits/building",
      { type: "Service", title: "Building permits" },
      "Apply for a building permit. See [fees](./fees.md). alpha keyword.",
    );
    const fees = await save(
      source.id,
      "services/permits/fees",
      { type: "Service" },
      "Permit fees and charges. beta keyword.",
    );

    // Two-pass: re-reconcile building now that fees exists, so the link resolves.
    await reconcileCuratedDocRelations(
      source.id,
      building.id,
      extractOkfLinks(
        "Apply for a building permit. See [fees](./fees.md).",
        "services/permits/building",
      ).resolved,
    );

    const relation = await db
      .select()
      .from(sourceDocumentRelation)
      .where(eq(sourceDocumentRelation.parentDocumentId, building.id));
    expect(relation).toHaveLength(1);
    expect(relation[0]?.childDocumentId).toBe(fees.id);
    expect(relation[0]?.relationType).toBe("related");

    await ingest(source.id, embedder);

    const chunks = await db.select().from(chunk).where(eq(chunk.sourceDocumentId, fees.id));
    expect(chunks.length).toBeGreaterThan(0);

    await reconcileCollection(collection.id);
    const tableName = derivedTableName({
      collectionId: collection.id,
      type: "curated",
      modelKey: model.seq,
      dim: DIM,
    });
    expect(await tableExists(tableName)).toBe(true);

    const hits = await searchKnowledge(
      { collectionIds: [collection.id], query: "beta keyword", topK: 3, types: ["curated"] },
      {
        embedQuery: async () => {
          const out = await embedder.doEmbed({ values: ["beta keyword"] });
          const first = out.embeddings[0];
          if (!first) throw new Error("no embedding");
          return first;
        },
      },
    );
    expect(hits[0]?.sourceType).toBe("document");
    // No frontmatter title → the leaf of the concept id is the title fallback.
    expect(hits[0]?.title).toBe("fees");

    // Deleting a doc cascades its inbound relations.
    await deleteCuratedDoc(source.id, "services/permits/fees");
    const afterDelete = await db
      .select()
      .from(sourceDocumentRelation)
      .where(eq(sourceDocumentRelation.parentDocumentId, building.id));
    expect(afterDelete).toHaveLength(0);
  });

  it("keeps the REST push path off curated sources", async () => {
    const { source } = await seedCurated();
    await expect(
      upsertPushDocumentRaw(source.id, { externalId: "x", text: "y" }),
    ).rejects.toThrow();
  });

  it("imports an OKF bundle with forward references (two-pass)", async () => {
    const { source } = await seedCurated();
    const zip = new JSZip();
    zip.file("topics/a.md", "---\ntype: Service\n---\nSee [b](/topics/b.md).");
    zip.file("topics/b.md", "---\ntype: Service\n---\nThe B document.");
    zip.file("index.md", "---\nokf_version: '0.1'\n---\n# Bundle");
    const bytes = await zip.generateAsync({ type: "uint8array" });

    const result = await importCuratedBundle(source.id, bytes);
    expect(result.upserted).toHaveLength(2);
    expect(result.deleted).toHaveLength(0);

    const a = await getCuratedDoc(source.id, "topics/a");
    const b = await getCuratedDoc(source.id, "topics/b");
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();

    const rel = await db
      .select()
      .from(sourceDocumentRelation)
      .where(eq(sourceDocumentRelation.parentDocumentId, a!.id));
    expect(rel[0]?.childDocumentId).toBe(b!.id);

    // Re-importing without a.md sweeps it away.
    const zip2 = new JSZip();
    zip2.file("topics/b.md", "---\ntype: Service\n---\nThe B document.");
    const bytes2 = await zip2.generateAsync({ type: "uint8array" });
    const result2 = await importCuratedBundle(source.id, bytes2);
    expect(result2.deleted.map((d) => d.conceptId)).toContain("topics/a");
    expect(await getCuratedDoc(source.id, "topics/a")).toBeNull();
  });

  it("renames a doc, preserving the row id (backlinks survive)", async () => {
    const { source } = await seedCurated();
    const b = await save(source.id, "b", { type: "Service" }, "B body.");
    const result = await renameCuratedDoc(source.id, "b", "c");
    expect(result.kind).toBe("renamed");
    if (result.kind === "renamed") expect(result.docId).toBe(b.id);
    expect(await getCuratedDoc(source.id, "b")).toBeNull();
    const moved = await getCuratedDoc(source.id, "c");
    expect(moved?.id).toBe(b.id);

    // Collision is rejected.
    await save(source.id, "d", { type: "Service" }, "D body.");
    expect((await renameCuratedDoc(source.id, "c", "d")).kind).toBe("collision");
  });

  it("indexes a body-less stub to ready (empty OKF concept)", async () => {
    const { source } = await seedCurated();
    const embedder = deterministicEmbedder(DIM, "curated-provider");
    const stub = await upsertCuratedDoc(source.id, {
      conceptId: "stub",
      frontmatter: { type: "Service", title: "Stub" } as never,
      body: "",
    });
    await ingest(source.id, embedder);
    const [row] = await db.select().from(sourceDocument).where(eq(sourceDocument.id, stub.id));
    expect(row?.status).toBe("ready");
    const chunks = await db.select().from(chunk).where(eq(chunk.sourceDocumentId, stub.id));
    expect(chunks.length).toBeGreaterThanOrEqual(1);
  });

  it("tombstones the old DCAT path on rename", async () => {
    const { source } = await seedCurated();
    await recordCuratedRenameTombstone(
      { collectionId: source.collectionId, dataSourceId: source.id, sourceSlug: source.slug },
      "services/old",
    );
    const rows = await db.select().from(dcatChange).where(eq(dcatChange.op, "delete"));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.path).toEqual(["curated", source.slug, "services", "old.md"]);
  });
});
