/**
 * Tag / format / metadata search filters + the grant tag slice semantics.
 *
 * One collection holds two crawled pages (one whose crawl source carries the
 * `bygglov` content tag) and two pushed documents (one tagged `avgifter` in the
 * payload, one carrying `{"department": "miljö"}` metadata). Verifies:
 *   - source-level tags make content filterable with zero per-document tags
 *     (the doc ∪ owning-source union),
 *   - document-level payload tags filter (and the union spans both grains),
 *   - the tag ceiling ANDs with the caller set (narrow-only; disjoint = empty),
 *   - metadata jsonb containment and format families,
 *   - a tag-only re-push is `unchanged` yet still applies tags, and unapproved
 *     keys soft-drop into `ignoredTags`.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createCrawlSourceForCollection } from "@/lib/sources/crawl-sources";
import { createPushDataSourceForCollection } from "@/lib/data-sources/data-sources";
import { upsertPushDocumentRaw } from "@/lib/data-sources/documents";
import { processPushIngest } from "@/lib/data-sources/process-push-ingest";
import { enqueueRunOrThrow as enqueueRun } from "@/lib/sources/crawl-runs";
import { processCrawlRun } from "@/lib/indexer/process-run";
import { searchKnowledge, type SearchDeps } from "@/lib/mcp/search-service";
import { addResourceTags } from "@/lib/resource-tags";
import { upsertVocabulary } from "@/lib/tag-vocabulary";
import { listDocumentTags } from "@/lib/document-tags";
import { browseDocuments } from "@/lib/mcp/tools/browse-documents";
import { reconcileCollection } from "../helpers/reconcile";
import { closeQueueConnections } from "@/lib/queue/queues";
import { closeReconcileQueueConnections } from "@/lib/queue/reconcile-queue";
import { closeFileIngestQueueConnections } from "@/lib/queue/file-ingest-queue";
import { deterministicEmbedder } from "../helpers/deterministic-embedder";
import { startFixtureServer, type FixtureServer } from "../helpers/fixture-server";

const DIM = 32;

let fixtureServer: FixtureServer;
let collectionId: string;
let pushSourceId: string;

const deps: SearchDeps = {
  embedQuery: async (_collectionId: string, q: string) => {
    const out = await deterministicEmbedder(DIM).doEmbed({ values: [q] });
    const first = out.embeddings[0];
    if (!first) throw new Error("no embedding");
    return first;
  },
};

afterAll(async () => {
  if (fixtureServer) await fixtureServer.close();
  await closeReconcileQueueConnections();
  await closeFileIngestQueueConnections();
  await closeQueueConnections();
});

beforeAll(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, collection, collection_embedding_model, embedding_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, source_document_tag, resource_tag, tag_vocabulary, chunk RESTART IDENTITY CASCADE`,
  );
  // Approved vocabulary — the only assignable keys. `hemlig` stays unapproved
  // (candidate) to exercise the soft-drop path.
  await upsertVocabulary([
    { key: "bygglov", label: "Bygglov", status: "approved" },
    { key: "avgifter", label: "Avgifter", status: "approved" },
    { key: "hemlig", label: "Hemlig", status: "candidate" },
  ]);

  fixtureServer = await startFixtureServer([
    {
      path: "/bygglov",
      title: "Bygglov i kommunen",
      bodyHtml: "<p>Ansökan om bygglov för attefallshus lämnas till byggnadsnämnden.</p>",
    },
    {
      path: "/oppettider",
      title: "Öppettider",
      bodyHtml: "<p>Stadshuset har öppet vardagar. Bygglov nämns inte här i taggform.</p>",
    },
  ]);
  const cred = await createProviderCredential({
    kind: "openai",
    label: "filter-cred",
    apiKey: "sk-test-filters-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "filter-model",
    providerCredentialId: cred.id,
    modelName: "fake-embed-filters",
    dim: DIM,
    chunkSize: 64,
    chunkOverlap: 0,
  });
  const col = await createCollection({
    slug: "filter-coll",
    name: "Filter",
    embeddingModelId: model.id,
  });
  collectionId = col.id;

  // Crawl the two pages; tag only the bygglov crawl source (source grain).
  for (const path of ["/bygglov", "/oppettider"]) {
    const { source } = await createCrawlSourceForCollection(col.slug, {
      url: `${fixtureServer.url}${path}`,
      crawlType: "crawl",
      depth: 0,
    });
    if (path === "/bygglov") {
      await addResourceTags([
        {
          resourceType: "crawl_source",
          resourceId: source.id,
          key: "bygglov",
          label: "Bygglov",
          scope: "content",
        },
      ]);
    }
    const run = await enqueueRun(source.id);
    await processCrawlRun(run.id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider-filters"),
    });
  }

  // Push two documents: one payload-tagged, one metadata-bearing.
  const pushSource = await createPushDataSourceForCollection(col.slug, { name: "Intranät" });
  pushSourceId = pushSource.id;
  await upsertPushDocumentRaw(pushSourceId, {
    externalId: "taxa-2026",
    title: "Taxa för bygglov 2026",
    markdown: "Avgiften för bygglov är 12 000 kronor från januari.",
    tags: ["avgifter"],
  });
  await upsertPushDocumentRaw(pushSourceId, {
    externalId: "miljo-rutin",
    title: "Rutin miljötillsyn",
    text: "Tillsynen av miljöfarlig verksamhet planeras per kalenderår.",
    metadata: { department: "miljö" },
  });
  await processPushIngest(pushSourceId, {
    embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider-filters"),
  });

  await reconcileCollection(col.id);
});

describe("tag filter (doc ∪ owning source)", () => {
  it("matches via a source-level tag with zero per-document tag rows", async () => {
    const hits = await searchKnowledge(
      { collectionIds: [collectionId], query: "bygglov", topK: 10, tags: ["bygglov"] },
      deps,
    );
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((h) => h.source_url.endsWith("/bygglov"))).toBe(true);
  });

  it("matches via a document-level payload tag, and the union spans both grains", async () => {
    const docHits = await searchKnowledge(
      { collectionIds: [collectionId], query: "avgift bygglov", topK: 10, tags: ["avgifter"] },
      deps,
    );
    expect(docHits.length).toBeGreaterThan(0);
    expect(docHits.every((h) => h.title === "Taxa för bygglov 2026")).toBe(true);

    const union = await searchKnowledge(
      {
        collectionIds: [collectionId],
        query: "bygglov",
        topK: 10,
        tags: ["bygglov", "avgifter"],
      },
      deps,
    );
    const titles = new Set(union.map((h) => h.title));
    expect(titles.has("Bygglov i kommunen")).toBe(true);
    expect(titles.has("Taxa för bygglov 2026")).toBe(true);
    expect(titles.has("Öppettider")).toBe(false);
  });

  it("returns untagged content only when no tag filter is set", async () => {
    const hits = await searchKnowledge(
      { collectionIds: [collectionId], query: "öppettider stadshuset", topK: 10 },
      deps,
    );
    expect(hits.some((h) => h.source_url.endsWith("/oppettider"))).toBe(true);
  });
});

describe("tag ceiling composition (narrow-only)", () => {
  it("caller narrows within the ceiling", async () => {
    const hits = await searchKnowledge(
      {
        collectionIds: [collectionId],
        query: "bygglov",
        topK: 10,
        tagCeiling: ["bygglov", "avgifter"],
        tags: ["bygglov"],
      },
      deps,
    );
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((h) => h.source_url.endsWith("/bygglov"))).toBe(true);
  });

  it("a caller set disjoint from the ceiling returns nothing", async () => {
    const hits = await searchKnowledge(
      {
        collectionIds: [collectionId],
        query: "bygglov",
        topK: 10,
        tagCeiling: ["avgifter"],
        tags: ["bygglov"],
      },
      deps,
    );
    expect(hits).toHaveLength(0);
  });
});

describe("metadata and format filters", () => {
  it("metadata containment matches only documents carrying every pair", async () => {
    const hits = await searchKnowledge(
      {
        collectionIds: [collectionId],
        query: "tillsyn miljö",
        topK: 10,
        metadata: { department: "miljö" },
      },
      deps,
    );
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((h) => h.title === "Rutin miljötillsyn")).toBe(true);

    const none = await searchKnowledge(
      {
        collectionIds: [collectionId],
        query: "tillsyn miljö",
        topK: 10,
        metadata: { department: "kultur" },
      },
      deps,
    );
    expect(none).toHaveLength(0);
  });

  it("format families map to mime types (html vs markdown vs text)", async () => {
    const html = await searchKnowledge(
      { collectionIds: [collectionId], query: "bygglov", topK: 10, formats: ["html"] },
      deps,
    );
    expect(html.length).toBeGreaterThan(0);
    expect(html.every((h) => h.source_url.includes(fixtureServer.url))).toBe(true);

    const markdown = await searchKnowledge(
      { collectionIds: [collectionId], query: "avgift bygglov", topK: 10, formats: ["markdown"] },
      deps,
    );
    expect(markdown.length).toBeGreaterThan(0);
    expect(markdown.every((h) => h.title === "Taxa för bygglov 2026")).toBe(true);

    const text = await searchKnowledge(
      { collectionIds: [collectionId], query: "tillsyn miljö", topK: 10, formats: ["text"] },
      deps,
    );
    expect(text.every((h) => h.title === "Rutin miljötillsyn")).toBe(true);
  });
});

describe("browse_documents tag/format filters", () => {
  it("counts the whole matching set under a tag filter", async () => {
    const result = await browseDocuments({
      collectionIds: [collectionId],
      types: undefined,
      tags: ["bygglov", "avgifter"],
      limit: 20,
      offset: 0,
    });
    const titles = result.documents.map((d) => d.title);
    expect(result.total_count).toBe(2);
    expect(titles).toContain("Bygglov i kommunen");
    expect(titles).toContain("Taxa för bygglov 2026");
  });

  it("intersects the tag ceiling with the caller set", async () => {
    const result = await browseDocuments({
      collectionIds: [collectionId],
      types: undefined,
      tagCeiling: ["avgifter"],
      tags: ["bygglov"],
      limit: 20,
      offset: 0,
    });
    expect(result.total_count).toBe(0);
  });
});

describe("push tag write semantics", () => {
  it("an unchanged re-push still replaces tags and echoes ignored keys", async () => {
    // Identical content ⇒ `unchanged`, but the new tag set (incl. an unapproved
    // key) must still land: `hemlig` is dropped + echoed, `bygglov` applied.
    const outcome = await upsertPushDocumentRaw(pushSourceId, {
      externalId: "taxa-2026",
      title: "Taxa för bygglov 2026",
      markdown: "Avgiften för bygglov är 12 000 kronor från januari.",
      tags: ["bygglov", "hemlig"],
    });
    expect(outcome.kind).toBe("unchanged");
    expect(outcome.ignoredTags).toEqual(["hemlig"]);

    const rows = await listDocumentTags([outcome.id]);
    expect(rows.map((r) => r.key).sort()).toEqual(["bygglov"]);
    expect(rows.every((r) => r.kind === "system")).toBe(true);
  });

  it("omitting tags leaves existing rows untouched", async () => {
    const outcome = await upsertPushDocumentRaw(pushSourceId, {
      externalId: "taxa-2026",
      title: "Taxa för bygglov 2026",
      markdown: "Avgiften för bygglov är 12 000 kronor från januari.",
    });
    expect(outcome.kind).toBe("unchanged");
    expect(outcome.ignoredTags).toBeUndefined();
    const rows = await listDocumentTags([outcome.id]);
    expect(rows.map((r) => r.key)).toEqual(["bygglov"]);
  });
});
