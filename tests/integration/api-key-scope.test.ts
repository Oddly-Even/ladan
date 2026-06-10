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
  apiKeyHasAccessToMcp,
  createApiKey,
  resolveApiKeyMcpGrant,
  type ApiKeyCeiling,
} from "@/lib/auth/api-keys";
import { createMcpServerInstance } from "@/lib/mcp/server";
import { authzFromActor } from "@/lib/auth/authz-context";
import { createApiKeyCommand } from "@/lib/commands/api-keys";
import { closeQueueConnections } from "@/lib/queue/queues";
import type { Capability } from "@/lib/mcp/tools/capabilities";
import "@/mcp-templates";

const DIM = 1536;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, api_key, api_key_mcp_server, api_key_collection, collection, embedding_model, embedding_cache, provider_credential RESTART IDENTITY CASCADE`,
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
      enable_ask_user: true,
    },
    auth: { mode: "api_key" },
  });
}

async function toolNamesFor(
  server: McpServerPublic,
  // These tests exercise the collection + capability axes; tool-exposure
  // defaults to flat so the call sites stay focused on what they assert.
  partialCeiling: Omit<ApiKeyCeiling, "toolExposure"> | null,
): Promise<string[]> {
  const keyCeiling: ApiKeyCeiling | null =
    partialCeiling === null ? null : { ...partialCeiling, toolExposure: "flat" };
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

describe("creator-ceiling attenuation on create_api_key", () => {
  async function setup() {
    const model = await makeEmbeddingModel();
    const a = await createCollection({ slug: "a", name: "A", embeddingModelId: model.id });
    const b = await createCollection({ slug: "b", name: "B", embeddingModelId: model.id });
    // A minting key itself scoped to {collections:[A], capabilities:[knowledge]},
    // holding REST apiAccess so a within-ceiling child may carry it too.
    const minting = await createApiKey({
      name: "minting",
      scopeKind: "all",
      apiAccess: true,
      collectionIds: [a.id],
      capabilities: ["knowledge"],
    });
    const callerAuthz = authzFromActor({ kind: "api-key", apiKeyId: minting.id });
    const operatorAuthz = authzFromActor({
      kind: "operator",
      userId: "00000000-0000-0000-0000-000000000001",
      role: "admin",
    });
    return { a, b, callerAuthz, operatorAuthz };
  }

  it("rejects a child collection outside the minting key's collection ceiling", async () => {
    const { b, callerAuthz } = await setup();
    await expect(
      createApiKeyCommand(callerAuthz, {
        name: "child",
        scopeKind: "all",
        apiAccess: true,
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
        scopeKind: "all",
        apiAccess: true,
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
        scopeKind: "all",
        apiAccess: true,
        collections: [a.id],
        // capabilities omitted ⇒ "all" — broader than the minting key's [knowledge]
      }),
    ).rejects.toThrow(/unrestricted capabilities/i);
  });

  it("accepts a child fully within the minting key's ceiling", async () => {
    const { a, callerAuthz } = await setup();
    const child = await createApiKeyCommand(callerAuthz, {
      name: "child",
      scopeKind: "all",
      apiAccess: true,
      collections: [a.id],
      capabilities: ["knowledge"],
    });
    expect(child.cleartext).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it("an operator (unscoped) caller can mint a broader key", async () => {
    const { b, operatorAuthz } = await setup();
    const child = await createApiKeyCommand(operatorAuthz, {
      name: "wide",
      scopeKind: "all",
      apiAccess: true,
      collections: [b.id],
      capabilities: ["file_workbench"],
    });
    expect(child.id).toBeTruthy();
  });

  it("rejects a child with REST api access when the minting key lacks it", async () => {
    const { a } = await setup();
    const noRest = await createApiKey({
      name: "minting-no-rest",
      scopeKind: "all",
      apiAccess: false,
      collectionIds: [a.id],
      capabilities: ["knowledge"],
    });
    const authz = authzFromActor({ kind: "api-key", apiKeyId: noRest.id });
    await expect(
      createApiKeyCommand(authz, {
        name: "child",
        scopeKind: "all",
        apiAccess: true,
        collections: [a.id],
        capabilities: ["knowledge"],
      }),
    ).rejects.toThrow(/without REST api access/i);
  });

  it("a server-restricted minting key cannot widen the server axis", async () => {
    const { a } = await setup();
    const s1 = await knowledgeServerOver([a.slug]);
    const s2 = await createMcpServerFromTemplate({
      slug: "scoped-knowledge-2",
      name: "Scoped knowledge 2",
      templateId: "knowledge",
      parameterValues: { collections: [a.slug] },
      auth: { mode: "api_key" },
    });
    const parent = await createApiKey({
      name: "restricted-parent",
      scopeKind: "restricted",
      mcpServerIds: [s1.id],
      apiAccess: true,
      collectionIds: [a.id],
      capabilities: ["knowledge"],
    });
    const authz = authzFromActor({ kind: "api-key", apiKeyId: parent.id });
    // Global child scope ⇒ wider than the parent's single server.
    await expect(
      createApiKeyCommand(authz, {
        name: "child-global",
        scopeKind: "all",
        apiAccess: false,
        collections: [a.id],
        capabilities: ["knowledge"],
      }),
    ).rejects.toThrow(/global server scope/i);
    // Restricted child naming a server the parent does not reach.
    await expect(
      createApiKeyCommand(authz, {
        name: "child-outside",
        scopeKind: "restricted",
        mcpServerIds: [s2.id],
        apiAccess: false,
        collections: [a.id],
        capabilities: ["knowledge"],
      }),
    ).rejects.toThrow(/outside the minting key's scope/i);
    // A subset of the parent's servers is fine.
    const ok = await createApiKeyCommand(authz, {
      name: "child-subset",
      scopeKind: "restricted",
      mcpServerIds: [s1.id],
      apiAccess: false,
      collections: [a.id],
      capabilities: ["knowledge"],
    });
    expect(ok.id).toBeTruthy();
  });
});

describe("system endpoints are excluded from implicit global scope", () => {
  async function managementServer() {
    return createMcpServerFromTemplate({
      slug: "mgmt-sys-gate",
      name: "Management",
      templateId: "management",
      parameterValues: {},
      auth: { mode: "api_key" },
    });
  }

  it("a global key does not implicitly reach a management endpoint", async () => {
    const mgmt = await managementServer();
    const key = await createApiKey({ name: "global", scopeKind: "all" });
    const grant = await resolveApiKeyMcpGrant(key.id, mgmt.id);
    expect(grant?.hasAccess).toBe(false);
    expect(await apiKeyHasAccessToMcp(key.id, mgmt.id)).toBe(false);
  });

  it("an explicit api_key_mcp_server row still grants management access", async () => {
    const mgmt = await managementServer();
    const key = await createApiKey({
      name: "joined",
      scopeKind: "restricted",
      mcpServerIds: [mgmt.id],
    });
    const grant = await resolveApiKeyMcpGrant(key.id, mgmt.id);
    expect(grant?.hasAccess).toBe(true);
    expect(await apiKeyHasAccessToMcp(key.id, mgmt.id)).toBe(true);
  });

  it("a global key still implicitly reaches data endpoints", async () => {
    const model = await makeEmbeddingModel();
    const a = await createCollection({ slug: "sys-a", name: "A", embeddingModelId: model.id });
    const server = await knowledgeServerOver([a.slug]);
    const key = await createApiKey({ name: "global-data", scopeKind: "all" });
    const grant = await resolveApiKeyMcpGrant(key.id, server.id);
    expect(grant?.hasAccess).toBe(true);
    expect(await apiKeyHasAccessToMcp(key.id, server.id)).toBe(true);
  });
});
