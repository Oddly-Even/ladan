/**
 * Unit coverage for the declarative config spec + secret refs. Pure schema
 * validation (no DB): the spec is the structural contract; deep rules live in
 * the commands the engine calls.
 */
import { describe, expect, it } from "vitest";
import { LadanConfigSpecSchema } from "@/lib/config-engine/spec";
import { SecretRefSchema, resolveSecretRef } from "@/lib/config-engine/secret-ref";

describe("LadanConfigSpecSchema", () => {
  it("fills defaults for a minimal spec", () => {
    const parsed = LadanConfigSpecSchema.parse({ version: 1 });
    expect(parsed.version).toBe(1);
    expect(parsed.managed).toEqual({ prune: [] });
    expect(parsed.modules).toEqual([]);
    expect(parsed.collections).toEqual([]);
    expect(parsed.mcpServers).toEqual([]);
  });

  it("rejects an unknown version", () => {
    expect(LadanConfigSpecSchema.safeParse({ version: 2 }).success).toBe(false);
  });

  it("accepts a full multi-resource spec with natural-key refs", () => {
    const parsed = LadanConfigSpecSchema.parse({
      version: 1,
      managed: { prune: ["collections", "mcpServers"] },
      providerCredentials: [
        { kind: "openai", label: "main", apiKeyRef: { from: "env", var: "OPENAI_KEY" } },
      ],
      embeddingModels: [
        {
          provider: { kind: "openai", label: "main" },
          name: "small",
          modelName: "text-embedding-3-small",
          dim: 1536,
          default: true,
        },
      ],
      collections: [
        { slug: "docs", name: "Docs", embeddingModel: "default" },
        {
          slug: "wiki",
          name: "Wiki",
          embeddingModel: {
            provider: { kind: "openai", label: "main" },
            modelName: "text-embedding-3-small",
          },
          mcpExposure: { enabled: true },
        },
      ],
      crawlSources: [{ url: "https://example.com", crawlType: "crawl", collections: ["docs"] }],
      mcpServers: [
        {
          kind: "template",
          slug: "kb",
          name: "KB",
          templateId: "knowledge",
          parameterValues: { collections: ["docs", "wiki"] },
        },
      ],
      completionModels: [
        {
          provider: { kind: "openai", label: "main" },
          name: "chat",
          modelName: "gpt-4o-mini",
          default: true,
        },
      ],
      completionEndpoints: [
        {
          slug: "support",
          name: "Support",
          completionModel: {
            provider: { kind: "openai", label: "main" },
            modelName: "gpt-4o-mini",
          },
          servers: ["kb"],
          turnstileSecretRef: { from: "env", var: "TURNSTILE_SECRET" },
        },
      ],
      apiKeys: [{ name: "ci", scopeKind: "restricted", mcpServers: ["kb"], apiAccess: true }],
    });
    expect(parsed.providerCredentials[0]!.label).toBe("main");
    expect(parsed.mcpServers[0]!.kind).toBe("template");
    expect(parsed.crawlSources[0]!.collections).toEqual(["docs"]);
    expect(parsed.crawlSources[0]!.subScopes).toEqual([]); // defaults to no sub-scopes
    expect(parsed.dataSources).toEqual([]); // push data sources default to empty
    expect(parsed.completionEndpoints[0]!.servers).toEqual(["kb"]);
    expect(parsed.completionEndpoints[0]!.completionModel.modelName).toBe("gpt-4o-mini");
    // Api-key grant fields default to "unrestricted on every axis".
    expect(parsed.apiKeys[0]!.collections).toEqual([]);
    expect(parsed.apiKeys[0]!.capabilities).toEqual([]);
    expect(parsed.apiKeys[0]!.toolExposure).toBe("flat");
  });

  it("carries the api-key grant ceiling (collections, capabilities, toolExposure)", () => {
    const parsed = LadanConfigSpecSchema.parse({
      version: 1,
      apiKeys: [
        {
          name: "scoped",
          scopeKind: "all",
          apiAccess: true,
          collections: ["docs"],
          capabilities: ["knowledge", "overview"],
          toolExposure: "discovery",
        },
      ],
    });
    expect(parsed.apiKeys[0]!.collections).toEqual(["docs"]);
    expect(parsed.apiKeys[0]!.capabilities).toEqual(["knowledge", "overview"]);
    expect(parsed.apiKeys[0]!.toolExposure).toBe("discovery");
  });

  it("rejects an unknown api-key capability bundle", () => {
    const bad = LadanConfigSpecSchema.safeParse({
      version: 1,
      apiKeys: [{ name: "x", scopeKind: "all", apiAccess: true, capabilities: ["bogus"] }],
    });
    expect(bad.success).toBe(false);
  });

  it("requires at least one attached server on a completion endpoint", () => {
    const bad = LadanConfigSpecSchema.safeParse({
      version: 1,
      completionEndpoints: [
        {
          slug: "x",
          name: "X",
          completionModel: { provider: { kind: "openai", label: "main" }, modelName: "m" },
          servers: [],
        },
      ],
    });
    expect(bad.success).toBe(false);
  });

  it("requires templateId on a template server (discriminated by kind)", () => {
    const bad = LadanConfigSpecSchema.safeParse({
      version: 1,
      mcpServers: [{ kind: "template", slug: "x", name: "X" }],
    });
    expect(bad.success).toBe(false);
  });

  it("rejects an invalid collection slug", () => {
    const bad = LadanConfigSpecSchema.safeParse({
      version: 1,
      collections: [{ slug: "Bad Slug", name: "x" }],
    });
    expect(bad.success).toBe(false);
  });

  it("rejects an unknown managed.prune resource type", () => {
    const bad = LadanConfigSpecSchema.safeParse({ version: 1, managed: { prune: ["bogus"] } });
    expect(bad.success).toBe(false);
  });
});

describe("SecretRef", () => {
  it("parses the three ref kinds", () => {
    expect(SecretRefSchema.safeParse({ from: "env", var: "X" }).success).toBe(true);
    expect(SecretRefSchema.safeParse({ from: "file", path: "/x" }).success).toBe(true);
    expect(SecretRefSchema.safeParse({ from: "literal", value: "v" }).success).toBe(true);
    expect(SecretRefSchema.safeParse({ from: "other" }).success).toBe(false);
  });

  it("resolves literal and env refs", () => {
    expect(resolveSecretRef({ from: "literal", value: "hunter2" })).toBe("hunter2");
    process.env.CONFIG_SPEC_TEST_SECRET = "from-env";
    expect(resolveSecretRef({ from: "env", var: "CONFIG_SPEC_TEST_SECRET" })).toBe("from-env");
    delete process.env.CONFIG_SPEC_TEST_SECRET;
  });

  it("throws when an env ref is unset", () => {
    expect(() => resolveSecretRef({ from: "env", var: "DEFINITELY_UNSET_VAR_XYZ" })).toThrow();
  });
});
