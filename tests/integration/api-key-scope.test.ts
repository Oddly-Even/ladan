/**
 * Caller-scoped api_key enforcement on the runtime surface: the grant's
 * collection + capability ceiling IS the tool surface (`runtimeToolResolver`
 * derives tools from the ceiling — there is no endpoint config to intersect).
 * Verifies:
 *
 *   - capability scope filters tools/list to the granted bundles (knowledge
 *     keeps search/browse/get; feeds is dropped unless granted);
 *   - the collection ceiling is the corpus — a feeds-tagged collection outside
 *     the ceiling contributes no search_feeds; an empty ceiling drops every
 *     collection-bearing tool but keeps always-on ones;
 *   - the ceiling is tri-state at mint time (null / [] / [ids]);
 *   - creator-ceiling attenuation: a scoped minting key cannot mint a child
 *     scope broader than its own (collections or capabilities), while an
 *     operator / unscoped key can.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { resourceTag } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import {
  createApiKey,
  loadApiKeyWithScope,
  resolveApiKeyCeiling,
  setApiKeyScope,
  type ApiKeyCeiling,
} from "@/lib/auth/api-keys";
import { authzFromActor } from "@/lib/auth/authz-context";
import { ApiKeyCreateSchema, createApiKeyCommand } from "@/lib/commands/api-keys";
import { closeQueueConnections } from "@/lib/queue/queues";
import type { Capability } from "@/lib/mcp/tools/capabilities";
import { connectRuntimeSurface } from "../helpers/runtime-surface";
import "@/mcp-templates";

const DIM = 1536;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE api_key, api_key_collection, collection, embedding_model, embedding_cache, provider_credential, resource_tag RESTART IDENTITY CASCADE`,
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
 * Two plain collections + one feeds-tagged collection — enough corpus to
 * observe both the capability filter (feeds bundle) and the collection axis.
 */
async function seedCorpus() {
  const model = await makeEmbeddingModel();
  const a = await createCollection({ slug: "a", name: "A", embeddingModelId: model.id });
  const b = await createCollection({ slug: "b", name: "B", embeddingModelId: model.id });
  const f = await createCollection({ slug: "f", name: "Feeds", embeddingModelId: model.id });
  // The runtime surface carves the feed corpus out of the ceiling by the
  // system `feeds` resource tag (surface.ts FEEDS_TAG_KEY).
  await db.insert(resourceTag).values({
    resourceType: "collection",
    resourceId: f.id,
    key: "feeds",
    label: "Feeds",
    kind: "system",
  });
  return { a, b, f };
}

async function toolNamesFor(ceiling: ApiKeyCeiling): Promise<string[]> {
  const conn = await connectRuntimeSurface({
    collectionIds: ceiling.collectionIds,
    capabilities: ceiling.capabilities,
  });
  try {
    const tools = await conn.client.listTools();
    return tools.tools.map((t) => t.name).sort();
  } finally {
    await conn.close();
  }
}

describe("api_key caller-scope enforcement on the runtime surface", () => {
  it("an unrestricted (null) ceiling sees every collection's tools", async () => {
    await seedCorpus();

    const names = await toolNamesFor({ collectionIds: null, capabilities: null });
    expect(names).toContain("search_knowledge");
    expect(names).toContain("browse_documents");
    expect(names).toContain("get_document");
    expect(names).toContain("search_feeds");
    expect(names).toContain("ask_user");
  });

  it("a knowledge-only capability scope drops feeds, keeps the knowledge cluster + always-on tools", async () => {
    const { a, f } = await seedCorpus();

    const names = await toolNamesFor({
      collectionIds: [a.id, f.id],
      capabilities: ["knowledge"],
    });
    expect(names).toContain("search_knowledge");
    expect(names).toContain("browse_documents");
    expect(names).toContain("get_document");
    expect(names).toContain("ask_user"); // always-on
    expect(names).not.toContain("search_feeds");
  });

  it("granting feeds alongside knowledge re-exposes search_feeds", async () => {
    const { a, f } = await seedCorpus();

    const caps: Capability[] = ["knowledge", "feeds"];
    const names = await toolNamesFor({ collectionIds: [a.id, f.id], capabilities: caps });
    expect(names).toContain("search_knowledge");
    expect(names).toContain("search_feeds");
  });

  it("the ceiling is the corpus: a feeds collection outside it contributes no search_feeds", async () => {
    const { a } = await seedCorpus();

    const names = await toolNamesFor({ collectionIds: [a.id], capabilities: null });
    expect(names).toContain("search_knowledge");
    expect(names).not.toContain("search_feeds");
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
    // the tool build derives from.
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

  it("an explicit empty ceiling drops every collection-bearing tool, keeps always-on", async () => {
    await seedCorpus();

    const names = await toolNamesFor({ collectionIds: [], capabilities: null });
    expect(names).not.toContain("search_knowledge");
    expect(names).not.toContain("browse_documents");
    expect(names).not.toContain("get_document");
    expect(names).not.toContain("search_feeds");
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

  it("rejects a child that drops or widens the minting key's content-tag slice", async () => {
    const { a } = await setup();
    const sliced = await createApiKey({
      name: "minting-sliced",
      collectionIds: [a.id],
      capabilities: ["knowledge"],
      knowledgeTags: ["bygglov"],
    });
    const authz = authzFromActor({
      kind: "api-key",
      apiKeyId: sliced.id,
      capabilities: ["knowledge"],
    });
    // Dropping the slice reaches the parent's whole corpus — a widening.
    await expect(
      createApiKeyCommand(authz, {
        name: "child-unsliced",
        collections: [a.id],
        capabilities: ["knowledge"],
      }),
    ).rejects.toThrow(/content-tag slice/i);
    // A different key is outside the parent's slice, not a narrowing of it.
    await expect(
      createApiKeyCommand(authz, {
        name: "child-other-slice",
        collections: [a.id],
        capabilities: ["knowledge"],
        knowledgeTags: ["avfall"],
      }),
    ).rejects.toThrow(/content tag\(s\) outside/i);
    // Same slice is fine.
    const ok = await createApiKeyCommand(authz, {
      name: "child-same-slice",
      collections: [a.id],
      capabilities: ["knowledge"],
      knowledgeTags: ["bygglov"],
    });
    expect(ok.cleartext).toMatch(/^[A-Za-z0-9_-]+$/);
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
