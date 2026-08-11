/**
 * The DCAT producer surface end to end against real route handlers:
 * `/dcat/{slug}/catalog` (RDF/XML + Turtle + ETag/304), `/dcat/{slug}/feed`
 * (TriG, changelog-driven members incl. update + tombstone), the
 * distribution download route, the opt-in gate, and per-authMode access.
 *
 * Documents are seeded through `persistPage` (not direct inserts) so the
 * `dcat_change` write-path hooks are exercised — the feed asserts against
 * events those hooks produced.
 */
import { Parser } from "n3";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { dcatChange, dataSource, mcpServer } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createCrawlSourceForCollection } from "@/lib/sources/crawl-sources";
import { createMcpServerFromTemplate, type McpServerAuthInput } from "@/lib/mcp/mcp-servers";
import { persistPage } from "@/lib/indexer/persistence";
import { removeSourceDocumentByUrl } from "@/lib/indexer/source-documents";
import type { DcatEndpointConfig } from "@/lib/dcat/endpoint-config";
import { getProfile } from "@/lib/dcat/profiles";
import { parseRdf } from "@/lib/dcat/rdf/parse";
import { validate } from "@/lib/dcat/validate";
import { closeQueueConnections } from "@/lib/queue/queues";
import { GET as catalogGet } from "@/app/dcat/[slug]/catalog/route";
import { GET as feedGet } from "@/app/dcat/[slug]/feed/route";
import { GET as filesGet } from "@/app/dcat/[slug]/files/[...path]/route";
import { mintGlobalApiKey } from "../helpers/api-key";
import { createApiKey } from "@/lib/auth/api-keys";
import { makeAuthzContext, type AuthzContext } from "@/lib/auth/authz-context";
import { abilityForRole } from "@/lib/auth/rbac";
import { attachServiceChannel, attachServiceCollection, createService } from "@/lib/services/store";
import { setServiceDcatCommand } from "@/lib/commands/services";
// Side-effect: register templates (knowledge, management).
import "@/mcp-templates";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, api_key, api_key_collection, collection, embedding_model,
        provider_credential, crawl_source, data_source, source_document, chunk, uploaded_file,
        dcat_change, service, service_channel, service_collection
        RESTART IDENTITY CASCADE`,
  );
});

const DCAT_CONFIG: DcatEndpointConfig = {
  catalogTitle: "Testkatalog",
  catalogDescription: "Katalog för integrationstest.",
  publisher: { name: "Test kommun", type: "http://purl.org/adms/publishertype/LocalAuthority" },
};

async function seedCollection(slug: string) {
  const cred = await createProviderCredential({
    kind: "openai",
    label: `${slug}-cred`,
    apiKey: `sk-test-${slug}-XXXX`,
  });
  const model = await createEmbeddingModel({
    name: `${slug}-model`,
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: 3,
  });
  const collection = await createCollection({
    slug,
    name: `Test ${slug}`,
    embeddingModelId: model.id,
  });
  const { source } = await createCrawlSourceForCollection(collection.slug, {
    url: "https://example.test/",
    crawlType: "crawl",
    depth: 0,
  });
  const [ds] = await db
    .select({ id: dataSource.id })
    .from(dataSource)
    .where(eq(dataSource.crawlSourceId, source.id))
    .limit(1);
  if (!ds) throw new Error("expected web data_source");
  return { collectionId: collection.id, dataSourceId: ds.id, embeddingModelId: model.id };
}

async function seedPage(
  c: Awaited<ReturnType<typeof seedCollection>>,
  url: string,
  title: string,
  rawText: string,
) {
  return persistPage({
    collectionId: c.collectionId,
    dataSourceId: c.dataSourceId,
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
    embeddingModelId: c.embeddingModelId,
  });
}

async function createDcatEndpoint(
  slug: string,
  collectionSlug: string,
  auth: McpServerAuthInput = { mode: "none" },
  dcat: DcatEndpointConfig | null = DCAT_CONFIG,
) {
  const server = await createMcpServerFromTemplate({
    slug,
    name: `dcat ${slug}`,
    templateId: "knowledge",
    parameterValues: { collections: [collectionSlug] },
    auth,
  });
  if (dcat) await db.update(mcpServer).set({ dcat }).where(eq(mcpServer.id, server.id));
  return server;
}

function routeParams<T extends Record<string, unknown>>(params: T) {
  return { params: Promise.resolve(params) };
}

describe("dcat catalog route", () => {
  it("serves SE-valid RDF/XML with ETag + 304, and Turtle on request", async () => {
    const c = await seedCollection("kat");
    await seedPage(c, "https://example.test/om-oss", "Om oss", "Vi är en kommun.");
    await seedPage(c, "https://example.test/styrning", "Styrning", "Styrdokument.");
    await createDcatEndpoint("kat-endpoint", "kat");

    const res = await catalogGet(new Request("http://x/dcat/kat-endpoint/catalog"), {
      ...routeParams({ slug: "kat-endpoint" }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/rdf+xml");
    const etag = res.headers.get("etag");
    expect(etag).toBeTruthy();

    const body = await res.text();
    const quads = await parseRdf(body, "rdfxml");
    const errors = validate(quads, getProfile("dcat-ap-se-3.0.1")).filter(
      (f) => f.severity === "error",
    );
    expect(errors).toEqual([]);
    const datasets = quads.filter(
      (q) =>
        q.predicate.value.endsWith("#type") &&
        q.object.value === "http://www.w3.org/ns/dcat#Dataset",
    );
    expect(datasets.length).toBe(2);

    const cached = await catalogGet(
      new Request("http://x/dcat/kat-endpoint/catalog", {
        headers: { "if-none-match": etag! },
      }),
      routeParams({ slug: "kat-endpoint" }),
    );
    expect(cached.status).toBe(304);

    const turtle = await catalogGet(
      new Request("http://x/dcat/kat-endpoint/catalog?format=turtle"),
      routeParams({ slug: "kat-endpoint" }),
    );
    expect(turtle.headers.get("content-type")).toContain("text/turtle");
    expect((await parseRdf(await turtle.text(), "turtle")).length).toBe(quads.length);
  });

  it("404s when the endpoint has no dcat config", async () => {
    const c = await seedCollection("av");
    await seedPage(c, "https://example.test/sida", "Sida", "Text.");
    await createDcatEndpoint("av-endpoint", "av", { mode: "none" }, null);
    const res = await catalogGet(
      new Request("http://x/dcat/av-endpoint/catalog"),
      routeParams({ slug: "av-endpoint" }),
    );
    expect(res.status).toBe(404);
  });

  it("requires a bearer on api_key endpoints", async () => {
    const c = await seedCollection("nyckel");
    await seedPage(c, "https://example.test/sida", "Sida", "Text.");
    await createDcatEndpoint("nyckel-endpoint", "nyckel", { mode: "api_key" });

    const denied = await catalogGet(
      new Request("http://x/dcat/nyckel-endpoint/catalog"),
      routeParams({ slug: "nyckel-endpoint" }),
    );
    expect(denied.status).toBe(401);
    expect(denied.headers.get("www-authenticate")).toContain("Bearer");

    const key = await mintGlobalApiKey();
    const allowed = await catalogGet(
      new Request("http://x/dcat/nyckel-endpoint/catalog", {
        headers: { authorization: `Bearer ${key}` },
      }),
      routeParams({ slug: "nyckel-endpoint" }),
    );
    expect(allowed.status).toBe(200);
  });
});

describe("dcat files route", () => {
  it("streams a document's text as markdown", async () => {
    const c = await seedCollection("fil");
    await seedPage(c, "https://example.test/om-oss", "Om oss", "Vi är en kommun.");
    await createDcatEndpoint("fil-endpoint", "fil");

    const res = await filesGet(
      new Request("http://x/dcat/fil-endpoint/files/fil/example.test/om-oss.md"),
      routeParams({ slug: "fil-endpoint", path: ["fil", "example.test", "om-oss.md"] }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/markdown");
    expect(await res.text()).toBe("Vi är en kommun.");
  });

  it("404s an unknown path", async () => {
    const c = await seedCollection("fel");
    await seedPage(c, "https://example.test/sida", "Sida", "Text.");
    await createDcatEndpoint("fel-endpoint", "fel");
    const res = await filesGet(
      new Request("http://x/dcat/fel-endpoint/files/fel/finns-inte.md"),
      routeParams({ slug: "fel-endpoint", path: ["fel", "finns-inte.md"] }),
    );
    expect(res.status).toBe(404);
  });
});

describe("dcat feed route", () => {
  async function feedQuads(slug: string) {
    const res = await feedGet(new Request(`http://x/dcat/${slug}/feed`), routeParams({ slug }));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/trig");
    expect(res.headers.get("x-spec-status")).toBe("dcat-ap-feeds-draft");
    return new Parser({ format: "TriG" }).parse(await res.text());
  }

  it("publishes create → update → delete from the changelog hooks", async () => {
    const c = await seedCollection("flode");
    await seedPage(c, "https://example.test/a", "A", "Första versionen.");
    await seedPage(c, "https://example.test/b", "B", "Annan sida.");
    await createDcatEndpoint("flode-endpoint", "flode");

    const AS = "https://www.w3.org/ns/activitystreams#";
    let quads = await feedQuads("flode-endpoint");
    let types = quads
      .filter((q) => q.predicate.value.endsWith("#type") && q.object.value.startsWith(AS))
      .map((q) => q.object.value);
    expect(types.filter((t) => t === `${AS}Create`).length).toBe(2);

    // Content change → as:Update with a re-minted activity id.
    await seedPage(c, "https://example.test/a", "A", "Andra versionen.");
    quads = await feedQuads("flode-endpoint");
    types = quads
      .filter((q) => q.predicate.value.endsWith("#type") && q.object.value.startsWith(AS))
      .map((q) => q.object.value);
    expect(types.filter((t) => t === `${AS}Update`).length).toBe(1);
    expect(types.filter((t) => t === `${AS}Create`).length).toBe(1);
    // Update payload graph carries the dataset description.
    const payloadQuads = quads.filter((q) => q.graph.termType === "NamedNode");
    expect(payloadQuads.some((q) => q.object.value === "http://www.w3.org/ns/dcat#Dataset")).toBe(
      true,
    );

    // Delete → tombstone without payload, and the dataset drops from members.
    await removeSourceDocumentByUrl(c.dataSourceId, "https://example.test/a");
    quads = await feedQuads("flode-endpoint");
    const deletes = quads.filter(
      (q) => q.predicate.value.endsWith("#type") && q.object.value === `${AS}Delete`,
    );
    expect(deletes.length).toBe(1);
    const tombstoneGraph = quads.filter(
      (q) => q.graph.termType === "NamedNode" && q.graph.value === deletes[0]!.subject.value,
    );
    expect(tombstoneGraph).toEqual([]);

    const [changeRow] = await db
      .select()
      .from(dcatChange)
      .where(eq(dcatChange.op, "delete"))
      .limit(1);
    expect(changeRow?.path).toEqual(["example.test", "a.md"]);
  });

  it("replays idempotently — an unchanged re-persist emits no new event", async () => {
    const c = await seedCollection("idem");
    await seedPage(c, "https://example.test/x", "X", "Samma text.");
    await createDcatEndpoint("idem-endpoint", "idem");
    const before = await db.select().from(dcatChange);
    await seedPage(c, "https://example.test/x", "X", "Samma text.");
    const after = await db.select().from(dcatChange);
    expect(after).toEqual(before);
  });
});

describe("a service's DCAT surface (/dcat/{serviceSlug})", () => {
  function admin(): AuthzContext {
    return makeAuthzContext({
      actorKind: "operator",
      actorRef: "user-admin",
      ability: abilityForRole("admin"),
    });
  }

  async function seedService(opts: { credentialMode: "api_key" | "none" }) {
    const c = await seedCollection("tjanstekatalog");
    await seedPage(
      c,
      "https://example.test/riktlinje",
      "Riktlinje",
      "Riktlinjens fullständiga text.",
    );
    const svc = await createService({ slug: "oppna-tjansten", name: "Öppna tjänsten" });
    await attachServiceCollection(svc.id, c.collectionId);
    const grant = await createApiKey({
      name: "kanal",
      surfaces: ["mcp"],
      collectionIds: [c.collectionId],
      capabilities: ["knowledge"],
    });
    await attachServiceChannel(svc.id, grant.id, "kanal", "direct_mcp", {
      credentialMode: opts.credentialMode,
    });
    await setServiceDcatCommand(admin(), svc.slug, DCAT_CONFIG);
    return { svc, grant, collectionId: c.collectionId };
  }

  it("serves the catalog anonymously when the service has a public channel", async () => {
    await seedService({ credentialMode: "none" });
    const res = await catalogGet(new Request("http://x/dcat/oppna-tjansten/catalog"), {
      ...routeParams({ slug: "oppna-tjansten" }),
    });
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("Riktlinje");
    expect(body).toContain("Testkatalog");
  });

  it("requires the channel's own bearer when there is no public channel", async () => {
    const { grant } = await seedService({ credentialMode: "api_key" });

    const anonymous = await catalogGet(new Request("http://x/dcat/oppna-tjansten/catalog"), {
      ...routeParams({ slug: "oppna-tjansten" }),
    });
    expect(anonymous.status).toBe(401);

    // A VALID bearer that is not one of the service's channels: same shape.
    const foreign = await createApiKey({ name: "främmande", surfaces: ["mcp"] });
    const wrongGrant = await catalogGet(
      new Request("http://x/dcat/oppna-tjansten/catalog", {
        headers: { authorization: `Bearer ${foreign.cleartext}` },
      }),
      { ...routeParams({ slug: "oppna-tjansten" }) },
    );
    expect(wrongGrant.status).toBe(401);

    const own = await catalogGet(
      new Request("http://x/dcat/oppna-tjansten/catalog", {
        headers: { authorization: `Bearer ${grant.cleartext}` },
      }),
      { ...routeParams({ slug: "oppna-tjansten" }) },
    );
    expect(own.status).toBe(200);
    expect(await own.text()).toContain("Riktlinje");
  });

  it("stays indistinguishable from a missing surface when DCAT is off", async () => {
    await seedService({ credentialMode: "none" });
    await setServiceDcatCommand(admin(), "oppna-tjansten", null);
    const res = await catalogGet(new Request("http://x/dcat/oppna-tjansten/catalog"), {
      ...routeParams({ slug: "oppna-tjansten" }),
    });
    expect(res.status).toBe(404);
  });
});
