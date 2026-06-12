import { Parser } from "n3";
import { describe, expect, test } from "vitest";

import { buildCatalogQuads, type CatalogContext } from "@/lib/dcat/catalog";
import {
  buildFeedMembers,
  renderFeedPage,
  syntheticFeedMembers,
  type FeedChange,
} from "@/lib/dcat/feed/publish";
import type { EndpointFile } from "@/lib/dcat/files/types";
import { dcatRoot, datasetIri } from "@/lib/dcat/iris";
import { nalFileTypeIri } from "@/lib/dcat/media-types";
import { getProfile } from "@/lib/dcat/profiles";
import { toRdfXml } from "@/lib/dcat/rdf/rdfxml-writer";
import { parseRdf } from "@/lib/dcat/rdf/parse";
import { validate } from "@/lib/dcat/validate";

const ctx: CatalogContext = {
  root: dcatRoot("https://ladan.example.se", "kunskap"),
  baseUrl: "https://ladan.example.se",
  config: {
    catalogTitle: "Kommunens kunskapskatalog",
    catalogDescription: "Dokument och datafiler publicerade av kommunen.",
    publisher: {
      name: "Exempel kommun",
      type: "http://purl.org/adms/publishertype/LocalAuthority",
    },
  },
};

const files: EndpointFile[] = [
  {
    path: ["kunskap", "www.example.se", "om-oss.md"],
    title: "Om oss",
    description: "Om oss",
    mediaType: "text/markdown",
    modifiedAt: new Date("2026-06-01T10:00:00Z"),
    issuedAt: new Date("2026-05-01T10:00:00Z"),
    contentHash: "aa11",
    series: { key: "src-1", title: "example.se", description: "Crawl of example.se" },
  },
  {
    path: ["kunskap", "files", "befolkning.csv"],
    title: "befolkning.csv",
    description: "befolkning.csv",
    mediaType: "text/csv",
    sizeBytes: 1234,
    modifiedAt: new Date("2026-06-05T10:00:00Z"),
    contentHash: "bb22",
    series: { key: "src-2", title: "SCB befolkning", description: "SCB dataset pull" },
  },
];

describe("dcat catalog builder", () => {
  test("output validates against DCAT-AP-SE 3.0.1 with zero errors", () => {
    const quads = buildCatalogQuads(files, ctx);
    const errors = validate(quads, getProfile("dcat-ap-se-3.0.1")).filter(
      (f) => f.severity === "error",
    );
    expect(errors).toEqual([]);
  });

  test("groups files into dataset series and survives RDF/XML round-trip", async () => {
    const quads = buildCatalogQuads(files, ctx);
    const back = await parseRdf(toRdfXml(quads), "rdfxml");
    expect(back.length).toBe(quads.length);
    const seriesTypes = back.filter(
      (q) =>
        q.predicate.value.endsWith("#type") &&
        q.object.value === "http://www.w3.org/ns/dcat#DatasetSeries",
    );
    expect(seriesTypes.length).toBe(2);
    const inSeries = back.filter((q) => q.predicate.value.endsWith("inSeries"));
    expect(inSeries.length).toBe(2);
  });

  test("maps media types to NAL file-type IRIs", () => {
    expect(nalFileTypeIri("text/csv")).toMatch(/file-type\/CSV$/);
    expect(nalFileTypeIri("text/markdown")).toMatch(/file-type\/TXT$/);
    expect(nalFileTypeIri("application/x-unknown")).toMatch(/file-type\/OCTET$/);
  });
});

describe("dcat feed producer", () => {
  test("changelog members: latest event per entity wins, deletes are tombstones", () => {
    const changes: FeedChange[] = [
      { id: 1, op: "create", path: files[0]!.path, at: new Date("2026-06-01T10:00:00Z") },
      { id: 2, op: "update", path: files[0]!.path, at: new Date("2026-06-02T10:00:00Z") },
      {
        id: 3,
        op: "delete",
        path: ["kunskap", "files", "borttagen.csv"],
        at: new Date("2026-06-03T10:00:00Z"),
      },
    ];
    const members = buildFeedMembers(changes, files, ctx);
    expect(members.length).toBe(2);
    const upsert = members.find((m) => m.entity === datasetIri(ctx.root, files[0]!.path));
    expect(upsert?.type).toMatch(/Update$/);
    expect(upsert?.activity).toContain("activity=2");
    expect(upsert?.payload?.length).toBeGreaterThan(0);
    const tombstone = members.find((m) => m.entity.includes("borttagen"));
    expect(tombstone?.type).toMatch(/Delete$/);
    expect(tombstone?.payload).toBeNull();
  });

  test("non-delete event without a current file publishes nothing", () => {
    const changes: FeedChange[] = [
      { id: 1, op: "create", path: ["kunskap", "files", "pending.csv"], at: new Date() },
    ];
    expect(buildFeedMembers(changes, files, ctx)).toEqual([]);
  });

  test("renders parseable TriG with stream metadata, retention, and payload graphs", () => {
    const changes: FeedChange[] = [
      { id: 1, op: "create", path: files[0]!.path, at: new Date("2026-06-01T10:00:00Z") },
      { id: 2, op: "create", path: files[1]!.path, at: new Date("2026-06-05T10:00:00Z") },
    ];
    const page = renderFeedPage(buildFeedMembers(changes, files, ctx), 0, ctx);
    expect(page).not.toBeNull();
    const quads = new Parser({ format: "TriG" }).parse(page!.body);
    const types = quads
      .filter((q) => q.predicate.value.endsWith("#type"))
      .map((q) => q.object.value);
    expect(types).toContain("https://w3id.org/ldes#EventStream");
    expect(types).toContain("https://w3id.org/ldes#LatestVersionSubset");
    const members = quads.filter((q) => q.predicate.value === "https://w3id.org/tree#member");
    expect(members.length).toBe(2);
    // Payload graphs are named by the activity IRI.
    const payloadGraphs = new Set(
      quads.filter((q) => q.graph.termType === "NamedNode").map((q) => q.graph.value),
    );
    expect(payloadGraphs.size).toBe(2);
    for (const m of members) expect(payloadGraphs.has(m.object.value)).toBe(true);
  });

  test("paginates with a GreaterThanOrEqualToRelation chain", () => {
    const manyChanges: FeedChange[] = Array.from({ length: 150 }, (_, i) => ({
      id: i + 1,
      op: "delete" as const,
      path: ["kunskap", "files", `f-${i}.csv`],
      at: new Date(Date.UTC(2026, 0, 1, 0, 0, i)),
    }));
    const members = buildFeedMembers(manyChanges, [], ctx);
    expect(members.length).toBe(150);
    const page0 = renderFeedPage(members, 0, ctx);
    expect(page0!.body).toContain("tree:relation");
    expect(page0!.body).toContain("/feed/page/1");
    const page1 = renderFeedPage(members, 1, ctx);
    expect(page1).not.toBeNull();
    expect(page1!.body).not.toContain("tree:relation");
    expect(renderFeedPage(members, 2, ctx)).toBeNull();
  });

  test("synthetic members are hash-keyed updates with payloads", () => {
    const members = syntheticFeedMembers(files, ctx);
    expect(members.length).toBe(2);
    for (const m of members) {
      expect(m.type).toMatch(/Update$/);
      expect(m.payload?.length).toBeGreaterThan(0);
    }
    expect(members[0]!.activity).toContain("aa11");
  });
});
