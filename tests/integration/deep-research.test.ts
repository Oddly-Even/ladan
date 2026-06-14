/**
 * `deep_research` (wire name `research`) tool kind — end-to-end + graph-level.
 *
 *   1. Graph: `runDeepResearch` plans sub-questions, runs a deep_retrieve loop
 *      per sub-question, dedupes the evidence across sub-questions, and hands the
 *      sources to synthesis — verified with an injected planner + judge so no
 *      real completion model is called.
 *   2. Template wiring: the `knowledge` template with `enable_deep_research`
 *      exposes the `research` tool, whose result is a prose report plus
 *      `structuredContent` { answer, citations, source_count, sub_questions }.
 *   3. Progress: a client that passes a progressToken receives
 *      `notifications/progress` while the graph runs.
 *
 * The embedder is the deterministic test embedder; the report-level planner and
 * the inner deep_retrieve judge are both injected.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCompletionModel } from "@/lib/providers/completion-models";
import { createCollection } from "@/lib/providers/collections";
import { createCrawlSourceForCollection } from "@/lib/sources/crawl-sources";
import { enqueueRunOrThrow as enqueueRun } from "@/lib/sources/crawl-runs";
import { processCrawlRun } from "@/lib/indexer/process-run";
import { createMcpServerInstance } from "@/lib/mcp/server";
import { createMcpServerFromTemplate } from "@/lib/mcp/mcp-servers";
import {
  runDeepResearch,
  type DeepResearchPlanner,
  type SynthesisSource,
} from "@/lib/llm/graphs/deep-research";
import type { DeepRetrieveJudge } from "@/lib/llm/graphs/deep-retrieve";
import { closeQueueConnections } from "@/lib/queue/queues";
// Side-effect: register the bundled `knowledge` template.
import "@/mcp-templates";

import { deterministicEmbedder } from "../helpers/deterministic-embedder";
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
    sql`TRUNCATE mcp_server, collection, embedding_model, completion_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk RESTART IDENTITY CASCADE`,
  );
});

/** Single-pass judge for the inner deep_retrieve: one query, all relevant, done. */
const passthroughJudge: DeepRetrieveJudge = {
  analyze: async (q) => ({ searchQueries: [q] }),
  grade: async (_q, candidates) => ({
    relevantIndices: candidates.map((_, i) => i),
    sufficient: true,
    refinedQuery: null,
  }),
};

/** Records the sources synthesis received, so a test can assert dedup + numbering. */
function recordingPlanner(subQuestions: string[]): DeepResearchPlanner & {
  lastSources: SynthesisSource[];
} {
  const p = {
    lastSources: [] as SynthesisSource[],
    plan: async (_q: string, max: number) => subQuestions.slice(0, max),
    synthesize: async (q: string, _subQs: string[], sources: SynthesisSource[]) => {
      p.lastSources = sources;
      return `Report on ${q}. ${sources.map((s) => `[${s.n}]`).join(" ")}`;
    },
  };
  return p;
}

const deterministicQueryEmbed = async (_collectionId: string, q: string) => {
  const out = await deterministicEmbedder(DIM).doEmbed({ values: [q] });
  const first = out.embeddings[0];
  if (!first) throw new Error("no embedding");
  return first;
};

async function setupCollection(slug: string, bodyHtml: string) {
  fixtureServer = await startFixtureServer([
    { path: "/page", title: `Page for ${slug}`, bodyHtml },
  ]);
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

async function knowledgeServerWithResearch(slug: string, bodyHtml: string) {
  const { collection, providerCredentialId } = await setupCollection(slug, bodyHtml);
  const researchModel = await createCompletionModel({
    name: `${slug}-research`,
    providerCredentialId,
    modelName: "gpt-4o-mini",
  });
  const server = await createMcpServerFromTemplate({
    slug: `${slug}-mcp`,
    name: `Research ${slug}`,
    templateId: "knowledge",
    parameterValues: {
      collections: [collection.slug],
      enable_deep_research: true,
      research_model_id: researchModel.id,
    },
  });
  return { collection, server };
}

async function connectedClient(mcpServerId: string, planner: DeepResearchPlanner) {
  const server = await createMcpServerInstance({
    mcpServerId,
    ctx: {
      mcpServerId,
      mcpServerSlug: "test",
      publicBaseUrl: "http://localhost:3001",
      caller: null,
    },
    toolDeps: {
      searchDeps: { embedQuery: deterministicQueryEmbed },
      deepResearchGraphDeps: { planner, judge: passthroughJudge },
    },
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await client.connect(clientTransport);
  return { client };
}

describe("deep_research graph", () => {
  it("plans, investigates each sub-question, dedupes evidence, and synthesizes", async () => {
    const { collection } = await setupCollection(
      "dres-graph",
      "<p>Stadshuset har öppet måndag till fredag 08-17. Stängt på helger.</p>",
    );
    const planner = recordingPlanner(["öppettider stadshuset", "stadshuset helger"]);

    const result = await runDeepResearch(
      {
        query: "Vilka öppettider har stadshuset?",
        collectionIds: [collection.id],
        completionModelId: crypto.randomUUID(), // unused — planner + judge injected
        maxSubQuestions: 3,
        perQuestionTopK: 5,
        maxHopsPerQuestion: 2,
        attribution: { mcpServerId: null, toolName: "research" },
      },
      { searchDeps: { embedQuery: deterministicQueryEmbed }, planner, judge: passthroughJudge },
    );

    expect(result.subQuestions).toEqual(["öppettider stadshuset", "stadshuset helger"]);
    // Both sub-questions hit the single seeded page → one deduped source.
    expect(result.sourceCount).toBe(1);
    expect(planner.lastSources).toHaveLength(1);
    expect(planner.lastSources[0]?.n).toBe(1);
    expect(result.citations[0]?.n).toBe(1);
    expect(result.answer).toContain("[1]");
  });
});

describe("deep_research tool kind", () => {
  it("knowledge template exposes the research tool; the call returns a cited report", async () => {
    const { server } = await knowledgeServerWithResearch(
      "dres-wire",
      "<p>Bygglov kostar en avgift som beror på åtgärdens storlek.</p>",
    );
    const { client } = await connectedClient(
      server.id,
      recordingPlanner(["bygglov avgift", "bygglov storlek"]),
    );

    const tools = await client.listTools();
    const names = tools.tools.map((t) => t.name).sort();
    expect(names).toEqual(["ask_user", "research", "search_knowledge", "what_i_can_help_with"]);
    const research = tools.tools.find((t) => t.name === "research")!;
    // Title localizes from MCP_DEFAULT_LOCALE (default "sv").
    expect(research.title).toBe("Djupresearch");

    const result = (await client.callTool({
      name: "research",
      arguments: { query: "Vad kostar bygglov?", max_sub_questions: 2 },
    })) as {
      content: { type: string; text?: string }[];
      structuredContent?: {
        answer: string;
        citations: { n: number }[];
        source_count: number;
        sub_questions: string[];
      };
    };

    const textBlock = result.content.find((b) => b.type === "text")?.text;
    expect(textBlock).toContain("Report on");
    expect(result.structuredContent?.source_count).toBeGreaterThanOrEqual(1);
    expect(result.structuredContent?.sub_questions).toEqual(["bygglov avgift", "bygglov storlek"]);
    expect(result.structuredContent?.citations[0]?.n).toBe(1);

    await client.close();
  });

  it("emits progress notifications while the graph runs", async () => {
    const { server } = await knowledgeServerWithResearch(
      "dres-progress",
      "<p>Återvinning och sophämtning sköts av kommunen.</p>",
    );
    const { client } = await connectedClient(server.id, recordingPlanner(["återvinning"]));

    const messages: string[] = [];
    await client.callTool(
      { name: "research", arguments: { query: "Hur fungerar återvinning?" } },
      undefined,
      { onprogress: (p) => messages.push(p.message ?? "") },
    );
    // At least one update arrived (planning / investigating / writing).
    expect(messages.length).toBeGreaterThanOrEqual(1);

    await client.close();
  });
});
