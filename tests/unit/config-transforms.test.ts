/**
 * Unit coverage for the pure spec transforms. No DB — each transform rewrites a
 * LadanConfigSpec by natural key and leaves the input untouched.
 */
import { describe, expect, it } from "vitest";
import { LadanConfigSpecSchema, type LadanConfigSpec } from "@/lib/config-engine/spec";
import {
  addApiKey,
  removeApiKey,
  removeCollection,
  setEmbeddingModelDefault,
  updateApiKeyInSpec,
  upsertCollection,
  upsertEmbeddingModel,
} from "@/lib/config-engine/transforms";
import type { SpecApiKey } from "@/lib/config-engine/spec";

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
});
