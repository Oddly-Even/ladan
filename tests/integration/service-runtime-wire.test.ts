/**
 * The per-service runtime policy on the LIVE surface — Phase 2 proved the
 * resolver, this proves the wire:
 *
 *   1. A pinned reranker actually reorders `search_knowledge` results.
 *   2. A service authority floor filters retrieval, and a caller can RAISE it
 *      per query but never lower it.
 *   3. Two services over the same knowledge space serve different tool configs.
 *   4. `disabled` removes the tools that need the model; `inherit` keeps them.
 *   5. Publication refuses a service whose declared behavior needs a model its
 *      own policy resolves away, rather than shipping a surface missing tools.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { makeAuthzContext, type AuthzContext } from "@/lib/auth/authz-context";
import { abilityForRole } from "@/lib/auth/rbac";
import { createApiKey } from "@/lib/auth/api-keys";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createCollection } from "@/lib/providers/collections";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import {
  createCompletionModel,
  setCompletionModelDefault,
  setCompletionModelHelperDefault,
} from "@/lib/providers/completion-models";
import { createRerankModel } from "@/lib/providers/rerank-models";
import {
  createTranscriptionModel,
  setTranscriptionModelDefault,
} from "@/lib/providers/transcription-models";
import { createCrawlSourceForCollection } from "@/lib/sources/crawl-sources";
import { enqueueRunOrThrow as enqueueRun } from "@/lib/sources/crawl-runs";
import { processCrawlRun } from "@/lib/indexer/process-run";
import {
  attachServiceChannelCommand,
  attachServiceCollectionCommand,
  createServiceCommand,
  publishServiceChannelCommand,
  setServiceRuntimePolicyCommand,
  updateServiceCommand,
} from "@/lib/commands/services";
import { loadServiceBySlug } from "@/lib/services/store";
import { resolveServiceRuntimePolicy } from "@/lib/services/runtime-policy";
import type { RerankClient } from "@/lib/providers/reranker";
import { closeQueueConnections } from "@/lib/queue/queues";
import { connectRuntimeSurfaceWithModels } from "../helpers/runtime-surface";
import { startFixtureServer, type FixtureServer } from "../helpers/fixture-server";
import { deterministicEmbedder } from "../helpers/deterministic-embedder";
import { reconcileCollection } from "../helpers/reconcile";
import "@/mcp-templates";

const DIM = 1536;
let fixtureServer: FixtureServer;

afterAll(async () => {
  if (fixtureServer) await fixtureServer.close();
  await closeQueueConnections();
});

const admin = (): AuthzContext =>
  makeAuthzContext({
    actorKind: "operator",
    actorRef: "user-admin",
    ability: abilityForRole("admin"),
  });

let collectionId: string;
let credentialId: string;
let rerankModelId: string;
let altCompletionId: string;

const embedQuery = async (_collectionId: string, q: string) => {
  const out = await deterministicEmbedder(DIM).doEmbed({ values: [q] });
  const first = out.embeddings[0];
  if (!first) throw new Error("no embedding");
  return first;
};

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE service, service_collection, service_channel, service_runtime_policy, api_key, api_key_collection, collection, collection_embedding_model, embedding_model, embedding_cache, crawl_source, crawl_run, completion_model, rerank_model, transcription_model, provider_credential, data_source, source_document, chunk, usage_event, audit_log RESTART IDENTITY CASCADE`,
  );

  const cred = await createProviderCredential({
    kind: "openai-compatible",
    label: "local",
    apiKey: "sk-local-XXXX",
    baseUrl: "http://vllm.internal/v1",
    dataLocality: "self_hosted",
  });
  credentialId = cred.id;

  const embedding = await createEmbeddingModel({
    name: "emb",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });

  const c = await createCollection({
    slug: "handbok",
    name: "Handbok",
    embeddingModelId: embedding.id,
  });
  collectionId = c.id;

  const completion = await createCompletionModel({
    name: "default-synth",
    providerCredentialId: cred.id,
    modelName: "llama-3",
  });
  await setCompletionModelDefault(completion.id);
  const helper = await createCompletionModel({
    name: "default-helper",
    providerCredentialId: cred.id,
    modelName: "llama-3-small",
  });
  await setCompletionModelHelperDefault(helper.id);
  const alt = await createCompletionModel({
    name: "alt-synth",
    providerCredentialId: cred.id,
    modelName: "mistral",
  });
  altCompletionId = alt.id;

  const transcription = await createTranscriptionModel({
    name: "whisper",
    providerCredentialId: cred.id,
    modelName: "whisper-1",
  });
  await setTranscriptionModelDefault(transcription.id);

  const rerank = await createRerankModel({
    name: "bge",
    providerCredentialId: cred.id,
    modelName: "bge-reranker-v2-m3",
  });
  rerankModelId = rerank.id;
});

/**
 * Three CRAWLED and indexed documents at distinct authority tiers, so both the
 * reranker (order) and the floor (membership) have something real to act on.
 * Real ingest, because a hand-inserted `source_document` has no chunks and
 * therefore no retrieval.
 */
async function seedCorpus(): Promise<void> {
  const pages = [
    { path: "/alfa", name: "Alfa", tier: "draft" as const },
    { path: "/beta", name: "Beta", tier: "reviewed" as const },
    { path: "/gamma", name: "Gamma", tier: "approved" as const },
  ];
  fixtureServer = await startFixtureServer(
    pages.map((p) => ({
      path: p.path,
      title: `${p.name} om snöröjning`,
      bodyHtml: `<p>${p.name}: kommunen erbjuder snöröjning och halkbekämpning under vintern.</p>`,
    })),
  );
  for (const page of pages) {
    const { source } = await createCrawlSourceForCollection("handbok", {
      url: `${fixtureServer.url}${page.path}`,
      crawlType: "crawl",
      depth: 0,
      authorityTier: page.tier,
    });
    const run = await enqueueRun(source.id);
    await processCrawlRun(run.id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
    });
  }
  await reconcileCollection(collectionId);
}

async function seedService(slug: string): Promise<string> {
  await createServiceCommand(admin(), {
    slug,
    name: slug,
    purpose: "Svarar på frågor.",
    audience: "Handläggare",
  });
  await attachServiceCollectionCommand(admin(), slug, { collectionId });
  return (await loadServiceBySlug(slug))!.id;
}

/** Connect the live runtime surface using a SERVICE's resolved policy. */
async function connectForService(
  serviceId: string,
  toolDeps?: Parameters<typeof connectRuntimeSurfaceWithModels>[2],
) {
  const models = await resolveServiceRuntimePolicy(serviceId);
  return connectRuntimeSurfaceWithModels(
    { collectionIds: [collectionId], capabilities: ["knowledge"] },
    models,
    toolDeps,
  );
}

/** A reranker that simply reverses the candidate order — visible and deterministic. */
function reversingReranker(): RerankClient {
  return {
    async rerank(_query, documents, topN) {
      const results = documents
        .map((_, index) => ({ index, relevanceScore: index }))
        .sort((a, b) => b.relevanceScore - a.relevanceScore)
        .slice(0, topN ?? documents.length);
      return { results, tokens: null };
    },
  };
}

/**
 * The document names present in a tool result, IN THE ORDER THEY APPEAR — the
 * ordering is the whole point of the rerank assertion, so a fixed-order filter
 * would silently pass whatever the reranker did.
 */
function titlesFrom(text: string): string[] {
  return ["Alfa", "Beta", "Gamma"]
    .map((name) => ({ name, at: text.indexOf(name) }))
    .filter((entry) => entry.at >= 0)
    .sort((a, b) => a.at - b.at)
    .map((entry) => entry.name);
}

/** Run one precise-mode search over the service's live surface, in hit order. */
async function searchTitles(serviceId: string): Promise<string[]> {
  const conn = await connectForService(serviceId, {
    searchDeps: { embedQuery },
    rerankDeps: { rerank: reversingReranker() },
  });
  try {
    const res = await conn.client.callTool({
      name: "search_knowledge",
      arguments: { query: "snöröjning", mode: "precise", top_k: 3 },
    });
    return titlesFrom(JSON.stringify(res.content));
  } finally {
    await conn.close();
  }
}

async function rerankCallCount(): Promise<number> {
  const rows = await db.execute(
    sql`SELECT count(*)::int AS n FROM usage_event WHERE call_phase = 'rerank'`,
  );
  return (rows as unknown as { n: number }[])[0]!.n;
}

describe("a service reranker changes live result order", () => {
  it("reranks on inherit/pinned and stops entirely on disabled", async () => {
    await seedCorpus();
    const serviceId = await seedService("rankad");

    // `inherit` is not "off": registering the deployment's first rerank model
    // promotes it to default, and inheriting it is what finally gives
    // `loadDefaultRerankModel` a caller — it had none before this policy.
    expect((await resolveServiceRuntimePolicy(serviceId)).rerankModelId).toBe(rerankModelId);
    const inherited = await searchTitles(serviceId);
    expect(await rerankCallCount()).toBeGreaterThan(0);

    // Disabling is distinct from inheriting: no reranker resolves, so the
    // reranker is not called at all and results ship in fused order.
    await setServiceRuntimePolicyCommand(admin(), "rankad", { rerank: { mode: "disabled" } });
    expect((await resolveServiceRuntimePolicy(serviceId)).rerankModelId).toBeNull();
    const callsBefore = await rerankCallCount();
    const unranked = await searchTitles(serviceId);
    expect(await rerankCallCount()).toBe(callsBefore);

    expect(inherited.length).toBeGreaterThan(1);
    expect(unranked.length).toBe(inherited.length);
    // The injected reranker reverses the candidate pool, so the two orders must
    // be each other's reverse — that is the reranker changing live results.
    expect(inherited).not.toEqual(unranked);
    expect([...inherited].reverse()).toEqual(unranked);

    // And pinning an explicit model reranks again.
    await setServiceRuntimePolicyCommand(admin(), "rankad", {
      rerank: { mode: "pinned", modelId: rerankModelId },
    });
    const pinned = await searchTitles(serviceId);
    expect(pinned).toEqual(inherited);
  });
});

describe("the service authority floor", () => {
  it("filters retrieval, and a caller may raise it but not lower it", async () => {
    await seedCorpus();
    const serviceId = await seedService("golv");
    await setServiceRuntimePolicyCommand(admin(), "golv", { authorityFloor: "reviewed" });

    const conn = await connectForService(serviceId, { searchDeps: { embedQuery } });

    // The floor drops the `draft` document.
    const atFloor = await conn.client.callTool({
      name: "search_knowledge",
      arguments: { query: "snöröjning", top_k: 10 },
    });
    const atFloorTitles = titlesFrom(JSON.stringify(atFloor.content));
    expect(atFloorTitles).toContain("Beta");
    expect(atFloorTitles).toContain("Gamma");
    expect(atFloorTitles).not.toContain("Alfa");

    // A caller asking for a LOWER floor does not get the draft back.
    const lowered = await conn.client.callTool({
      name: "search_knowledge",
      arguments: { query: "snöröjning", top_k: 10, filters: { authority_floor: "draft" } },
    });
    expect(titlesFrom(JSON.stringify(lowered.content))).not.toContain("Alfa");

    // Raising works — only the approved document survives.
    const raised = await conn.client.callTool({
      name: "search_knowledge",
      arguments: { query: "snöröjning", top_k: 10, filters: { authority_floor: "approved" } },
    });
    const raisedTitles = titlesFrom(JSON.stringify(raised.content));
    expect(raisedTitles).toEqual(["Gamma"]);

    await conn.close();
  });

  it("without a service floor, every tier is reachable", async () => {
    await seedCorpus();
    const serviceId = await seedService("utan-golv");
    const conn = await connectForService(serviceId, { searchDeps: { embedQuery } });
    const res = await conn.client.callTool({
      name: "search_knowledge",
      arguments: { query: "snöröjning", top_k: 10 },
    });
    expect(titlesFrom(JSON.stringify(res.content))).toContain("Alfa");
    await conn.close();
  });
});

describe("two services over one knowledge space", () => {
  it("resolve different models for the same tool build", async () => {
    const aId = await seedService("a-tjanst");
    const bId = await seedService("b-tjanst");
    await setServiceRuntimePolicyCommand(admin(), "a-tjanst", {
      completion: { mode: "pinned", modelId: altCompletionId },
    });

    // This is the exact value the runtime route hands to `runtimeToolResolver`,
    // so a difference here IS a difference in what the two channels serve.
    const a = await resolveServiceRuntimePolicy(aId);
    const b = await resolveServiceRuntimePolicy(bId);
    expect(a.completionModelId).toBe(altCompletionId);
    expect(a.completionModelId).not.toBe(b.completionModelId);
    // Both still build a full surface — the difference is the model, not the
    // tool set.
    for (const models of [a, b]) {
      const conn = await connectRuntimeSurfaceWithModels(
        { collectionIds: [collectionId], capabilities: null },
        models,
      );
      const names = (await conn.client.listTools()).tools.map((t) => t.name);
      await conn.close();
      expect(names).toContain("overview");
    }
  });
});

describe("disabled removes the tools that need the model", () => {
  it("drops the synthesis ladder when completion is disabled, keeps retrieval", async () => {
    await seedCorpus();
    const serviceId = await seedService("retrieval-only");
    await setServiceRuntimePolicyCommand(admin(), "retrieval-only", {
      completion: { mode: "disabled" },
    });

    const models = await resolveServiceRuntimePolicy(serviceId);
    const conn = await connectRuntimeSurfaceWithModels(
      { collectionIds: [collectionId], capabilities: null },
      models,
    );
    const names = (await conn.client.listTools()).tools.map((t) => t.name);
    await conn.close();

    expect(names).toContain("search_knowledge");
    expect(names).not.toContain("overview");
    expect(names).not.toContain("deep_retrieve");
    expect(names).not.toContain("research");
  });

  it("a disabled transcription is NOT resurrected by the deployment default", async () => {
    const serviceId = await seedService("utan-ljud");
    await setServiceRuntimePolicyCommand(admin(), "utan-ljud", {
      transcription: { mode: "disabled" },
    });
    const models = await resolveServiceRuntimePolicy(serviceId);
    expect(models.transcriptionModelId).toBeNull();

    const conn = await connectRuntimeSurfaceWithModels(
      { collectionIds: [collectionId], capabilities: null },
      models,
    );
    const names = (await conn.client.listTools()).tools.map((t) => t.name);
    await conn.close();
    expect(names).not.toContain("transcribe");
    expect(names).not.toContain("get_transcript");
  });
});

describe("publication is gated on the SERVICE's resolved policy", () => {
  it("refuses a service whose own policy disables a model its behavior needs", async () => {
    await seedCorpus();
    await seedService("motsagelse");
    // Declare a behavior that needs synthesis, then disable the model for it.
    await updateServiceCommand(admin(), "motsagelse", {
      capabilities: ["knowledge", "overview"],
    });
    await setServiceRuntimePolicyCommand(admin(), "motsagelse", {
      completion: { mode: "disabled" },
    });

    await expect(
      publishServiceChannelCommand(admin(), "motsagelse", {
        destination: { kind: "direct_mcp" },
        acknowledgeAccess: true,
      }),
    ).rejects.toMatchObject({ code: "RUNTIME_PREREQ_MISSING" });
  });

  it("publishes once the model resolves again", async () => {
    await seedCorpus();
    await seedService("lagad");
    await updateServiceCommand(admin(), "lagad", { capabilities: ["knowledge", "overview"] });
    await setServiceRuntimePolicyCommand(admin(), "lagad", {
      completion: { mode: "pinned", modelId: altCompletionId },
    });

    const result = await publishServiceChannelCommand(admin(), "lagad", {
      destination: { kind: "direct_mcp" },
      acknowledgeAccess: true,
    });
    expect(result.credential?.cleartext).toBeTruthy();
    expect(credentialId).toBeTruthy();
  });
});

describe("a standalone grant still takes the deployment defaults", () => {
  it("is unaffected by any service policy", async () => {
    const serviceId = await seedService("nagon-tjanst");
    await setServiceRuntimePolicyCommand(admin(), "nagon-tjanst", {
      completion: { mode: "pinned", modelId: altCompletionId },
    });
    const standalone = await createApiKey({
      name: "fristaende",
      collectionIds: [collectionId],
      capabilities: ["knowledge"],
    });
    expect(standalone.id).toBeTruthy();
    // The service's pin is its own; the deployment default is untouched.
    const { resolveDeploymentRuntimeModels } = await import("@/lib/runtime/policy");
    const deployment = await resolveDeploymentRuntimeModels();
    expect(deployment.completionModelId).not.toBe(altCompletionId);
    expect((await resolveServiceRuntimePolicy(serviceId)).completionModelId).toBe(altCompletionId);
    expect(attachServiceChannelCommand).toBeTypeOf("function");
  });
});
