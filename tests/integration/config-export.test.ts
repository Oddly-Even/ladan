/**
 * Round-trip: seed the DB via apply(), exportSpec() it back out, then plan() the
 * exported spec — it must be all no-op, including secret-bearing rows (provider
 * credential ciphertext, api-key token), proving export is a faithful, re-
 * applyable, non-rotating representation of live state.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { authzFromActor } from "@/lib/auth/authz-context";
import { apply, plan, exportSpec } from "@/lib/config-engine";
import { closeQueueConnections } from "@/lib/queue/queues";
import "@/mcp-templates";

const admin = authzFromActor({ kind: "operator", userId: "u1", role: "admin" });
const DIM = 1536;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, api_key, api_key_mcp_server, collection, collection_embedding_model, crawl_source, data_source, source_document, embedding_model, embedding_cache, completion_model, rerank_model, transcription_model, provider_credential RESTART IDENTITY CASCADE`,
  );
});

describe("exportSpec()", () => {
  it("round-trips: export → plan is all no-op (secrets included)", async () => {
    await apply(admin, {
      version: 1,
      providerCredentials: [
        {
          kind: "openai",
          label: "main",
          baseUrl: null,
          apiKeyRef: { from: "literal", value: "sk-x" },
        },
      ],
      embeddingModels: [
        {
          provider: { kind: "openai", label: "main" },
          name: "small",
          modelName: "text-embedding-3-small",
          dim: DIM,
          default: true,
        },
      ],
      collections: [{ slug: "docs", name: "Docs" }],
      crawlSources: [{ url: "https://example.com", crawlType: "crawl", collections: ["docs"] }],
      mcpServers: [
        {
          kind: "template",
          slug: "kb",
          name: "KB",
          templateId: "knowledge",
          parameterValues: { collections: ["docs"] },
        },
      ],
      apiKeys: [{ name: "ci", scopeKind: "restricted", mcpServers: ["kb"], apiAccess: true }],
    });

    const exported = await exportSpec(admin);
    const replan = await plan(admin, exported);

    expect(replan.errors).toEqual([]);
    expect(replan.summary.create).toBe(0);
    expect(replan.summary.update).toBe(0);
    expect(replan.summary.delete).toBe(0);
  });

  it("round-trips an api-key grant ceiling (collections, capabilities, toolExposure)", async () => {
    await apply(admin, {
      version: 1,
      providerCredentials: [
        { kind: "openai", label: "main", apiKeyRef: { from: "literal", value: "sk-x" } },
      ],
      embeddingModels: [
        {
          provider: { kind: "openai", label: "main" },
          name: "small",
          modelName: "text-embedding-3-small",
          dim: DIM,
          default: true,
        },
      ],
      collections: [{ slug: "docs", name: "Docs" }],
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

    const exported = await exportSpec(admin);
    const key = exported.apiKeys.find((k) => k.name === "scoped");
    expect(key?.collections).toEqual(["docs"]);
    expect(key?.capabilities).toEqual(["knowledge", "overview"]);
    expect(key?.toolExposure).toBe("discovery");

    // And the ceiling re-plans to a clean no-op.
    const replan = await plan(admin, exported);
    expect(replan.summary.create + replan.summary.update + replan.summary.delete).toBe(0);
  });

  it("round-trips a crawl-source sub-scope (whole-site + path-prefixed link)", async () => {
    await apply(admin, {
      version: 1,
      providerCredentials: [
        { kind: "openai", label: "main", apiKeyRef: { from: "literal", value: "sk-x" } },
      ],
      embeddingModels: [
        {
          provider: { kind: "openai", label: "main" },
          name: "small",
          modelName: "text-embedding-3-small",
          dim: DIM,
          default: true,
        },
      ],
      collections: [
        { slug: "whole", name: "Whole" },
        { slug: "sub", name: "Sub" },
      ],
      crawlSources: [
        {
          url: "https://example.com",
          crawlType: "crawl",
          collections: ["whole"],
          subScopes: [{ collection: "sub", pathPrefix: "https://example.com/docs" }],
        },
      ],
    });

    const exported = await exportSpec(admin);
    const src = exported.crawlSources.find((c) => c.url === "https://example.com");
    expect(src?.collections).toEqual(["whole"]);
    expect(src?.subScopes).toEqual([{ collection: "sub", pathPrefix: "https://example.com/docs" }]);

    const replan = await plan(admin, exported);
    expect(replan.errors).toEqual([]);
    expect(replan.summary.create + replan.summary.update + replan.summary.delete).toBe(0);
  });

  it("round-trips freeform server tools through export", async () => {
    await apply(admin, {
      version: 1,
      providerCredentials: [
        { kind: "openai", label: "main", apiKeyRef: { from: "literal", value: "sk-x" } },
      ],
      embeddingModels: [
        {
          provider: { kind: "openai", label: "main" },
          name: "small",
          modelName: "text-embedding-3-small",
          dim: DIM,
          default: true,
        },
      ],
      collections: [{ slug: "docs", name: "Docs" }],
      mcpServers: [
        {
          kind: "freeform",
          slug: "ff",
          name: "FF",
          tools: [{ toolKind: "search_knowledge", toolName: "search_docs", collections: ["docs"] }],
        },
      ],
    });

    const exported = await exportSpec(admin);
    const ff = exported.mcpServers.find((s) => s.slug === "ff");
    expect(ff?.kind).toBe("freeform");
    if (ff?.kind === "freeform") {
      expect(ff.tools).toHaveLength(1);
      expect(ff.tools[0]!.toolName).toBe("search_docs");
      expect(ff.tools[0]!.collections).toEqual(["docs"]);
    }

    // And the exported spec still re-plans to all no-op.
    const replan = await plan(admin, exported);
    expect(replan.summary.create + replan.summary.update + replan.summary.delete).toBe(0);
  });

  it("emits secret placeholders, never values", async () => {
    await apply(admin, {
      version: 1,
      providerCredentials: [
        {
          kind: "openai",
          label: "main",
          baseUrl: null,
          apiKeyRef: { from: "literal", value: "sk-secret-123" },
        },
      ],
    });

    const exported = await exportSpec(admin);
    const cred = exported.providerCredentials[0]!;
    expect(cred.apiKeyRef).toEqual({ from: "env", var: "MAIN_API_KEY" });
    expect(JSON.stringify(exported)).not.toContain("sk-secret-123");
  });

  it("round-trips a push data source (create → export → no-op plan)", async () => {
    await apply(admin, {
      version: 1,
      providerCredentials: [
        { kind: "openai", label: "main", apiKeyRef: { from: "literal", value: "sk-x" } },
      ],
      embeddingModels: [
        {
          provider: { kind: "openai", label: "main" },
          name: "small",
          modelName: "text-embedding-3-small",
          dim: DIM,
          default: true,
        },
      ],
      collections: [{ slug: "kb", name: "KB" }],
      dataSources: [{ collection: "kb", slug: "uploads", name: "Captured documents" }],
    });

    const exported = await exportSpec(admin);
    expect(exported.dataSources).toEqual([
      { collection: "kb", slug: "uploads", name: "Captured documents" },
    ]);

    const replan = await plan(admin, exported);
    expect(replan.errors).toEqual([]);
    expect(replan.summary.create + replan.summary.update + replan.summary.delete).toBe(0);
  });
});
