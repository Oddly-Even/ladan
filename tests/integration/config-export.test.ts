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
    sql`TRUNCATE mcp_server, api_key, api_key_collection, collection, collection_embedding_model, crawl_source, data_source, source_document, embedding_model, embedding_cache, completion_model, rerank_model, transcription_model, provider_credential RESTART IDENTITY CASCADE`,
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
      apiKeys: [
        { name: "ci", surfaces: ["mcp"], capabilities: ["knowledge"], collections: ["docs"] },
      ],
    });

    const exported = await exportSpec(admin);
    const replan = await plan(admin, exported);

    expect(replan.errors).toEqual([]);
    expect(replan.summary.create).toBe(0);
    expect(replan.summary.update).toBe(0);
    expect(replan.summary.delete).toBe(0);
  });

  it("round-trips a template server's parameterValues through export", async () => {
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
          kind: "template",
          slug: "kb",
          name: "KB",
          templateId: "knowledge",
          parameterValues: { collections: ["docs"], enable_browse_documents: true },
        },
      ],
    });

    const exported = await exportSpec(admin);
    const kb = exported.mcpServers.find((s) => s.slug === "kb");
    expect(kb?.kind).toBe("template");
    expect(kb?.templateId).toBe("knowledge");
    expect(kb?.parameterValues.collections).toEqual(["docs"]);
    expect(kb?.parameterValues.enable_browse_documents).toBe(true);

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
});
