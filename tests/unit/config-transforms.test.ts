/**
 * Unit coverage for the pure spec transforms. No DB — each transform rewrites a
 * LadanConfigSpec by natural key and leaves the input untouched.
 */
import { describe, expect, it } from "vitest";
import { LadanConfigSpecSchema, type LadanConfigSpec } from "@/lib/config-engine/spec";
import {
  addApiKey,
  addCrawlSource,
  addCrawlSubScope,
  addDataSource,
  linkCrawlSourceToCollections,
  removeApiKey,
  removeCollection,
  removeDataSource,
  setEmbeddingModelDefault,
  unlinkCrawlSourceFromCollection,
  updateApiKeyInSpec,
  updateCrawlSourceFields,
  upsertCollection,
  upsertEmbeddingModel,
} from "@/lib/config-engine/transforms";
import type { SpecApiKey, SpecCrawlSource } from "@/lib/config-engine/spec";

const base = (): LadanConfigSpec => LadanConfigSpecSchema.parse({ version: 1 });
const ref = (modelName: string) => ({
  provider: { kind: "openai" as const, label: "main" },
  modelName,
});
const apiKey = (name: string): SpecApiKey => ({
  name,
  scopeKind: "all",
  mcpServers: [],
  apiAccess: true,
  collections: [],
  capabilities: [],
  toolExposure: "flat",
});
const crawlSource = (url: string, collections: string[] = []): SpecCrawlSource => ({
  url,
  crawlType: "crawl",
  depth: 0,
  collections,
  subScopes: [],
});

describe("config transforms", () => {
  it("upserts a collection by slug (insert then replace, not duplicate)", () => {
    const s1 = upsertCollection(base(), { slug: "docs", name: "Docs" });
    expect(s1.collections).toHaveLength(1);
    const s2 = upsertCollection(s1, { slug: "docs", name: "Docs renamed" });
    expect(s2.collections).toHaveLength(1);
    expect(s2.collections[0]!.name).toBe("Docs renamed");
  });

  it("does not mutate the input spec", () => {
    const s0 = base();
    upsertCollection(s0, { slug: "docs", name: "Docs" });
    expect(s0.collections).toHaveLength(0);
  });

  it("removes a collection by slug", () => {
    const s1 = upsertCollection(base(), { slug: "docs", name: "Docs" });
    expect(removeCollection(s1, "docs").collections).toHaveLength(0);
    expect(removeCollection(s1, "missing").collections).toHaveLength(1);
  });

  it("setEmbeddingModelDefault flips exactly one default in the family", () => {
    let s = base();
    s = upsertEmbeddingModel(s, {
      ...ref("a"),
      name: "A",
      modelName: "a",
      dim: 1536,
      default: true,
    });
    s = upsertEmbeddingModel(s, { ...ref("b"), name: "B", modelName: "b", dim: 1536 });
    s = setEmbeddingModelDefault(s, ref("b"));
    expect(s.embeddingModels.find((m) => m.modelName === "a")!.default).toBe(false);
    expect(s.embeddingModels.find((m) => m.modelName === "b")!.default).toBe(true);
  });

  it("addApiKey appends and rejects a duplicate name", () => {
    const s1 = addApiKey(base(), apiKey("ci"));
    expect(s1.apiKeys).toHaveLength(1);
    expect(() => addApiKey(s1, apiKey("ci"))).toThrow(/already in the config document/);
  });

  it("updateApiKeyInSpec patches by name and guards rename collisions", () => {
    let s = addApiKey(base(), apiKey("ci"));
    s = addApiKey(s, apiKey("other"));
    s = updateApiKeyInSpec(s, "ci", { toolExposure: "discovery", collections: ["docs"] });
    const updated = s.apiKeys.find((k) => k.name === "ci")!;
    expect(updated.toolExposure).toBe("discovery");
    expect(updated.collections).toEqual(["docs"]);
    expect(() => updateApiKeyInSpec(s, "ci", { name: "other" })).toThrow(
      /already in the config document/,
    );
    expect(() => updateApiKeyInSpec(s, "ghost", {})).toThrow(/is not in the config document/);
  });

  it("removeApiKey deletes by name and is a no-op for an unknown name", () => {
    const s1 = addApiKey(base(), apiKey("ci"));
    expect(removeApiKey(s1, "ci").apiKeys).toHaveLength(0);
    expect(removeApiKey(s1, "missing").apiKeys).toHaveLength(1);
  });

  it("addCrawlSource inserts new, and merges memberships for an existing url", () => {
    const s1 = addCrawlSource(base(), crawlSource("https://x.test", ["a"]));
    expect(s1.crawlSources).toHaveLength(1);
    const s2 = addCrawlSource(s1, crawlSource("https://x.test", ["b"]));
    expect(s2.crawlSources).toHaveLength(1);
    expect(s2.crawlSources[0]!.collections.sort()).toEqual(["a", "b"]);
  });

  it("linkCrawlSourceToCollections adds whole-site links and drops a conflicting sub-scope", () => {
    let s = addCrawlSource(base(), crawlSource("https://x.test", ["a"]));
    s = addCrawlSubScope(s, "https://x.test", { collection: "b", pathPrefix: "https://x.test/d" });
    s = linkCrawlSourceToCollections(s, "https://x.test", ["b"]);
    const src = s.crawlSources[0]!;
    expect(src.collections.sort()).toEqual(["a", "b"]);
    expect(src.subScopes).toEqual([]); // the whole-site link replaced the sub-scope
  });

  it("addCrawlSubScope moves a collection from whole-site to a prefixed link", () => {
    let s = addCrawlSource(base(), crawlSource("https://x.test", ["a", "b"]));
    s = addCrawlSubScope(s, "https://x.test", { collection: "b", pathPrefix: "https://x.test/d" });
    const src = s.crawlSources[0]!;
    expect(src.collections).toEqual(["a"]);
    expect(src.subScopes).toEqual([{ collection: "b", pathPrefix: "https://x.test/d" }]);
  });

  it("unlinkCrawlSourceFromCollection removes a link, deleting the source when none remain", () => {
    let s = addCrawlSource(base(), crawlSource("https://x.test", ["a", "b"]));
    s = unlinkCrawlSourceFromCollection(s, "https://x.test", "a");
    expect(s.crawlSources[0]!.collections).toEqual(["b"]);
    s = unlinkCrawlSourceFromCollection(s, "https://x.test", "b");
    expect(s.crawlSources).toHaveLength(0); // last membership gone ⇒ source pruned
  });

  it("updateCrawlSourceFields patches fields, leaving membership untouched", () => {
    const s1 = addCrawlSource(base(), crawlSource("https://x.test", ["a"]));
    const s2 = updateCrawlSourceFields(s1, "https://x.test", { depth: 3, crawlType: "sitemap" });
    expect(s2.crawlSources[0]!.depth).toBe(3);
    expect(s2.crawlSources[0]!.crawlType).toBe("sitemap");
    expect(s2.crawlSources[0]!.collections).toEqual(["a"]);
  });

  it("addDataSource appends, rejects a duplicate (collection, slug), and removeDataSource deletes", () => {
    const s1 = addDataSource(base(), { collection: "kb", slug: "up", name: "Uploads" });
    expect(s1.dataSources).toHaveLength(1);
    // Same slug in another collection is fine; same (collection, slug) is rejected.
    const s2 = addDataSource(s1, { collection: "other", slug: "up", name: "Uploads" });
    expect(s2.dataSources).toHaveLength(2);
    expect(() => addDataSource(s2, { collection: "kb", slug: "up", name: "x" })).toThrow(
      /already exists/,
    );
    const s3 = removeDataSource(s2, "kb", "up");
    expect(s3.dataSources).toEqual([{ collection: "other", slug: "up", name: "Uploads" }]);
    expect(removeDataSource(s3, "kb", "missing").dataSources).toHaveLength(1); // no-op
  });
});
