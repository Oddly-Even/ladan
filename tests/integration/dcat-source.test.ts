/**
 * The DCAT consumer (`crawlType = "dcat"`) through `processCrawlRun` against
 * a fixture server:
 *
 *   1. Snapshot harvest — one `feed_entry` document per dcat:Dataset
 *      (provider "dcat"), dcterms dates on the first-class date columns,
 *      distributions discovered as file links, sync state persisted.
 *   2. Conditional GET — an unchanged catalog answers 304 and the run
 *      touches nothing (and must not prune).
 *   3. Re-harvest — a changed dataset re-indexes, a vanished dataset is
 *      pruned (snapshot is authoritative), the unchanged one is kept.
 *   4. Feed mode — a DCAT-AP Feeds (TriG) stream is auto-detected; members
 *      apply incrementally, the cursor advances, replay is a no-op, and an
 *      as:Delete tombstone removes the document.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { crawlRun, crawlSource, dataSource, sourceDocument } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createCrawlSourceForCollection } from "@/lib/sources/crawl-sources";
import { enqueueRunOrThrow } from "@/lib/sources/crawl-runs";
import { processCrawlRun } from "@/lib/indexer/process-run";
import { closeQueueConnections } from "@/lib/queue/queues";

import { deterministicEmbedder } from "../helpers/deterministic-embedder";
import { startFixtureServer, type FixtureServer } from "../helpers/fixture-server";

const DIM = 1536;

let fixtures: FixtureServer;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE collection, embedding_model, embedding_cache, provider_credential, crawl_source,
        crawl_run, data_source, source_document, chunk, uploaded_file, dcat_change
        RESTART IDENTITY CASCADE`,
  );
});

afterEach(async () => {
  await fixtures?.close();
});

function catalogTurtle(datasets: Array<{ slug: string; title: string; modified: string }>): string {
  const dsBlocks = datasets
    .map(
      (d) => `
<https://data.example.test/dataset/${d.slug}> a dcat:Dataset ;
  dct:title "${d.title}"@sv ;
  dct:description "Beskrivning av ${d.title}"@sv ;
  dct:publisher <https://data.example.test/org> ;
  dct:issued "2026-01-01T00:00:00Z"^^xsd:dateTime ;
  dct:modified "${d.modified}"^^xsd:dateTime ;
  dcat:keyword "statistik"@sv ;
  dcat:distribution <https://data.example.test/dist/${d.slug}> .
<https://data.example.test/dist/${d.slug}> a dcat:Distribution ;
  dct:format <http://publications.europa.eu/resource/authority/file-type/CSV> ;
  dcat:downloadURL <${"FIXTURE_URL"}/files/${d.slug}.csv> ;
  dcat:accessURL <${"FIXTURE_URL"}/files/${d.slug}.csv> .`,
    )
    .join("\n");
  return `@prefix dcat: <http://www.w3.org/ns/dcat#> .
@prefix dct: <http://purl.org/dc/terms/> .
@prefix foaf: <http://xmlns.com/foaf/0.1/> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

<https://data.example.test/catalog> a dcat:Catalog ;
  dct:title "Testkatalog"@sv ;
  dct:description "Katalog"@sv ;
  dct:publisher <https://data.example.test/org> ;
  dcat:dataset ${datasets.map((d) => `<https://data.example.test/dataset/${d.slug}>`).join(", ")} .

<https://data.example.test/org> a foaf:Agent ;
  foaf:name "Testmyndigheten" ;
  dct:type <http://purl.org/adms/publishertype/NationalAuthority> .
${dsBlocks}
`;
}

async function setupDcatSource(catalogPath = "/catalog.ttl") {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "dcat-cred",
    apiKey: "sk-test-dcat-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "dcat-model",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  const col = await createCollection({
    slug: "dcat-coll",
    name: "DCAT",
    embeddingModelId: model.id,
  });
  const { source } = await createCrawlSourceForCollection(col.slug, {
    url: `${fixtures.url}${catalogPath}`,
    crawlType: "dcat",
    depth: 0,
  });
  const [ds] = await db
    .select({ id: dataSource.id })
    .from(dataSource)
    .where(eq(dataSource.crawlSourceId, source.id))
    .limit(1);
  return { col, source, dataSourceId: ds!.id };
}

async function runOnce(sourceId: string) {
  const run = await enqueueRunOrThrow(sourceId);
  await processCrawlRun(run.id, {
    embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
  });
  const [row] = await db.select().from(crawlRun).where(eq(crawlRun.id, run.id)).limit(1);
  return row!;
}

async function datasetDocs(dataSourceId: string) {
  return db
    .select({
      externalId: sourceDocument.externalId,
      kind: sourceDocument.kind,
      title: sourceDocument.title,
      publishedAt: sourceDocument.publishedAt,
      modifiedAt: sourceDocument.modifiedAt,
      metadata: sourceDocument.metadata,
      lastSeenCrawlRunId: sourceDocument.lastSeenCrawlRunId,
    })
    .from(sourceDocument)
    .where(
      and(eq(sourceDocument.dataSourceId, dataSourceId), eq(sourceDocument.kind, "feed_entry")),
    )
    .orderBy(sourceDocument.externalId);
}

async function loadDcatState(sourceId: string) {
  const [row] = await db
    .select({ dcatState: crawlSource.dcatState })
    .from(crawlSource)
    .where(eq(crawlSource.id, sourceId))
    .limit(1);
  return row?.dcatState ?? null;
}

describe("dcat snapshot source", () => {
  it("harvests datasets, honors 304, re-indexes changes, prunes removals", async () => {
    fixtures = await startFixtureServer([]);
    const turtle = (datasets: Array<{ slug: string; title: string; modified: string }>) =>
      catalogTurtle(datasets).replaceAll("FIXTURE_URL", fixtures.url);

    const v1 = [
      { slug: "befolkning", title: "Befolkning", modified: "2026-02-01T00:00:00Z" },
      { slug: "skolor", title: "Skolor", modified: "2026-03-01T00:00:00Z" },
    ];
    fixtures.setFixtures([
      {
        path: "/catalog.ttl",
        title: "catalog",
        bodyHtml: "",
        contentType: "text/turtle",
        rawBody: turtle(v1),
        etag: '"v1"',
      },
    ]);

    const { source, dataSourceId } = await setupDcatSource();
    const run1 = await runOnce(source.id);
    expect(run1.status).toBe("completed");
    expect(run1.pagesCount).toBe(2);

    let docs = await datasetDocs(dataSourceId);
    expect(docs.map((d) => d.title)).toEqual(["Befolkning", "Skolor"]);
    expect(docs.every((d) => d.kind === "feed_entry")).toBe(true);
    expect(docs.every((d) => (d.metadata as { provider?: string })?.provider === "dcat")).toBe(
      true,
    );
    expect(docs[0]!.publishedAt?.toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(docs[0]!.modifiedAt?.toISOString()).toBe("2026-02-01T00:00:00.000Z");
    const meta = docs[0]!.metadata as { distributions: Array<{ mediaType: string | null }> };
    expect(meta.distributions[0]?.mediaType).toBe("text/csv");

    let state = await loadDcatState(source.id);
    expect(state?.streamKind).toBe("snapshot");
    expect(state?.etag).toBe('"v1"');
    expect(state?.counts).toEqual({ datasets: 2, distributions: 2 });
    expect(state?.lastSuccessAt).toBeTruthy();

    // 304 — nothing changes, nothing is pruned.
    const run2 = await runOnce(source.id);
    expect(run2.status).toBe("completed");
    expect(run2.pagesCount).toBe(0);
    expect((await datasetDocs(dataSourceId)).length).toBe(2);

    // v2: Befolkning changed, Skolor removed.
    fixtures.setFixtures([
      {
        path: "/catalog.ttl",
        title: "catalog",
        bodyHtml: "",
        contentType: "text/turtle",
        rawBody: turtle([
          { slug: "befolkning", title: "Befolkning 2026", modified: "2026-06-01T00:00:00Z" },
        ]),
        etag: '"v2"',
      },
    ]);
    const run3 = await runOnce(source.id);
    expect(run3.status).toBe("completed");

    docs = await datasetDocs(dataSourceId);
    expect(docs.map((d) => d.title)).toEqual(["Befolkning 2026"]);
    state = await loadDcatState(source.id);
    expect(state?.etag).toBe('"v2"');
  });

  it("renders dataset series and standalone data services", async () => {
    fixtures = await startFixtureServer([]);
    fixtures.setFixtures([
      {
        path: "/catalog.ttl",
        title: "catalog",
        bodyHtml: "",
        contentType: "text/turtle",
        rawBody: `@prefix dcat: <http://www.w3.org/ns/dcat#> .
@prefix dct: <http://purl.org/dc/terms/> .

<https://data.example.test/series/befolkning> a dcat:DatasetSeries ;
  dct:title "Befolkningsserie"@sv ;
  dct:description "Serie"@sv .

<https://data.example.test/service/dokument> a dcat:DataService ;
  dct:title "Dokument-API"@sv ;
  dct:description "REST-API"@sv ;
  dcat:endpointURL <https://api.example.test/dokument/v1> ;
  dcat:endpointDescription <https://api.example.test/dokument/openapi.json> .
`,
      },
    ]);

    const { source, dataSourceId } = await setupDcatSource();
    const run = await runOnce(source.id);
    expect(run.status).toBe("completed");
    expect(run.pagesCount).toBe(2);

    const docs = await datasetDocs(dataSourceId);
    expect(docs.map((d) => d.title).sort()).toEqual(["Befolkningsserie", "Dokument-API"]);
    const service = docs.find((d) => d.title === "Dokument-API")!;
    const meta = service.metadata as { endpointUrl: string | null };
    expect(meta.endpointUrl).toBe("https://api.example.test/dokument/v1");
  });
});

describe("dcat feed source", () => {
  const AS = "https://www.w3.org/ns/activitystreams#";

  function feedTrig(
    members: Array<{
      id: string;
      type: "Create" | "Update" | "Delete";
      entity: string;
      published: string;
      payloadTitle?: string;
    }>,
  ): string {
    const memberRefs = members.map((m) => `<urn:act:${m.id}>`).join(", ");
    const blocks = members
      .map((m) => {
        const head = `<urn:act:${m.id}> a as:${m.type} ;
  as:object <${m.entity}> ;
  as:published "${m.published}"^^xsd:dateTime .`;
        if (m.type === "Delete") return head;
        return `${head}
<urn:act:${m.id}> {
  <${m.entity}> a dcat:Dataset ;
    dct:title "${m.payloadTitle}"@sv ;
    dct:description "Beskrivning"@sv ;
    dct:modified "${m.published}"^^xsd:dateTime .
}`;
      })
      .join("\n");
    return `@prefix as: <${AS}> .
@prefix ldes: <https://w3id.org/ldes#> .
@prefix tree: <https://w3id.org/tree#> .
@prefix dcat: <http://www.w3.org/ns/dcat#> .
@prefix dct: <http://purl.org/dc/terms/> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

<#stream> a ldes:EventStream ;
  ldes:timestampPath as:published ;
  ldes:versionOfPath as:object ;
  tree:view <> ;
  tree:member ${memberRefs} .
${blocks}
`;
  }

  it("auto-detects the stream, applies events incrementally, and handles tombstones", async () => {
    fixtures = await startFixtureServer([]);
    fixtures.setFixtures([
      {
        path: "/feed",
        title: "feed",
        bodyHtml: "",
        contentType: "application/trig",
        rawBody: feedTrig([
          {
            id: "1",
            type: "Create",
            entity: "https://data.example.test/dataset/a",
            published: "2026-06-01T10:00:00Z",
            payloadTitle: "Dataset A",
          },
        ]),
      },
    ]);

    const { source, dataSourceId } = await setupDcatSource("/feed");
    const run1 = await runOnce(source.id);
    expect(run1.status).toBe("completed");
    expect(run1.pagesCount).toBe(1);

    let docs = await datasetDocs(dataSourceId);
    expect(docs.map((d) => d.title)).toEqual(["Dataset A"]);
    let state = await loadDcatState(source.id);
    expect(state?.streamKind).toBe("dcat-ap-feed");
    expect(state?.feedCursor).toBe("2026-06-01T10:00:00Z");

    // Replay: same feed, cursor filters everything out, doc untouched.
    const run2 = await runOnce(source.id);
    expect(run2.pagesCount).toBe(0);
    expect((await datasetDocs(dataSourceId)).length).toBe(1);

    // Update + a second dataset.
    fixtures.setFixtures([
      {
        path: "/feed",
        title: "feed",
        bodyHtml: "",
        contentType: "application/trig",
        rawBody: feedTrig([
          {
            id: "2",
            type: "Update",
            entity: "https://data.example.test/dataset/a",
            published: "2026-06-02T10:00:00Z",
            payloadTitle: "Dataset A v2",
          },
          {
            id: "3",
            type: "Create",
            entity: "https://data.example.test/dataset/b",
            published: "2026-06-02T11:00:00Z",
            payloadTitle: "Dataset B",
          },
        ]),
      },
    ]);
    await runOnce(source.id);
    docs = await datasetDocs(dataSourceId);
    expect(docs.map((d) => d.title).sort()).toEqual(["Dataset A v2", "Dataset B"]);
    state = await loadDcatState(source.id);
    expect(state?.feedCursor).toBe("2026-06-02T11:00:00Z");

    // Tombstone deletes A; B must survive (feed mode never prunes unseen).
    fixtures.setFixtures([
      {
        path: "/feed",
        title: "feed",
        bodyHtml: "",
        contentType: "application/trig",
        rawBody: feedTrig([
          {
            id: "4",
            type: "Delete",
            entity: "https://data.example.test/dataset/a",
            published: "2026-06-03T10:00:00Z",
          },
        ]),
      },
    ]);
    await runOnce(source.id);
    docs = await datasetDocs(dataSourceId);
    expect(docs.map((d) => d.title)).toEqual(["Dataset B"]);
  });
});
