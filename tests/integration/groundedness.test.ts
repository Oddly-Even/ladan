/**
 * Runtime groundedness scoring (Phase B of the gap-analytics track).
 *
 *   1. Graph wiring: an injected `scoreGroundedness` closure flows through the
 *      overview + deep_research graphs into their result; absent → null.
 *   2. Tool + scorer: a deep_research tool configured with a groundedness model
 *      runs the real `createGroundednessScorer` (driven by a JSON-returning
 *      deterministic chat model), surfaces `structuredContent.groundedness`,
 *      and writes the score into the `query_signal` row.
 *
 * Embedder is deterministic; the report planner + inner judge are injected, so
 * the only "LLM" the scorer touches is the deterministic JSON model.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { instanceSettings, querySignal } from "@/lib/db/schema";
import { invalidateQueryTrackingCache } from "@/lib/analytics/query-tracking";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCompletionModel } from "@/lib/providers/completion-models";
import { createCollection } from "@/lib/providers/collections";
import { createCrawlSourceForCollection } from "@/lib/sources/crawl-sources";
import { enqueueRunOrThrow as enqueueRun } from "@/lib/sources/crawl-runs";
import { processCrawlRun } from "@/lib/indexer/process-run";
import { createMcpServerInstance } from "@/lib/mcp/server";
import { createMcpServerFromTemplate } from "@/lib/mcp/mcp-servers";
import { runOverview } from "@/lib/llm/graphs/overview";
import {
  runDeepResearch,
  type DeepResearchPlanner,
  type SynthesisSource,
} from "@/lib/llm/graphs/deep-research";
import type { DeepRetrieveJudge } from "@/lib/llm/graphs/deep-retrieve";
import type { GroundednessResult } from "@/lib/llm/groundedness";
import { closeQueueConnections } from "@/lib/queue/queues";
import "@/mcp-templates";

import { deterministicEmbedder } from "../helpers/deterministic-embedder";
import { deterministicChatModel } from "../helpers/deterministic-chat";
import { startFixtureServer, type FixtureServer } from "../helpers/fixture-server";
import { reconcileCollection } from "../helpers/reconcile";

const DIM = 1536;
let fixtureServer: FixtureServer;

afterAll(async () => {
  if (fixtureServer) await fixtureServer.close();
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE query_signal, mcp_server, collection, embedding_model, completion_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk RESTART IDENTITY CASCADE`,
  );
  // query_signal recording is opt-in (default off); these tests assert rows.
  await db
    .insert(instanceSettings)
    .values({ id: "singleton", queryTrackingEnabled: true })
    .onConflictDoUpdate({ target: instanceSettings.id, set: { queryTrackingEnabled: true } });
  invalidateQueryTrackingCache();
});

const passthroughJudge: DeepRetrieveJudge = {
  analyze: async (q) => ({ searchQueries: [q] }),
  grade: async (_q, candidates) => ({
    relevantIndices: candidates.map((_, i) => i),
    sufficient: true,
    refinedQuery: null,
  }),
};

function recordingPlanner(subQuestions: string[]): DeepResearchPlanner {
  return {
    plan: async (_q, max) => subQuestions.slice(0, max),
    synthesize: async (q, _subQs, sources: SynthesisSource[]) =>
      `Report on ${q}. ${sources.map((s) => `[${s.n}]`).join(" ")}`,
  };
}

const deterministicQueryEmbed = async (_collectionId: string, q: string) => {
  const out = await deterministicEmbedder(DIM).doEmbed({ values: [q] });
  const first = out.embeddings[0];
  if (!first) throw new Error("no embedding");
  return first;
};

const FIXED_SCORE: GroundednessResult = {
  score: 0.8,
  unsupportedClaims: ["one unsupported claim"],
  contradictions: [],
  reasoning: "Most claims are supported.",
};

async function setupCollection(slug: string, bodyHtml: string) {
  fixtureServer = await startFixtureServer([{ path: "/page", title: `Page ${slug}`, bodyHtml }]);
  const cred = await createProviderCredential({
    kind: "openai",
    label: `${slug}-cred`,
    apiKey: `sk-test-${slug}-XXXX`,
  });
  const model = await createEmbeddingModel({
    name: `${slug}-model`,
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  const c = await createCollection({ slug, name: `Test ${slug}`, embeddingModelId: model.id });
  const { source } = await createCrawlSourceForCollection(c.slug, {
    url: `${fixtureServer.url}/page`,
    crawlType: "crawl",
    depth: 0,
  });
  const run = await enqueueRun(source.id);
  await processCrawlRun(run.id, {
    embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
  });
  await reconcileCollection(c.id);
  return { collection: c, providerCredentialId: cred.id };
}

describe("groundedness graph wiring", () => {
  it("flows an injected scorer through the overview graph result", async () => {
    const { collection, providerCredentialId } = await setupCollection(
      "gnd-overview",
      "<p>Stadshuset har öppet måndag till fredag 08-17.</p>",
    );
    const completion = await createCompletionModel({
      name: "gnd-overview-chat",
      providerCredentialId,
      modelName: "gpt-4o-mini",
    });

    const withScore = await runOverview(
      {
        query: "öppettider stadshuset",
        collectionIds: [collection.id],
        completionModelId: completion.id,
        topK: 5,
        attribution: { mcpServerId: null, toolName: "overview" },
      },
      {
        searchDeps: { embedQuery: deterministicQueryEmbed },
        buildChatModel: () => deterministicChatModel(),
        scoreGroundedness: async () => FIXED_SCORE,
      },
    );
    expect(withScore.groundedness?.score).toBe(0.8);
    expect(withScore.groundedness?.unsupportedClaims).toEqual(["one unsupported claim"]);

    const withoutScore = await runOverview(
      {
        query: "öppettider stadshuset",
        collectionIds: [collection.id],
        completionModelId: completion.id,
        topK: 5,
        attribution: { mcpServerId: null, toolName: "overview" },
      },
      {
        searchDeps: { embedQuery: deterministicQueryEmbed },
        buildChatModel: () => deterministicChatModel(),
      },
    );
    expect(withoutScore.groundedness).toBeNull();
  });

  it("flows an injected scorer through the deep_research graph result", async () => {
    const { collection } = await setupCollection(
      "gnd-research",
      "<p>Bygglov kostar en avgift som beror på åtgärdens storlek.</p>",
    );
    const result = await runDeepResearch(
      {
        query: "Vad kostar bygglov?",
        collectionIds: [collection.id],
        completionModelId: crypto.randomUUID(), // planner injected → unused
        maxSubQuestions: 2,
        perQuestionTopK: 5,
        maxHopsPerQuestion: 2,
        attribution: { mcpServerId: null, toolName: "research" },
      },
      {
        searchDeps: { embedQuery: deterministicQueryEmbed },
        planner: recordingPlanner(["bygglov avgift"]),
        judge: passthroughJudge,
        scoreGroundedness: async () => FIXED_SCORE,
      },
    );
    expect(result.groundedness?.score).toBe(0.8);
  });
});

describe("deep_research tool — real scorer + query_signal", () => {
  it("scores the report and writes groundedness into the signal row", async () => {
    const { collection, providerCredentialId } = await setupCollection(
      "gnd-tool",
      "<p>Återvinning och sophämtning sköts av kommunen.</p>",
    );
    const researchModel = await createCompletionModel({
      name: "gnd-tool-research",
      providerCredentialId,
      modelName: "gpt-4o-mini",
    });
    const groundednessModel = await createCompletionModel({
      name: "gnd-tool-scorer",
      providerCredentialId,
      modelName: "gpt-4o-mini-grounded",
    });
    const server = await createMcpServerFromTemplate({
      slug: "gnd-tool-mcp",
      name: "Research gnd-tool",
      templateId: "knowledge",
      parameterValues: {
        collections: [collection.slug],
        enable_deep_research: true,
        research_model_id: researchModel.id,
        research_groundedness_model_id: groundednessModel.id,
      },
    });

    const mcp = await createMcpServerInstance({
      mcpServerId: server.id,
      ctx: {
        mcpServerId: server.id,
        mcpServerSlug: "gnd-tool-mcp",
        publicBaseUrl: "http://localhost:3001",
        caller: null,
      },
      toolDeps: {
        searchDeps: { embedQuery: deterministicQueryEmbed },
        deepResearchGraphDeps: {
          planner: recordingPlanner(["återvinning"]),
          judge: passthroughJudge,
          // The scorer's createGroundednessScorer resolves the groundedness
          // model, then calls this to build the chat model it drives with
          // generateObject. Returning the schema JSON gives a deterministic score.
          buildChatModel: () =>
            deterministicChatModel({
              build: () =>
                JSON.stringify({
                  score: 0.6,
                  unsupportedClaims: [],
                  contradictions: ["source A vs source B"],
                  reasoning: "Grounded with one contradiction.",
                }),
            }),
        },
      },
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await mcp.connect(serverTransport);
    const client = new Client({ name: "test-client", version: "1.0.0" });
    await client.connect(clientTransport);

    const result = (await client.callTool({
      name: "research",
      arguments: { query: "Hur fungerar återvinning?", max_sub_questions: 1 },
    })) as {
      structuredContent?: {
        groundedness?: { score: number; contradictions: string[] };
      };
    };
    expect(result.structuredContent?.groundedness?.score).toBe(0.6);
    expect(result.structuredContent?.groundedness?.contradictions).toEqual([
      "source A vs source B",
    ]);

    const rows = await db.select().from(querySignal);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.toolKind).toBe("deep_research");
    expect(rows[0]!.groundedness).toBeCloseTo(0.6, 5);

    await client.close();
  });

  it("a 0% sampling rate skips scoring entirely (no score, null in the signal)", async () => {
    const { collection, providerCredentialId } = await setupCollection(
      "gnd-sample0",
      "<p>Snöröjning på kommunala vägar sker efter prioritetsordning.</p>",
    );
    const researchModel = await createCompletionModel({
      name: "gnd-sample0-research",
      providerCredentialId,
      modelName: "gpt-4o-mini",
    });
    const groundednessModel = await createCompletionModel({
      name: "gnd-sample0-scorer",
      providerCredentialId,
      modelName: "gpt-4o-mini-grounded",
    });
    const server = await createMcpServerFromTemplate({
      slug: "gnd-sample0-mcp",
      name: "Research gnd-sample0",
      templateId: "knowledge",
      parameterValues: {
        collections: [collection.slug],
        enable_deep_research: true,
        research_model_id: researchModel.id,
        research_groundedness_model_id: groundednessModel.id,
        groundedness_sample_percent: 0, // never sample → scorer never runs
      },
    });

    const mcp = await createMcpServerInstance({
      mcpServerId: server.id,
      ctx: {
        mcpServerId: server.id,
        mcpServerSlug: "gnd-sample0-mcp",
        publicBaseUrl: "http://localhost:3001",
        caller: null,
      },
      toolDeps: {
        searchDeps: { embedQuery: deterministicQueryEmbed },
        deepResearchGraphDeps: {
          planner: recordingPlanner(["snöröjning"]),
          judge: passthroughJudge,
          // Would score 0.9 if ever called — the 0% rate must prevent that.
          buildChatModel: () =>
            deterministicChatModel({
              build: () =>
                JSON.stringify({
                  score: 0.9,
                  unsupportedClaims: [],
                  contradictions: [],
                  reasoning: "should not run",
                }),
            }),
        },
      },
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await mcp.connect(serverTransport);
    const client = new Client({ name: "test-client", version: "1.0.0" });
    await client.connect(clientTransport);

    const result = (await client.callTool({
      name: "research",
      arguments: { query: "Hur prioriteras snöröjning?", max_sub_questions: 1 },
    })) as { structuredContent?: { groundedness?: unknown } };
    expect(result.structuredContent?.groundedness).toBeUndefined();

    const [row] = await db.select().from(querySignal);
    expect(row?.groundedness).toBeNull();

    await client.close();
  });
});
