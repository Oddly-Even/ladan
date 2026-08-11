/**
 * Overview LangGraph — corpus-level synthesis behind the `overview` MCP tool.
 *
 * Where `search_knowledge` / `deep_retrieve` return *passages* (the client
 * model writes the answer) and `summarize` works over *one file*, this graph
 * produces a finished, cited "lägesbild" by synthesizing across MANY sources:
 *
 *   1. retrieve  — broad, page-level `searchKnowledge` (high topK), optionally
 *                  date-bounded and type-filtered. One full source page per hit.
 *   2. map       — one LLM call per source producing a query-focused summary,
 *                  bounded concurrency (like the summarize graph) so a wide
 *                  retrieval doesn't fan out 100s of provider calls.
 *   3. reduce    — a single grounded synthesis pass that fuses the per-source
 *                  summaries into prose with [n] citations (like the qa graph).
 *
 * Same model-resolution + usage-recording + progress discipline as the other
 * graphs: the operator-configured completion model is resolved once per run
 * (isolated behind a test seam), every LLM call records a `usage_event` (phases
 * `overview-map` / `overview-reduce`; the inner retrieval records `search-embed`
 * via `searchKnowledge`), and the loop emits best-effort `notifications/progress`.
 *
 * Built as a factory so credentials resolve per-invocation, never at module load.
 */
import { Annotation, START, END, StateGraph } from "@langchain/langgraph";
import { generateText } from "ai";
import type { LanguageModelV3 } from "@ai-sdk/provider";

import {
  chatModelForCredential,
  resolveCompletionModel,
  type ResolvedCompletionModel,
} from "@/lib/llm/chat-model";
import { loadProviderCredential } from "@/lib/providers/credentials";
import { searchKnowledge, type SearchHit, type SearchDeps } from "@/lib/mcp/search-service";
import { hitsToCitations, type RetrievalCitation } from "@/lib/mcp/citations";
import { toRetrievedSources, type RetrievedSource } from "@/lib/analytics/query-signal";
import type { PageType } from "@/lib/db/chunk-embedding-tables";
import { recordLlmUsage } from "@/lib/usage/recorder";
import { llmTelemetry } from "@/lib/usage/telemetry";
import { withLlmSpan } from "@/lib/usage/with-llm-span";
import type { CallPhase, UsageAttribution } from "@/lib/usage/types";
import {
  safeScoreGroundedness,
  type GroundednessResult,
  type ScoreGroundednessFn,
} from "@/lib/llm/groundedness";

/** Bounded fan-out for the per-source map step (provider rate-limit guard). */
const MAP_CONCURRENCY = 4;
/** How much of each source page the map step sees (keeps the per-call prompt bounded). */
const MAP_SOURCE_MAX_CHARS = 6_000;

// ---------------------------------------------------------------------------
// Result shape
// ---------------------------------------------------------------------------

/** Alias of the shared retrieval-citation contract (see lib/mcp/citations.ts). */
export type OverviewCitation = RetrievalCitation;

export type OverviewGraphResult = {
  answer: string;
  citations: OverviewCitation[];
  /** Number of distinct sources synthesized — surfaced so the client can show "across N sources". */
  sourceCount: number;
  /** Set when a groundedness model is configured; null otherwise. */
  groundedness: GroundednessResult | null;
  /** The kept sources, projected for the query_signal retrieval record. */
  retrieved: RetrievedSource[] | null;
};

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

const OverviewState = Annotation.Root({
  query: Annotation<string>(),
  collectionIds: Annotation<string[]>(),
  embeddingModelId: Annotation<string | undefined>(),
  types: Annotation<PageType[] | undefined>(),
  dateFrom: Annotation<string | undefined>(),
  tagCeiling: Annotation<string[] | undefined>(),
  dateTo: Annotation<string | undefined>(),
  /** Final number of sources synthesized across. */
  topK: Annotation<number>(),
  /** How many sources to retrieve before (optional) reranking down to `topK`. */
  poolK: Annotation<number>(),
  attribution: Annotation<Omit<UsageAttribution, "phase">>(),

  // Produced:
  hits: Annotation<SearchHit[] | undefined>(),
  sourceSummaries: Annotation<string[] | undefined>(),
  answer: Annotation<string | undefined>(),
  citations: Annotation<OverviewCitation[] | undefined>(),
  groundedness: Annotation<GroundednessResult | null | undefined>(),
  retrieved: Annotation<RetrievedSource[] | null | undefined>(),
});

type OverviewStateT = typeof OverviewState.State;

// ---------------------------------------------------------------------------
// Closures (model + deps + progress), resolved per-invocation
// ---------------------------------------------------------------------------

export type OverviewProgress = (message: string, progress: number, total: number) => void;

type GraphClosures = {
  searchDeps?: SearchDeps;
  resolved: ResolvedCompletionModel;
  chatModel: LanguageModelV3;
  /**
   * Optional reranker: narrows the retrieved pool to the best `topN` sources by
   * relevance before the expensive map step. Injected by the tool (keeps
   * rerank-service out of the graph module); omitted → broad ranking + slice.
   */
  rerank?: (hits: SearchHit[], topN: number) => Promise<SearchHit[]>;
  /** Optional groundedness scorer, injected by the tool when a model is set. */
  scoreGroundedness?: ScoreGroundednessFn;
  onProgress?: OverviewProgress;
};

// retrieve + map + reduce.
const PROGRESS_TOTAL = 3;

// ---------------------------------------------------------------------------
// Nodes
// ---------------------------------------------------------------------------

async function retrieveNode(
  state: OverviewStateT,
  c: GraphClosures,
): Promise<Partial<OverviewStateT>> {
  c.onProgress?.("Retrieving sources…", 1, PROGRESS_TOTAL);
  // Broad mode: full source pages (one per hit), the substrate for synthesis.
  const pool = await searchKnowledge(
    {
      collectionIds: state.collectionIds,
      query: state.query,
      topK: state.poolK,
      types: state.types,
      dateFrom: state.dateFrom,
      dateTo: state.dateTo,
      tagCeiling: state.tagCeiling,
      embeddingModelId: state.embeddingModelId,
      attribution: state.attribution,
    },
    c.searchDeps,
  );
  // Rerank the pool down to the sources we'll actually synthesize, or — without
  // a reranker — take the top `topK` of the dense ranking.
  const hits = c.rerank ? await c.rerank(pool, state.topK) : pool.slice(0, state.topK);
  return { hits };
}

async function mapNode(state: OverviewStateT, c: GraphClosures): Promise<Partial<OverviewStateT>> {
  const hits = state.hits ?? [];
  c.onProgress?.(`Reading ${hits.length} sources…`, 2, PROGRESS_TOTAL);
  if (hits.length === 0) return { sourceSummaries: [] };

  const summaries = new Array<string>(hits.length);
  let cursor = 0;
  async function worker(): Promise<void> {
    while (cursor < hits.length) {
      const idx = cursor++;
      const hit = hits[idx]!;
      const text =
        hit.text.length > MAP_SOURCE_MAX_CHARS
          ? hit.text.slice(0, MAP_SOURCE_MAX_CHARS - 1).trimEnd() + "…"
          : hit.text;
      await withLlmSpan("overview-map", async () => {
        const startedAt = Date.now();
        const result = await generateText({
          model: c.chatModel,
          system:
            "You are extracting what one source says about a specific topic, as input to a broader synthesis. " +
            "Produce a faithful 1-4 sentence summary of THIS source's content that is relevant to the topic. " +
            "If the source says nothing relevant to the topic, reply exactly with 'NOT RELEVANT'. " +
            "Do not invent details; preserve numbers, names, and dates verbatim.",
          prompt: `Topic: ${state.query}\n\nSource "${hit.title ?? "(untitled)"}":\n${text}`,
          experimental_telemetry: llmTelemetry("overview-map", state.attribution),
        });
        summaries[idx] = result.text.trim();
        await recordCompletionUsage(
          c.resolved,
          result,
          Date.now() - startedAt,
          state.attribution,
          "overview-map",
        );
      });
    }
  }
  await Promise.all(Array.from({ length: Math.min(MAP_CONCURRENCY, hits.length) }, () => worker()));

  return { sourceSummaries: summaries };
}

async function reduceNode(
  state: OverviewStateT,
  c: GraphClosures,
): Promise<Partial<OverviewStateT>> {
  c.onProgress?.("Synthesizing overview…", 3, PROGRESS_TOTAL);
  const hits = state.hits ?? [];
  const summaries = state.sourceSummaries ?? [];

  // Drop sources the map step judged irrelevant, then renumber so citation [n]
  // lines up with the citations array the client renders.
  const kept: { hit: SearchHit; summary: string }[] = [];
  for (let i = 0; i < hits.length; i++) {
    const summary = summaries[i]?.trim();
    if (!summary || /^NOT RELEVANT$/i.test(summary)) continue;
    kept.push({ hit: hits[i]!, summary });
  }

  if (kept.length === 0) {
    return {
      answer: `I could not find anything in this knowledge base to build an overview of "${state.query}".`,
      citations: [],
      groundedness: null,
      retrieved: null,
    };
  }

  const citations = hitsToCitations(kept.map(({ hit }) => hit));
  const retrieved = toRetrievedSources(kept.map(({ hit }) => hit));

  const sourceBlock = kept
    .map(({ hit, summary }, i) => {
      const head = hit.section
        ? `${hit.title ?? "(untitled)"} — ${hit.section}`
        : (hit.title ?? "(untitled)");
      return `[${i + 1}] ${head}\n${summary}`;
    })
    .join("\n\n");

  const system =
    "You are writing a concise situational overview ('lägesbild') of a topic for a reader, synthesizing across multiple sources. " +
    "Use ONLY the provided source summaries. Write coherent prose (a few short paragraphs), not a list of per-source notes. " +
    "Cite every claim inline with the bracketed source numbers like [1] [2]. " +
    "Where sources disagree or a point is only partially covered, say so plainly. Do not invent facts beyond the sources.";
  const prompt = `Topic: ${state.query}\n\nSource summaries:\n${sourceBlock}\n\nWrite the overview:`;

  return withLlmSpan("overview-reduce", async () => {
    const startedAt = Date.now();
    const result = await generateText({
      model: c.chatModel,
      system,
      prompt,
      experimental_telemetry: llmTelemetry("overview-reduce", state.attribution),
    });
    await recordCompletionUsage(
      c.resolved,
      result,
      Date.now() - startedAt,
      state.attribution,
      "overview-reduce",
    );
    // Ground the answer against the per-source summaries the reduce step saw
    // (what the synthesizer could actually rely on). Fail-open.
    const groundedness = await safeScoreGroundedness(c.scoreGroundedness, {
      query: state.query,
      answer: result.text,
      sources: kept.map(({ hit, summary }, i) => ({
        n: i + 1,
        title: hit.title,
        text: summary,
      })),
    });
    return { answer: result.text, citations, groundedness, retrieved };
  });
}

async function recordCompletionUsage(
  resolved: ResolvedCompletionModel,
  result: Awaited<ReturnType<typeof generateText>>,
  latencyMs: number,
  attribution: Omit<UsageAttribution, "phase">,
  phase: CallPhase,
): Promise<void> {
  await recordLlmUsage({
    kind: "complete",
    provider: resolved.providerKind,
    modelKind: "completion",
    modelId: resolved.completionModelId,
    modelName: resolved.modelName,
    pricing: resolved.pricing,
    tokens: {
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
      cachedInputTokens: result.usage.inputTokenDetails?.cacheReadTokens,
      reasoningTokens: result.usage.outputTokenDetails?.reasoningTokens,
    },
    latencyMs,
    attribution: { ...attribution, phase },
  });
}

// ---------------------------------------------------------------------------
// Graph factory + runner
// ---------------------------------------------------------------------------

function buildOverviewGraph(c: GraphClosures) {
  return new StateGraph(OverviewState)
    .addNode("retrieve", (s) => retrieveNode(s, c))
    .addNode("map", (s) => mapNode(s, c))
    .addNode("reduce", (s) => reduceNode(s, c))
    .addEdge(START, "retrieve")
    .addEdge("retrieve", "map")
    .addEdge("map", "reduce")
    .addEdge("reduce", END)
    .compile();
}

export type OverviewGraphDeps = {
  /** Inject a deterministic embedder in tests (flows into searchKnowledge). */
  searchDeps?: SearchDeps;
  /** Override chat-model construction (tests). */
  buildChatModel?: (
    providerCredentialId: string,
    modelName: string,
  ) => Promise<LanguageModelV3> | LanguageModelV3;
  /**
   * Optional reranker closure, wired by the tool when a rerank model is
   * configured. Narrows the retrieved pool to the best `topN` before the map
   * step. The graph module stays rerank-service-agnostic.
   */
  rerank?: (hits: SearchHit[], topN: number) => Promise<SearchHit[]>;
  /** Optional groundedness scorer closure, wired by the tool when a model is set. */
  scoreGroundedness?: ScoreGroundednessFn;
};

export type OverviewInput = {
  query: string;
  collectionIds: string[];
  /** Optional — derived from collections when omitted; asserted to match if set. */
  embeddingModelId?: string;
  /** completion_model.id used for the per-source map + the synthesis reduce. */
  completionModelId: string;
  /** Number of sources to synthesize across. */
  topK: number;
  /** Sources to retrieve before reranking down to `topK` (defaults to `topK`). */
  poolK?: number;
  /** Optional page-type filter (already narrowed against the operator ceiling). */
  types?: PageType[];
  /** Operator-pinned content-tag slice — forwarded to the broad retrieve. */
  tagCeiling?: string[];
  /** Optional ISO-8601 content-date bounds, forwarded to the inner search. */
  dateFrom?: string;
  dateTo?: string;
  attribution: Omit<UsageAttribution, "phase">;
};

async function buildDefaultChatModel(
  providerCredentialId: string,
  modelName: string,
): Promise<LanguageModelV3> {
  const cred = await loadProviderCredential(providerCredentialId);
  if (!cred) throw new Error(`provider_credential ${providerCredentialId} not found`);
  return chatModelForCredential(cred, modelName);
}

/**
 * Run the overview graph and return the cited synthesis. The caller
 * (`buildOverviewTool`) formats it into the MCP wire shape.
 */
export async function runOverview(
  input: OverviewInput,
  deps: OverviewGraphDeps = {},
  onProgress?: OverviewProgress,
): Promise<OverviewGraphResult> {
  const resolved = await resolveCompletionModel(input.completionModelId);
  const chatModel = deps.buildChatModel
    ? await deps.buildChatModel(resolved.providerCredentialId, resolved.modelName)
    : await buildDefaultChatModel(resolved.providerCredentialId, resolved.modelName);

  const graph = buildOverviewGraph({
    searchDeps: deps.searchDeps,
    resolved,
    chatModel,
    rerank: deps.rerank,
    scoreGroundedness: deps.scoreGroundedness,
    onProgress,
  });
  const final = await graph.invoke({
    query: input.query,
    collectionIds: input.collectionIds,
    embeddingModelId: input.embeddingModelId,
    types: input.types,
    dateFrom: input.dateFrom,
    tagCeiling: input.tagCeiling,
    dateTo: input.dateTo,
    topK: input.topK,
    poolK: input.poolK ?? input.topK,
    attribution: input.attribution,
  });

  return {
    answer: final.answer ?? "",
    citations: final.citations ?? [],
    sourceCount: final.citations?.length ?? 0,
    groundedness: final.groundedness ?? null,
    retrieved: final.retrieved ?? null,
  };
}
