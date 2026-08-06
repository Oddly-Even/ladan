/**
 * Assistant-arm (`assistant_chat`) eval end-to-end. Builds a real indexed
 * collection + paired knowledge endpoint + a grant, then drives `runEval` with
 * a scripted tool-calling host model (`toolCallingChatModel`): the host sees
 * the grant's real steering prompt + real tool surface over the in-memory MCP
 * client, and its tool choices are scored as toolflow metrics.
 *
 * Covers: routing hit + persisted transcript + usage attribution, noToolExpected
 * compliance, recipe-backed questions (built body as the user message), A/B
 * steering-prompt override, unknown-recipe pre-flight failure, and fail-open on
 * a crashing host model.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { evalResult, evalRun, sourceDocument, usageEvent } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCompletionModel } from "@/lib/providers/completion-models";
import { seedCollectionWithEndpoint as createCollectionWithPairedMcp } from "../helpers/seed-collection";
import { createApiKey } from "@/lib/auth/api-keys";
import { createCrawlSourceForCollection } from "@/lib/sources/crawl-sources";
import { enqueueRunOrThrow as enqueueRun } from "@/lib/sources/crawl-runs";
import { processCrawlRun } from "@/lib/indexer/process-run";
import { createEvalRun, createEvalSet, upsertQuestion } from "@/lib/eval/store";
import { runEval } from "@/lib/eval/run-eval";
import type { EvalArm, EvalTranscriptItem, ToolflowRollup } from "@/lib/eval/types";
import { closeQueueConnections } from "@/lib/queue/queues";
import { closeEvalQueueConnections } from "@/lib/queue/eval-queue";

import { toolCallingChatModel } from "../helpers/deterministic-chat";
import { deterministicEmbedder } from "../helpers/deterministic-embedder";
import { startFixtureServer, type FixtureServer } from "../helpers/fixture-server";
import { reconcileCollection } from "../helpers/reconcile";

const DIM = 1536;
let fixtureServer: FixtureServer;

afterAll(async () => {
  if (fixtureServer) await fixtureServer.close();
  await closeQueueConnections();
  await closeEvalQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, api_key, collection, embedding_model, completion_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk, eval_set, eval_question, eval_run, eval_result, usage_event RESTART IDENTITY CASCADE`,
  );
});

const deterministicQueryEmbed = async (_collectionId: string, q: string) => {
  const out = await deterministicEmbedder(DIM).doEmbed({ values: [q] });
  const first = out.embeddings[0];
  if (!first) throw new Error("no embedding");
  return first;
};

type Setup = {
  collectionId: string;
  endpointId: string;
  grantId: string;
  hostModelId: string;
  docId: string;
};

/** Fixture collection + paired endpoint + a knowledge-scoped grant + a host model. */
async function setup(slug: string): Promise<Setup> {
  fixtureServer = await startFixtureServer([
    {
      path: "/page",
      title: `Page for ${slug}`,
      bodyHtml: "<p>Du ansöker om bygglov via kommunens e-tjänst.</p>",
    },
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
  const { collection: c, mcpServer: endpoint } = await createCollectionWithPairedMcp({
    slug,
    name: `Test ${slug}`,
    embeddingModelId: model.id,
  });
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

  const grant = await createApiKey({
    name: `${slug}-assistant`,
    surfaces: ["mcp"],
    collectionIds: [c.id],
    capabilities: ["knowledge"],
  });
  const host = await createCompletionModel({
    name: `${slug}-host`,
    providerCredentialId: cred.id,
    modelName: "gpt-4o-mini",
  });
  const [doc] = await db
    .select({ id: sourceDocument.id })
    .from(sourceDocument)
    .where(eq(sourceDocument.collectionId, c.id))
    .limit(1);
  expect(doc).toBeTruthy();
  return {
    collectionId: c.id,
    endpointId: endpoint.id,
    grantId: grant.id,
    hostModelId: host.id,
    docId: doc!.id,
  };
}

function assistantArm(
  s: Setup,
  overrides: Partial<NonNullable<EvalArm["assistant"]>> = {},
): EvalArm {
  return {
    // Grant-level: no endpoint — the arm runs the grant's whole virtual surface.
    source: { kind: "grant", apiKeyId: s.grantId },
    tool: "assistant_chat",
    assistant: {
      hostCompletionModelId: s.hostModelId,
      exposure: "flat",
      steeringPromptOverride: null,
      maxSteps: 6,
      ...overrides,
    },
  };
}

const items = (t: { items: EvalTranscriptItem[] } | null) => t?.items ?? [];

describe("runEval — assistant arm (assistant_chat)", () => {
  it("routes, persists toolflow + transcript, records usage, rolls up", async () => {
    const s = await setup("eval-assistant");
    const set = await createEvalSet({
      collectionIds: [s.collectionId],
      name: "Assistant",
      matchGrain: "document",
    });
    // 1) Routing-scored question: the host should call search_knowledge.
    await upsertQuestion({
      evalSetId: set.id,
      query: "ansöka bygglov",
      expectedSourceIds: [s.docId],
      expectedTools: ["search_knowledge"],
    });
    // 2) Chit-chat: the correct behavior is NO knowledge-tool call.
    await upsertQuestion({
      evalSetId: set.id,
      query: "hej, hur mår du?",
      expectedSourceIds: [],
      noToolExpected: true,
    });
    // 3) Recipe-backed: assistant arms send the built recipe body.
    await upsertQuestion({
      evalSetId: set.id,
      query: "ansöka bygglov",
      expectedSourceIds: [s.docId],
      expectedTools: ["search_knowledge"],
      recipeId: "grounded_answer",
      recipeArgs: { fråga: "ansöka bygglov" },
    });

    const run = await createEvalRun({ evalSetId: set.id, armA: assistantArm(s) });
    await runEval(run.id, {
      searchDeps: { embedQuery: deterministicQueryEmbed },
      buildChatModel: () =>
        toolCallingChatModel({
          noToolPattern: /hej/i,
          pickTool: /search/,
          input: { query: "ansöka bygglov" },
          answer: "TOOLFLOW: grounded answer citing [1].",
        }),
    });

    const [finished] = await db.select().from(evalRun).where(eq(evalRun.id, run.id)).limit(1);
    expect(finished!.status).toBe("completed");

    const results = await db
      .select()
      .from(evalResult)
      .where(eq(evalResult.evalRunId, run.id))
      .orderBy(evalResult.createdAt);
    expect(results.length).toBe(3);
    for (const r of results) expect(r.metricKind).toBe("toolflow");

    // 1) Routing hit with a full transcript.
    const routed = results[0]!;
    expect(routed.calledAnyTool).toBe(true);
    expect(routed.knowledgeCalls).toBe(1);
    expect(routed.routingFirstCorrect).toBe(true);
    expect(routed.routingAnyCorrect).toBe(true);
    expect(routed.extraneousCalls).toBe(0);
    expect(routed.stepsUsed).toBe(2);
    expect(routed.answerText).toContain("TOOLFLOW");
    const routedItems = items(routed.transcript);
    // The system prompt is the grant's REAL generated steering prompt.
    const system = routedItems.find((i) => i.type === "system");
    expect(system && "text" in system ? system.text : "").toContain("USING THE AVAILABLE TOOLS");
    const toolCall = routedItems.find((i) => i.type === "tool_call");
    expect(toolCall && toolCall.type === "tool_call" ? toolCall.toolKind : null).toBe(
      "search_knowledge",
    );
    expect(routedItems.some((i) => i.type === "tool_result")).toBe(true);
    expect(routedItems.some((i) => i.type === "assistant")).toBe(true);
    // The real search tool ran and returned citations.
    expect((routed.citations ?? []).length).toBeGreaterThan(0);

    // 2) No-tool compliance.
    const chitchat = results[1]!;
    expect(chitchat.calledAnyTool).toBe(false);
    expect(chitchat.knowledgeCalls).toBe(0);
    expect(chitchat.routingFirstCorrect).toBeNull();

    // 3) Recipe body was the user message (Swedish default catalog).
    const recipe = results[2]!;
    const userItem = items(recipe.transcript).find((i) => i.type === "user");
    const userText = userItem && "text" in userItem ? userItem.text : "";
    expect(userText).toContain("kunskapsbasen");
    expect(userText).toContain("ansöka bygglov");
    expect(recipe.routingFirstCorrect).toBe(true);

    // Rollup sub-populations.
    const rollup = finished!.summary!.a as ToolflowRollup;
    expect(rollup.metricKind).toBe("toolflow");
    expect(rollup.toolCallRate).toBeCloseTo(1, 6);
    expect(rollup.routingAccuracy).toBeCloseTo(1, 6);
    expect(rollup.noToolCompliance).toBeCloseTo(1, 6);
    expect(rollup.meanExtraneousCalls).toBeCloseTo(0, 6);
    expect(finished!.summary!.questionCount).toBe(3);

    // Host-model cost attributed to the run under the new phase.
    const usage = await db
      .select({ evalRunId: usageEvent.evalRunId })
      .from(usageEvent)
      .where(
        and(eq(usageEvent.callPhase, "eval-assistant-chat"), eq(usageEvent.evalRunId, run.id)),
      );
    expect(usage.length).toBe(3);
  });

  it("A/B: arm B runs under the steering-prompt override, arm A under the real prompt", async () => {
    const s = await setup("eval-assistant-ab");
    const set = await createEvalSet({
      collectionIds: [s.collectionId],
      name: "AB",
      matchGrain: "document",
    });
    await upsertQuestion({
      evalSetId: set.id,
      query: "ansöka bygglov",
      expectedSourceIds: [s.docId],
      expectedTools: ["search_knowledge"],
    });

    const override = "OVERRIDE VARIANT: always look things up with the tools.";
    const run = await createEvalRun({
      evalSetId: set.id,
      armA: assistantArm(s),
      armB: assistantArm(s, { steeringPromptOverride: override }),
    });
    await runEval(run.id, {
      searchDeps: { embedQuery: deterministicQueryEmbed },
      buildChatModel: () =>
        toolCallingChatModel({ pickTool: /search/, input: { query: "ansöka bygglov" } }),
    });

    const results = await db.select().from(evalResult).where(eq(evalResult.evalRunId, run.id));
    const a = results.find((r) => r.variant === "a")!;
    const b = results.find((r) => r.variant === "b")!;
    const systemText = (r: typeof a) => {
      const sys = items(r.transcript).find((i) => i.type === "system");
      return sys && "text" in sys ? sys.text : "";
    };
    expect(systemText(a)).toContain("USING THE AVAILABLE TOOLS");
    expect(systemText(b)).toBe(override);
    expect(b.routingFirstCorrect).toBe(true);

    const [finished] = await db.select().from(evalRun).where(eq(evalRun.id, run.id)).limit(1);
    expect(finished!.summary!.b?.metricKind).toBe("toolflow");
  });

  it("fails the run up front when a question references an unknown recipe", async () => {
    const s = await setup("eval-assistant-badrecipe");
    const set = await createEvalSet({
      collectionIds: [s.collectionId],
      name: "BadRecipe",
      matchGrain: "document",
    });
    await upsertQuestion({
      evalSetId: set.id,
      query: "ansöka bygglov",
      expectedSourceIds: [s.docId],
      recipeId: "no-such-recipe",
    });

    const run = await createEvalRun({ evalSetId: set.id, armA: assistantArm(s) });
    await expect(
      runEval(run.id, { searchDeps: { embedQuery: deterministicQueryEmbed } }),
    ).rejects.toThrow(/unknown recipe/i);
    const [finished] = await db.select().from(evalRun).where(eq(evalRun.id, run.id)).limit(1);
    expect(finished!.status).toBe("failed");
  });

  it("fails open per question when the host model crashes", async () => {
    const s = await setup("eval-assistant-crash");
    const set = await createEvalSet({
      collectionIds: [s.collectionId],
      name: "Crash",
      matchGrain: "document",
    });
    await upsertQuestion({
      evalSetId: set.id,
      query: "ansöka bygglov",
      expectedSourceIds: [s.docId],
      expectedTools: ["search_knowledge"],
    });

    const run = await createEvalRun({ evalSetId: set.id, armA: assistantArm(s) });
    await runEval(run.id, {
      searchDeps: { embedQuery: deterministicQueryEmbed },
      buildChatModel: () => {
        throw new Error("host model unavailable");
      },
    });

    const [finished] = await db.select().from(evalRun).where(eq(evalRun.id, run.id)).limit(1);
    expect(finished!.status).toBe("completed");
    const [result] = await db.select().from(evalResult).where(eq(evalResult.evalRunId, run.id));
    expect(result!.metricKind).toBe("toolflow");
    expect(result!.calledAnyTool).toBe(false);
    // A crashed loop on a routing-scored question is a miss, not unscored.
    expect(result!.routingFirstCorrect).toBe(false);
    const note = items(result!.transcript).find((i) => i.type === "assistant");
    expect(note && "text" in note ? note.text : "").toContain("Run failed");
  });
});
