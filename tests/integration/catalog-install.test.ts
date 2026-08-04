/**
 * `installCatalogSourceCommand` — the /open-data install flow:
 *
 *   1. Entry install with no target space auto-mints the per-provider
 *      collection (default embedding model, `catalog` system tag, paired
 *      knowledge endpoint) and stamps the crawl source with the
 *      `catalog:<entryId>` provenance tag.
 *   2. A second install of the same entry reuses both the collection and the
 *      source (URL dedup) — no duplicates, tag re-stamp is a no-op.
 *   3. Dataset installs create a `kind="dataset"` source with the provider
 *      config and enqueue the first pull.
 *   4. E-service installs create a `crawlType="open_eplatform"` source with
 *      the `open_eplatform` tag.
 *   5. Installing into an explicitly picked space skips the mint.
 *   6. A viewer (read-only) actor is denied; audit rows exist for the mint
 *      and the install.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import {
  auditLog,
  collection,
  crawlSource,
  dataSource,
  mcpServer,
  resourceTag,
  sourceDocument,
} from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { authzFromActor } from "@/lib/auth/authz-context";
import { installCatalogSourceCommand } from "@/lib/commands/source-catalog";
import { closeQueueConnections, crawlQueue } from "@/lib/queue/queues";
import { fileIngestQueue } from "@/lib/queue/file-ingest-queue";
import { enqueueRunOrThrow } from "@/lib/sources/crawl-runs";
import { processCrawlRun } from "@/lib/indexer/process-run";
import { deterministicEmbedder } from "../helpers/deterministic-embedder";
import { startFixtureServer } from "../helpers/fixture-server";
// Side-effect: register templates (collection mint pairs a knowledge endpoint).
import "@/mcp-templates";

const DIM = 1536;

const operator = () =>
  authzFromActor({
    kind: "operator",
    userId: "00000000-0000-0000-0000-000000000001",
    role: "admin",
  });

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, collection, embedding_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk, uploaded_file, resource_tag, audit_log RESTART IDENTITY CASCADE`,
  );
  const schedulers = await crawlQueue().getJobSchedulers();
  for (const s of schedulers) {
    await crawlQueue().removeJobScheduler(s.key);
  }
});

/** The mint path needs a deployment-default embedding model. */
async function defaultModel() {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "catalog-cred",
    apiKey: "sk-test-catalog-XXXX",
  });
  return createEmbeddingModel({
    name: "catalog-model",
    providerCredentialId: cred.id,
    modelName: "fake-embed-1536",
    dim: DIM,
  });
}

async function tagsFor(resourceType: "collection" | "crawl_source", resourceId: string) {
  return db
    .select()
    .from(resourceTag)
    .where(and(eq(resourceTag.resourceType, resourceType), eq(resourceTag.resourceId, resourceId)));
}

describe("installCatalogSourceCommand", () => {
  it("entry install auto-mints the tagged provider space and stamps catalog provenance", async () => {
    await defaultModel();

    const result = await installCatalogSourceCommand(operator(), {
      kind: "entry",
      entryId: "boverket-pbl-kunskapsbanken",
      runNow: false,
    });

    expect(result.minted).toBe(true);
    expect(result.collectionSlug).toBe("boverket");

    const [col] = await db.select().from(collection).where(eq(collection.slug, "boverket"));
    expect(col?.name).toBe("Boverket");
    const colTags = await tagsFor("collection", col!.id);
    expect(colTags.some((t) => t.key === "catalog" && t.kind === "system")).toBe(true);

    const [source] = await db.select().from(crawlSource).where(eq(crawlSource.id, result.sourceId));
    expect(source?.crawlType).toBe("crawl");
    const sourceTags = await tagsFor("crawl_source", source!.id);
    expect(
      sourceTags.some(
        (t) => t.key === "catalog:boverket-pbl-kunskapsbanken" && t.kind === "system",
      ),
    ).toBe(true);

    const audits = await db
      .select({ action: auditLog.action, params: auditLog.params })
      .from(auditLog);
    const actions = audits.map((a) => a.action);
    expect(actions).toContain("admin.collection.create");
    expect(actions).toContain("admin.crawl_source.create");
  });

  it("re-installing the same entry reuses the collection and the source", async () => {
    await defaultModel();
    const first = await installCatalogSourceCommand(operator(), {
      kind: "entry",
      entryId: "riksdagen-sfs",
      runNow: false,
    });
    const second = await installCatalogSourceCommand(operator(), {
      kind: "entry",
      entryId: "riksdagen-sfs",
      runNow: false,
    });

    expect(second.minted).toBe(false);
    expect(second.sourceId).toBe(first.sourceId);
    const collections = await db.select().from(collection).where(eq(collection.slug, "riksdagen"));
    expect(collections.length).toBe(1);
    const sourceTags = await tagsFor("crawl_source", first.sourceId);
    expect(sourceTags.filter((t) => t.key === "catalog:riksdagen-sfs").length).toBe(1);
  });

  it("dataset install creates a kind=dataset source with provider config and enqueues a pull", async () => {
    await defaultModel();
    const result = await installCatalogSourceCommand(operator(), {
      kind: "dataset",
      entryId: "kolada-kpi",
      name: "Kolada KPIs",
      municipalityCodes: ["1440"],
      kpiGroupIds: ["G1"],
      refreshIntervalMinutes: 24 * 60,
      runNow: true,
    });

    const [source] = await db.select().from(dataSource).where(eq(dataSource.id, result.sourceId));
    expect(source?.kind).toBe("dataset");
    expect(source?.config).toMatchObject({
      provider: "kolada",
      catalogEntryId: "kolada-kpi",
      municipalityCodes: ["1440"],
    });
    expect(result.collectionSlug).toBe("kolada-rka");

    // The installed data is tabular only — the paired knowledge endpoint must
    // expose the dataset tools or the space would be unreachable over MCP.
    const [paired] = await db
      .select()
      .from(mcpServer)
      .where(eq(mcpServer.slug, "knowledge-kolada-rka"));
    expect(paired?.parameterValues).toMatchObject({ enable_tabular: true });
    const audits = await db.select({ action: auditLog.action }).from(auditLog);
    expect(audits.map((a) => a.action)).toContain("admin.mcp_server.update");

    const job = await fileIngestQueue().getJob(`dataset-pull-${result.sourceId}`);
    expect(job).toBeTruthy();
    await job!.remove();
  });

  it("dataset install into a picked space enables dataset tools on its paired endpoint", async () => {
    const model = await defaultModel();
    const picked = await createCollection({
      slug: "my-data-space",
      name: "My data space",
      embeddingModelId: model.id,
    });

    const result = await installCatalogSourceCommand(operator(), {
      kind: "dataset",
      entryId: "kolada-kpi",
      name: "Kolada KPIs",
      collectionSlug: picked.slug,
      municipalityCodes: ["1440"],
      kpiGroupIds: ["G1"],
      refreshIntervalMinutes: 24 * 60,
      runNow: false,
    });

    expect(result.minted).toBe(false);
    const [paired] = await db
      .select()
      .from(mcpServer)
      .where(eq(mcpServer.slug, "knowledge-my-data-space"));
    expect(paired?.parameterValues).toMatchObject({ enable_tabular: true });

    await (await fileIngestQueue().getJob(`dataset-pull-${result.sourceId}`))?.remove();
  });

  it("scb dataset install builds the scb config blob without cross-provider fields", async () => {
    await defaultModel();
    const result = await installCatalogSourceCommand(operator(), {
      kind: "dataset",
      entryId: "scb-statistikdatabasen",
      name: "SCB befolkning",
      tableIds: ["TAB1267"],
      municipalityCodes: ["0180"],
      refreshIntervalMinutes: 7 * 24 * 60,
      runNow: true,
    });

    expect(result.collectionSlug).toBe("scb");
    const [source] = await db.select().from(dataSource).where(eq(dataSource.id, result.sourceId));
    expect(source?.kind).toBe("dataset");
    expect(source?.config).toEqual({
      provider: "scb",
      catalogEntryId: "scb-statistikdatabasen",
      tableIds: ["TAB1267"],
      municipalityCodes: ["0180"],
      refreshIntervalMinutes: 7 * 24 * 60,
    });

    const [paired] = await db.select().from(mcpServer).where(eq(mcpServer.slug, "knowledge-scb"));
    expect(paired?.parameterValues).toMatchObject({ enable_tabular: true });

    await (await fileIngestQueue().getJob(`dataset-pull-${result.sourceId}`))?.remove();
  });

  it("socialstyrelsen dataset install carries subject + filters and nothing else", async () => {
    await defaultModel();
    const result = await installCatalogSourceCommand(operator(), {
      kind: "dataset",
      entryId: "socialstyrelsen-statistikdatabasen",
      name: "Amningsstatistik",
      subject: "amning",
      filters: { region: [0, 1], matt: [2] },
      refreshIntervalMinutes: 30 * 24 * 60,
      runNow: true,
    });

    expect(result.collectionSlug).toBe("socialstyrelsen");
    const [source] = await db.select().from(dataSource).where(eq(dataSource.id, result.sourceId));
    expect(source?.config).toEqual({
      provider: "socialstyrelsen",
      catalogEntryId: "socialstyrelsen-statistikdatabasen",
      subject: "amning",
      filters: { region: [0, 1], matt: [2] },
      refreshIntervalMinutes: 30 * 24 * 60,
    });

    await (await fileIngestQueue().getJob(`dataset-pull-${result.sourceId}`))?.remove();
  });

  it("eservice install creates an open_eplatform source with the open_eplatform tag", async () => {
    await defaultModel();
    const result = await installCatalogSourceCommand(operator(), {
      kind: "eservice",
      url: "https://sjalvservice.ale.se",
      name: "Ale kommun",
      runNow: false,
    });

    expect(result.collectionSlug).toBe("e-tjanster-ale-kommun");
    const [source] = await db.select().from(crawlSource).where(eq(crawlSource.id, result.sourceId));
    expect(source?.crawlType).toBe("open_eplatform");
    const sourceTags = await tagsFor("crawl_source", source!.id);
    expect(sourceTags.some((t) => t.key === "open_eplatform" && t.kind === "system")).toBe(true);
  });

  it("dataportal install derives the metadata URL, mints per publisher, and harvests", async () => {
    await defaultModel();
    const fixtures = await startFixtureServer([]);
    process.env.DATAPORTAL_BASE_URL = fixtures.url;
    try {
      fixtures.setFixtures([
        {
          // The fixture server matches the full request URL incl. query string.
          path: "/store/61/metadata/6752?recursive=dcat&format=text/turtle",
          title: "metadata",
          bodyHtml: "",
          contentType: "text/turtle",
          rawBody: `@prefix dcat: <http://www.w3.org/ns/dcat#> .
@prefix dct: <http://purl.org/dc/terms/> .
@prefix foaf: <http://xmlns.com/foaf/0.1/> .

<https://api.sundsvall.se/Garbage/datasets/dcat#dataset> a dcat:Dataset ;
  dct:title "Sopschema Sundsvall"@sv ;
  dct:description "Schemalagd sophämtning."@sv ;
  dct:publisher <http://dataportal.se/organisation/SE2120002411> ;
  dct:conformsTo <https://api.sundsvall.se/Garbage/api-docs> ;
  dcat:distribution <https://api.sundsvall.se/Garbage/datasets/dcat/distribution> .

<http://dataportal.se/organisation/SE2120002411> a foaf:Agent ;
  foaf:name "Sundsvalls kommun"@sv .

<https://api.sundsvall.se/Garbage/datasets/dcat/distribution> a dcat:Distribution ;
  dct:title "Sopschema JSON API"@sv ;
  dct:format "application/json" ;
  dct:conformsTo <https://api.sundsvall.se/Garbage/api-docs> ;
  dcat:accessURL <https://api.sundsvall.se/Garbage/2281/schedules> .
`,
        },
      ]);

      const result = await installCatalogSourceCommand(operator(), {
        kind: "dataportal",
        contextId: "61",
        dataportalEntryId: "6752",
        name: "Sopschema Sundsvall",
        publisherName: "Sundsvalls kommun",
        runNow: false,
      });

      expect(result.minted).toBe(true);
      expect(result.collectionSlug).toBe("sundsvalls-kommun");
      const [source] = await db
        .select()
        .from(crawlSource)
        .where(eq(crawlSource.id, result.sourceId));
      expect(source?.crawlType).toBe("dcat");
      expect(source?.url).toBe(
        `${fixtures.url}/store/61/metadata/6752?recursive=dcat&format=text/turtle`,
      );
      const sourceTags = await tagsFor("crawl_source", source!.id);
      expect(sourceTags.some((t) => t.key === "catalog:dataportal" && t.kind === "system")).toBe(
        true,
      );

      const run = await enqueueRunOrThrow(result.sourceId);
      await processCrawlRun(run.id, {
        embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
      });
      const docs = await db
        .select({ title: sourceDocument.title, metadata: sourceDocument.metadata })
        .from(sourceDocument)
        .where(eq(sourceDocument.kind, "feed_entry"));
      expect(docs.map((d) => d.title)).toEqual(["Sopschema Sundsvall"]);
      const meta = docs[0]!.metadata as { conformsTo?: string[] };
      expect(meta.conformsTo).toEqual(["https://api.sundsvall.se/Garbage/api-docs"]);
    } finally {
      delete process.env.DATAPORTAL_BASE_URL;
      await fixtures.close();
    }
  });

  it("an explicitly picked space skips the mint", async () => {
    const model = await defaultModel();
    const picked = await createCollection({
      slug: "my-space",
      name: "My space",
      embeddingModelId: model.id,
    });

    const result = await installCatalogSourceCommand(operator(), {
      kind: "entry",
      entryId: "skolverket-undervisning",
      collectionSlug: picked.slug,
      runNow: false,
    });

    expect(result.minted).toBe(false);
    expect(result.collectionSlug).toBe("my-space");
    const skolverket = await db.select().from(collection).where(eq(collection.slug, "skolverket"));
    expect(skolverket.length).toBe(0);
  });

  it("denies a read-only actor and rejects unknown entries", async () => {
    await defaultModel();
    const viewer = authzFromActor({
      kind: "operator",
      userId: "00000000-0000-0000-0000-000000000002",
      role: "viewer",
    });
    await expect(
      installCatalogSourceCommand(viewer, {
        kind: "entry",
        entryId: "riksdagen-sfs",
        runNow: false,
      }),
    ).rejects.toThrow();

    await expect(
      installCatalogSourceCommand(operator(), { kind: "entry", entryId: "nope", runNow: false }),
    ).rejects.toThrow(/unknown catalog entry/);
  });
});
