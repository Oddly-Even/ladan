/**
 * Caller-scoped api_key enforcement: a per-key collection + capability ceiling
 * applied at the per-request MCP server build (so MCP wire and the OpenAPI
 * projection both inherit it). Verifies, against a real `knowledge` template
 * server over collections A+B:
 *
 *   - capability scope filters tools/list to the granted bundles (knowledge
 *     keeps search/browse/get; feeds is dropped unless granted);
 *   - collection scope clamps retrieval at build time — a tool whose configured
 *     collections intersect the ceiling survives (narrowed), one with a disjoint
 *     ceiling is dropped entirely;
 *   - an unscoped (legacy) key sees the full surface;
 *   - creator-ceiling attenuation: a scoped minting key cannot mint a child
 *     scope broader than its own (collections or capabilities), while an
 *     operator / unscoped key can.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createMcpServerFromTemplate, type McpServerPublic } from "@/lib/mcp/mcp-servers";
import {
  createApiKey,
  loadApiKeyWithScope,
  resolveApiKeyCeiling,
  setApiKeyScope,
  type ApiKeyCeiling,
} from "@/lib/auth/api-keys";
import { createMcpServerInstance } from "@/lib/mcp/server";
import { authzFromActor } from "@/lib/auth/authz-context";
import { ApiKeyCreateSchema, createApiKeyCommand } from "@/lib/commands/api-keys";
import { closeQueueConnections } from "@/lib/queue/queues";
import type { Capability } from "@/lib/mcp/tools/capabilities";
import "@/mcp-templates";

const DIM = 1536;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, api_key, api_key_collection, collection, embedding_model, embedding_cache, provider_credential RESTART IDENTITY CASCADE`,
  );
});

async function makeEmbeddingModel() {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "Scope test",
    apiKey: "sk-test-XXXX",
  });
  return createEmbeddingModel({
    name: "Test embedding model",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
}

/**
 * A knowledge server over collections A+B exposing the knowledge read cluster,
 * search_feeds (the `feeds` bundle), and ask_user (always-on, ungated) — enough
 * surface to observe both the capability filter and the collection clamp.
 */
async function knowledgeServerOver(slugs: string[]): Promise<McpServerPublic> {
  return createMcpServerFromTemplate({
    slug: "scoped-knowledge",
    name: "Scoped knowledge",
    templateId: "knowledge",
    parameterValues: {
      collections: slugs,
      enable_browse_documents: true,
      enable_get_document: true,
      enable_recent_changes: true,
      enable_feed_search: true,
    },
    auth: { mode: "api_key" },
  });
}

async function toolNamesFor(
  server: McpServerPublic,
  keyCeiling: ApiKeyCeiling | null,
): Promise<string[]> {
  const instance = await createMcpServerInstance({
    mcpServerId: server.id,
    ctx: {
      mcpServerId: server.id,
      mcpServerSlug: server.slug,
      publicBaseUrl: "http://localhost:3001",
      caller: null,
    },
    access: { apiKeyId: "11111111-1111-1111-1111-111111111111", identity: null, keyCeiling },
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await instance.connect(serverTransport);
  const client = new Client({ name: "scope-test", version: "1.0.0" });
  await client.connect(clientTransport);
  try {
    const tools = await client.listTools();
    return tools.tools.map((t) => t.name).sort();
  } finally {
    await client.close();
  }
}

describe("api_key caller-scope enforcement at the per-request build", () => {
  it("an unscoped (legacy) key sees the full tool surface", async () => {
    const model = await makeEmbeddingModel();
    await createCollection({ slug: "a", name: "A", embeddingModelId: model.id });
    await createCollection({ slug: "b", name: "B", embeddingModelId: model.id });
    const server = await knowledgeServerOver(["a", "b"]);

    const names = await toolNamesFor(server, null);
    expect(names).toContain("search_knowledge");
    expect(names).toContain("browse_documents");
    expect(names).toContain("get_document");
    expect(names).toContain("search_feeds");
    expect(names).toContain("ask_user");
  });

  it("a knowledge-only capability scope drops feeds, keeps the knowledge cluster + always-on tools", async () => {
    const model = await makeEmbeddingModel();
    const a = await createCollection({ slug: "a", name: "A", embeddingModelId: model.id });
    await createCollection({ slug: "b", name: "B", embeddingModelId: model.id });
    const server = await knowledgeServerOver(["a", "b"]);

    const names = await toolNamesFor(server, {
      collectionIds: [a.id],
      capabilities: ["knowledge"],
    });
    expect(names).toContain("search_knowledge");
    expect(names).toContain("browse_documents");
    expect(names).toContain("get_document");
    expect(names).toContain("ask_user"); // always-on
    expect(names).not.toContain("search_feeds");
  });

  it("granting feeds alongside knowledge re-exposes search_feeds", async () => {
    const model = await makeEmbeddingModel();
    const a = await createCollection({ slug: "a", name: "A", embeddingModelId: model.id });
    await createCollection({ slug: "b", name: "B", embeddingModelId: model.id });
    const server = await knowledgeServerOver(["a", "b"]);

    const caps: Capability[] = ["knowledge", "feeds"];
    const names = await toolNamesFor(server, { collectionIds: [a.id], capabilities: caps });
    expect(names).toContain("search_knowledge");
    expect(names).toContain("search_feeds");
  });

  it("a collection scope that intersects the server narrows (tool survives)", async () => {
    const model = await makeEmbeddingModel();
    const a = await createCollection({ slug: "a", name: "A", embeddingModelId: model.id });
    await createCollection({ slug: "b", name: "B", embeddingModelId: model.id });
    const server = await knowledgeServerOver(["a", "b"]);

    const names = await toolNamesFor(server, { collectionIds: [a.id], capabilities: null });
    expect(names).toContain("search_knowledge");
    expect(names).toContain("search_feeds");
  });

  it("a collection scope disjoint from the server drops every retrieval tool, keeps always-on", async () => {
    const model = await makeEmbeddingModel();
    await createCollection({ slug: "a", name: "A", embeddingModelId: model.id });
    await createCollection({ slug: "b", name: "B", embeddingModelId: model.id });
    const c = await createCollection({ slug: "c", name: "C", embeddingModelId: model.id });
    const server = await knowledgeServerOver(["a", "b"]); // does NOT include C

    const names = await toolNamesFor(server, { collectionIds: [c.id], capabilities: null });
    expect(names).not.toContain("search_knowledge");
    expect(names).not.toContain("browse_documents");
    expect(names).not.toContain("get_document");
    expect(names).not.toContain("search_feeds");
    expect(names).toContain("ask_user"); // always-on survives the clamp
  });
});

describe("the collection ceiling is tri-state at mint time", () => {
  it("an omitted ceiling mints unrestricted; an EMPTY array mints an explicit empty ceiling", async () => {
    const model = await makeEmbeddingModel();
    const a = await createCollection({ slug: "a", name: "A", embeddingModelId: model.id });

    const omitted = await createApiKey({ name: "omitted" });
    const empty = await createApiKey({ name: "empty", collectionIds: [] });
    const scoped = await createApiKey({ name: "scoped", collectionIds: [a.id] });

    // Both mint zero `api_key_collection` rows — only the flag tells them apart.
    expect((await loadApiKeyWithScope(omitted.id))?.collectionIds).toBeNull();
    expect((await loadApiKeyWithScope(empty.id))?.collectionIds).toEqual([]);
    expect((await loadApiKeyWithScope(scoped.id))?.collectionIds).toEqual([a.id]);

    // …and the request-time ceiling carries the same distinction, which is what
    // the tool build clamps on.
    expect((await resolveApiKeyCeiling(omitted.id)).collectionIds).toBeNull();
    expect((await resolveApiKeyCeiling(empty.id)).collectionIds).toEqual([]);
  });

  it("setApiKeyScope round-trips the tri-state, flag and rows together", async () => {
    const model = await makeEmbeddingModel();
    const a = await createCollection({ slug: "a", name: "A", embeddingModelId: model.id });
    const grant = await createApiKey({ name: "grant", collectionIds: [a.id] });

    expect((await setApiKeyScope(grant.id, { collectionIds: [] }))?.collectionIds).toEqual([]);
    expect((await resolveApiKeyCeiling(grant.id)).collectionIds).toEqual([]);

    expect((await setApiKeyScope(grant.id, { collectionIds: null }))?.collectionIds).toBeNull();
    expect((await resolveApiKeyCeiling(grant.id)).collectionIds).toBeNull();

    expect((await setApiKeyScope(grant.id, { collectionIds: [a.id] }))?.collectionIds).toEqual([
      a.id,
    ]);
  });

  it("an explicit empty ceiling clamps every collection-bearing tool away", async () => {
    const model = await makeEmbeddingModel();
    await createCollection({ slug: "a", name: "A", embeddingModelId: model.id });
    const server = await knowledgeServerOver(["a"]);

    const names = await toolNamesFor(server, { collectionIds: [], capabilities: null });
    expect(names).not.toContain("search_knowledge");
    expect(names).toContain("ask_user");
  });
});

describe("creator-ceiling attenuation on create_api_key", () => {
  async function setup() {
    const model = await makeEmbeddingModel();
    const a = await createCollection({ slug: "a", name: "A", embeddingModelId: model.id });
    const b = await createCollection({ slug: "b", name: "B", embeddingModelId: model.id });
    // A minting key itself scoped to {collections:[A], capabilities:[knowledge]}.
    const minting = await createApiKey({
      name: "minting",
      collectionIds: [a.id],
      capabilities: ["knowledge"],
    });
    const callerAuthz = authzFromActor({
      kind: "api-key",
      apiKeyId: minting.id,
      capabilities: ["knowledge"],
    });
    const operatorAuthz = authzFromActor({
      kind: "operator",
      userId: "00000000-0000-0000-0000-000000000001",
      role: "admin",
    });
    return { a, b, callerAuthz, operatorAuthz };
  }

  it("rejects a capability set whose dependencies are unsatisfied (schema gate)", () => {
    // introspection (get_lineage, estimate_cost) traces and prices retrieval —
    // a grant carrying it without any retrieval bundle is rejected at parse
    // time, before the command runs.
    const bad = ApiKeyCreateSchema.safeParse({
      name: "dangling-introspection",
      capabilities: ["introspection"],
    });
    expect(bad.success).toBe(false);
    expect(JSON.stringify(bad.error?.issues)).toMatch(/requires at least one of/i);

    const ok = ApiKeyCreateSchema.safeParse({
      name: "introspection-with-retrieval",
      capabilities: ["knowledge", "introspection"],
    });
    expect(ok.success).toBe(true);
  });

  it("rejects a child collection outside the minting key's collection ceiling", async () => {
    const { b, callerAuthz } = await setup();
    await expect(
      createApiKeyCommand(callerAuthz, {
        name: "child",
        collections: [b.id], // B is outside the minting key's [A] ceiling
        capabilities: ["knowledge"],
      }),
    ).rejects.toThrow(/outside the minting key/i);
  });

  it("rejects a child capability outside the minting key's capability ceiling", async () => {
    const { a, callerAuthz } = await setup();
    await expect(
      createApiKeyCommand(callerAuthz, {
        name: "child",
        collections: [a.id],
        capabilities: ["file_workbench"], // outside the minting key's [knowledge]
      }),
    ).rejects.toThrow(/outside the minting key/i);
  });

  it("rejects a child that leaves an axis unrestricted while the minting key is scoped", async () => {
    const { a, callerAuthz } = await setup();
    await expect(
      createApiKeyCommand(callerAuthz, {
        name: "child",
        collections: [a.id],
        // capabilities omitted ⇒ "all" — broader than the minting key's [knowledge]
      }),
    ).rejects.toThrow(/unrestricted capabilities/i);
  });

  it("rejects a child surface the minting key doesn't carry", async () => {
    const { a } = await setup();
    const mcpOnly = await createApiKey({
      name: "minting-mcp-only",
      surfaces: ["mcp"],
      collectionIds: [a.id],
      capabilities: ["knowledge"],
    });
    const authz = authzFromActor({
      kind: "api-key",
      apiKeyId: mcpOnly.id,
      capabilities: ["knowledge"],
    });
    await expect(
      createApiKeyCommand(authz, {
        name: "child-rest",
        surfaces: ["mcp", "rest"],
        collections: [a.id],
        capabilities: ["knowledge"],
      }),
    ).rejects.toThrow(/surface/i);
  });

  it("accepts a child fully within the minting key's ceiling", async () => {
    const { a, callerAuthz } = await setup();
    const child = await createApiKeyCommand(callerAuthz, {
      name: "child",
      collections: [a.id],
      capabilities: ["knowledge"],
    });
    expect(child.cleartext).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it("an operator (unscoped) caller can mint a broader key", async () => {
    const { b, operatorAuthz } = await setup();
    const child = await createApiKeyCommand(operatorAuthz, {
      name: "wide",
      collections: [b.id],
      capabilities: ["file_workbench"],
    });
    expect(child.id).toBeTruthy();
  });
});
