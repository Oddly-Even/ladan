/**
 * Deep-research LangGraph — the server-side "plan → investigate → synthesize"
 * loop behind the `research` MCP tool. It composes the two existing graphs into
 * one finished, cited report:
 *
 *   1. plan        — decompose the question into a few focused sub-questions
 *                    (query planning, like deep_retrieve's analyze but at the
 *                    report level — full sub-questions, not keyword queries).
 *   2. investigate — run the existing `deep_retrieve` graph for each
 *                    sub-question (bounded concurrency), then dedupe the ranked
 *                    passages across sub-questions into one numbered source set.
 *   3. synthesize  — a single grounded reduce that writes a sectioned report
 *                    with [n] citations (like the overview graph's reduce).
 *
 * This is the "deep research" pattern encapsulated server-side behind ONE MCP
 * tool: the client model gets a cited report, not passages it must synthesize.
 * It is the most expensive retrieval strategy (a deep_retrieve loop per
 * sub-question plus two report-level LLM calls), so it is opt-in.
 *
 * Same discipline as the sibling graphs: the completion model is resolved once
 * and reused (isolated behind the `DeepResearchPlanner` seam for tests), every
 * LLM call records a `usage_event` (phases `deep-research-plan` /
 * `deep-research-synthesize`; the inner deep_retrieve loops record their own),
 * and the run emits best-effort `notifications/progress`.
 */
import { Annotation, START, END, StateGraph } from "@langchain/langgraph";
import { generateObject, generateText } from "ai";
import { z } from "zod";
import type { LanguageModelV3 } from "@ai-sdk/provider";

import { chatModelForCredential, resolveCompletionModel } from "@/lib/llm/chat-model";
import { loadProviderCredential } from "@/lib/providers/credentials";
import type { SearchHit, SearchDeps } from "@/lib/mcp/search-service";
import type { FormatFamily } from "@/lib/mcp/format-families";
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
import {
  runDeepRetrieve,
  type DeepRetrieveGraphDeps,
  type DeepRetrieveJudge,
} from "./deep-retrieve";
import type { OverviewCitation } from "./overview";
import { toRetrievedSources, type RetrievedSource } from "@/lib/analytics/query-signal";

/** Bounded fan-out for the per-sub-question deep_retrieve calls. */
const INVESTIGATE_CONCURRENCY = 3;
/** Max sources fed to the synthesis reduce (bounds the prompt). */
const SOURCE_CAP = 16;
/** How much of each source the reduce step sees. */
const SYNTH_SOURCE_MAX_CHARS = 1_200;

// ---------------------------------------------------------------------------
// Planner — the two report-level LLM calls, isolated behind an interface so
// tests inject a deterministic planner instead of mocking the AI SDK.
// ---------------------------------------------------------------------------

export type SynthesisSource = {
  n: number;
  title: string | null;
  section: string | null | undefined;
  text: string;
};

export type DeepResearchPlanner = {
  /** Decompose the question into up to `max` focused sub-questions. */
  plan(query: string, max: number): Promise<string[]>;
  /** Write the cited, sectioned report from the numbered sources. */
  synthesize(query: string, subQuestions: string[], sources: SynthesisSource[]): Promise<string>;
};

const PlanSchema = z.object({
  subQuestions: z.array(z.string().min(1)).min(1).max(5),
});

async function buildDefaultChatModel(
  providerCredentialId: string,
  modelName: string,
): Promise<LanguageModelV3> {
  const cred = await loadProviderCredential(providerCredentialId);
  if (!cred) throw new Error(`provider_credential ${providerCredentialId} not found`);
  return chatModelForCredential(cred, modelName);
}

async function createCompletionModelPlanner(
  completionModelId: string,
  attribution: Omit<UsageAttribution, "phase">,
  buildChatModel?: (
    providerCredentialId: string,
    modelName: string,
  ) => Promise<LanguageModelV3> | LanguageModelV3,
): Promise<DeepResearchPlanner> {
  const resolved = await resolveCompletionModel(completionModelId);
  const model = buildChatModel
    ? await buildChatModel(resolved.providerCredentialId, resolved.modelName)
    : await buildDefaultChatModel(resolved.providerCredentialId, resolved.modelName);

  async function record(
    phase: CallPhase,
    usage: {
      inputTokens?: number;
      outputTokens?: number;
      inputTokenDetails?: { cacheReadTokens?: number };
      outputTokenDetails?: { reasoningTokens?: number };
    },
    latencyMs: number,
  ): Promise<void> {
    await recordLlmUsage({
      kind: "complete",
      provider: resolved.providerKind,
      modelKind: "completion",
      modelId: resolved.completionModelId,
      modelName: resolved.modelName,
      pricing: resolved.pricing,
      tokens: {
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        cachedInputTokens: usage.inputTokenDetails?.cacheReadTokens,
        reasoningTokens: usage.outputTokenDetails?.reasoningTokens,
      },
      latencyMs,
      attribution: { ...attribution, phase },
    });
  }

  return {
    async plan(query: string, max: number): Promise<string[]> {
      return withLlmSpan("deep-research-plan", async () => {
        const startedAt = Date.now();
        const result = await generateObject({
          model,
          schema: PlanSchema,
          system:
            "You plan a research report by breaking a question into focused sub-questions. " +
            `Produce 1-${max} distinct sub-questions that together cover the question; each is a complete question, not keywords. ` +
            "Use a single sub-question when the question is simple. Do not pad with redundant angles.",
          prompt: `Question: ${query}\n\nProduce the sub-questions.`,
          experimental_telemetry: llmTelemetry("deep-research-plan", {
            ...attribution,
            phase: "deep-research-plan",
          }),
        });
        await record("deep-research-plan", result.usage, Date.now() - startedAt);
        return result.object.subQuestions.slice(0, max);
      });
    },

    async synthesize(
      query: string,
      subQuestions: string[],
      sources: SynthesisSource[],
    ): Promise<string> {
      return withLlmSpan("deep-research-synthesize", async () => {
        const startedAt = Date.now();
        const sourceBlock = sources
          .map((s) => {
            const head = s.section
              ? `${s.title ?? "(untitled)"} — ${s.section}`
              : (s.title ?? "(untitled)");
            return `[${s.n}] ${head}\n${s.text}`;
          })
          .join("\n\n");
        const result = await generateText({
          model,
          system:
            "You are writing a structured, cited research report that answers a question by synthesizing across many sources. " +
            "Use ONLY the provided numbered sources. Organize the report with short markdown sections; you may use the sub-questions as a guide. " +
            "Cite every factual claim inline with the bracketed source numbers like [1] [2]. " +
            "Where sources disagree or only partially cover a point, say so plainly. Do not invent facts beyond the sources.",
          prompt:
            `Question: ${query}\n\n` +
            `Sub-questions:\n${subQuestions.map((q, i) => `${i + 1}. ${q}`).join("\n")}\n\n` +
            `Numbered sources:\n${sourceBlock}\n\nWrite the report:`,
          experimental_telemetry: llmTelemetry("deep-research-synthesize", {
            ...attribution,
            phase: "deep-research-synthesize",
          }),
        });
        await record("deep-research-synthesize", result.usage, Date.now() - startedAt);
        return result.text;
      });
    },
  };
}

// ---------------------------------------------------------------------------
// Result + state
// ---------------------------------------------------------------------------

export type DeepResearchGraphResult = {
  answer: string;
  citations: OverviewCitation[];
  /** Number of distinct sources cited in the report. */
  sourceCount: number;
  /** The sub-questions the planner produced (surfaced for transparency). */
  subQuestions: string[];
  /** Set when a groundedness model is configured; null otherwise. */
  groundedness: GroundednessResult | null;
  /** The cited sources, projected for the query_signal retrieval record. */
  retrieved: RetrievedSource[] | null;
};

const DeepResearchState = Annotation.Root({
  query: Annotation<string>(),
  collectionIds: Annotation<string[]>(),
  embeddingModelId: Annotation<string | undefined>(),
  completionModelId: Annotation<string>(),
  types: Annotation<PageType[] | undefined>(),
  dateFrom: Annotation<string | undefined>(),
  dateTo: Annotation<string | undefined>(),
  tags: Annotation<string[] | undefined>(),
  tagCeiling: Annotation<string[] | undefined>(),
  formats: Annotation<FormatFamily[] | undefined>(),
  metadata: Annotation<Record<string, string | number | boolean> | undefined>(),
  maxSubQuestions: Annotation<number>(),
  perQuestionTopK: Annotation<number>(),
  maxHopsPerQuestion: Annotation<number>(),
  attribution: Annotation<Omit<UsageAttribution, "phase">>(),

  // Produced:
  subQuestions: Annotation<string[] | undefined>(),
  sources: Annotation<SearchHit[] | undefined>(),
  answer: Annotation<string | undefined>(),
  citations: Annotation<OverviewCitation[] | undefined>(),
  groundedness: Annotation<GroundednessResult | null | undefined>(),
  retrieved: Annotation<RetrievedSource[] | null | undefined>(),
});

type DeepResearchStateT = typeof DeepResearchState.State;

export type DeepResearchProgress = (message: string, progress: number, total: number) => void;

type GraphClosures = {
  planner: DeepResearchPlanner;
  /** Deps forwarded to each inner deep_retrieve run (searchDeps / judge / buildChatModel). */
  retrieveDeps: DeepRetrieveGraphDeps;
  /** Optional groundedness scorer, injected by the tool when a model is set. */
  scoreGroundedness?: ScoreGroundednessFn;
  onProgress?: DeepResearchProgress;
};

// plan + investigate + synthesize.
const PROGRESS_TOTAL = 3;

// ---------------------------------------------------------------------------
// Nodes
// ---------------------------------------------------------------------------

async function planNode(
  state: DeepResearchStateT,
  c: GraphClosures,
): Promise<Partial<DeepResearchStateT>> {
  c.onProgress?.("Planning the research…", 1, PROGRESS_TOTAL);
  let subQuestions: string[];
  try {
    subQuestions = await c.planner.plan(state.query, state.maxSubQuestions);
  } catch {
    // Degrade gracefully: a planner failure must not break the report.
    subQuestions = [state.query];
  }
  if (subQuestions.length === 0) subQuestions = [state.query];
  return { subQuestions };
}

async function investigateNode(
  state: DeepResearchStateT,
  c: GraphClosures,
): Promise<Partial<DeepResearchStateT>> {
  const subQuestions = state.subQuestions ?? [state.query];
  c.onProgress?.(`Investigating ${subQuestions.length} sub-questions…`, 2, PROGRESS_TOTAL);

  // Run deep_retrieve per sub-question with bounded concurrency, preserving
  // sub-question order so the deduped source set is stable.
  const perQuestion = new Array<SearchHit[]>(subQuestions.length);
  let cursor = 0;
  async function worker(): Promise<void> {
    while (cursor < subQuestions.length) {
      const idx = cursor++;
      perQuestion[idx] = await runDeepRetrieve(
        {
          query: subQuestions[idx]!,
          collectionIds: state.collectionIds,
          embeddingModelId: state.embeddingModelId,
          completionModelId: state.completionModelId,
          topK: state.perQuestionTopK,
          maxHops: state.maxHopsPerQuestion,
          types: state.types,
          dateFrom: state.dateFrom,
          dateTo: state.dateTo,
          tags: state.tags,
          tagCeiling: state.tagCeiling,
          formats: state.formats,
          metadata: state.metadata,
          attribution: state.attribution,
        },
        c.retrieveDeps,
      );
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(INVESTIGATE_CONCURRENCY, subQuestions.length) }, () => worker()),
  );

  // Dedupe across sub-questions by chunkId (a chunk surfaced for two
  // sub-questions is one source), keeping the best score, then cap by score.
  const byChunk = new Map<string, SearchHit>();
  for (const hits of perQuestion) {
    for (const h of hits ?? []) {
      const existing = byChunk.get(h.chunkId);
      if (!existing || h.score > existing.score) byChunk.set(h.chunkId, h);
    }
  }
  const sources = [...byChunk.values()].sort((a, b) => b.score - a.score).slice(0, SOURCE_CAP);
  return { sources };
}

async function synthesizeNode(
  state: DeepResearchStateT,
  c: GraphClosures,
): Promise<Partial<DeepResearchStateT>> {
  c.onProgress?.("Writing the report…", 3, PROGRESS_TOTAL);
  const sources = state.sources ?? [];
  const subQuestions = state.subQuestions ?? [state.query];

  if (sources.length === 0) {
    return {
      answer: `I could not find anything in this knowledge base to build a report on "${state.query}".`,
      citations: [],
      groundedness: null,
      retrieved: null,
    };
  }

  const citations: OverviewCitation[] = sources.map((hit, i) => ({
    n: i + 1,
    title: hit.title,
    source_url: hit.source_url,
    section: hit.section,
    score: hit.score,
    authority_tier: hit.authorityTier,
  }));
  const synthSources: SynthesisSource[] = sources.map((hit, i) => ({
    n: i + 1,
    title: hit.title,
    section: hit.section,
    text:
      hit.text.length > SYNTH_SOURCE_MAX_CHARS
        ? hit.text.slice(0, SYNTH_SOURCE_MAX_CHARS - 1).trimEnd() + "…"
        : hit.text,
  }));

  const answer = await c.planner.synthesize(state.query, subQuestions, synthSources);
  // Ground the report against the same numbered sources the synthesizer saw. Fail-open.
  const groundedness = await safeScoreGroundedness(c.scoreGroundedness, {
    query: state.query,
    answer,
    sources: synthSources.map((s) => ({ n: s.n, title: s.title, text: s.text })),
  });
  return { answer, citations, groundedness, retrieved: toRetrievedSources(sources) };
}

// ---------------------------------------------------------------------------
// Graph factory + runner
// ---------------------------------------------------------------------------

function buildDeepResearchGraph(c: GraphClosures) {
  return new StateGraph(DeepResearchState)
    .addNode("plan", (s) => planNode(s, c))
    .addNode("investigate", (s) => investigateNode(s, c))
    .addNode("synthesize", (s) => synthesizeNode(s, c))
    .addEdge(START, "plan")
    .addEdge("plan", "investigate")
    .addEdge("investigate", "synthesize")
    .addEdge("synthesize", END)
    .compile();
}

export type DeepResearchGraphDeps = {
  /** Inject a deterministic embedder in tests (flows into each deep_retrieve). */
  searchDeps?: SearchDeps;
  /** Replace the report-level planner (tests). */
  planner?: DeepResearchPlanner;
  /** Replace the deep_retrieve judge used by every sub-question (tests). */
  judge?: DeepRetrieveJudge;
  /** Override chat-model construction for the default planner + inner judges (tests). */
  buildChatModel?: (
    providerCredentialId: string,
    modelName: string,
  ) => Promise<LanguageModelV3> | LanguageModelV3;
  /** Optional groundedness scorer closure, wired by the tool when a model is set. */
  scoreGroundedness?: ScoreGroundednessFn;
};

export type DeepResearchInput = {
  query: string;
  collectionIds: string[];
  /** Optional — derived from collections when omitted; asserted to match if set. */
  embeddingModelId?: string;
  /** completion_model.id used for planning, each inner deep_retrieve judge, and synthesis. */
  completionModelId: string;
  /** Max sub-questions the planner may produce. */
  maxSubQuestions: number;
  /** Ranked passages each sub-question's deep_retrieve returns. */
  perQuestionTopK: number;
  /** Max retrieval rounds inside each sub-question's deep_retrieve loop. */
  maxHopsPerQuestion: number;
  /** Optional page-type filter (already narrowed against the operator ceiling). */
  types?: PageType[];
  /** Caller tag narrowing + operator tag slice, forwarded to every inner deep_retrieve. */
  tags?: string[];
  tagCeiling?: string[];
  /** Format-family and metadata filters, forwarded likewise. */
  formats?: FormatFamily[];
  metadata?: Record<string, string | number | boolean>;
  /** Optional ISO-8601 content-date bounds, forwarded to each inner search. */
  dateFrom?: string;
  dateTo?: string;
  attribution: Omit<UsageAttribution, "phase">;
};

/**
 * Run the deep-research graph and return the cited report. The caller
 * (`buildDeepResearchTool`) formats it into the MCP wire shape.
 */
export async function runDeepResearch(
  input: DeepResearchInput,
  deps: DeepResearchGraphDeps = {},
  onProgress?: DeepResearchProgress,
): Promise<DeepResearchGraphResult> {
  const planner =
    deps.planner ??
    (await createCompletionModelPlanner(
      input.completionModelId,
      input.attribution,
      deps.buildChatModel,
    ));
  const retrieveDeps: DeepRetrieveGraphDeps = {
    searchDeps: deps.searchDeps,
    judge: deps.judge,
    buildChatModel: deps.buildChatModel,
  };

  const graph = buildDeepResearchGraph({
    planner,
    retrieveDeps,
    scoreGroundedness: deps.scoreGroundedness,
    onProgress,
  });
  const final = await graph.invoke({
    query: input.query,
    collectionIds: input.collectionIds,
    embeddingModelId: input.embeddingModelId,
    completionModelId: input.completionModelId,
    types: input.types,
    dateFrom: input.dateFrom,
    dateTo: input.dateTo,
    tags: input.tags,
    tagCeiling: input.tagCeiling,
    formats: input.formats,
    metadata: input.metadata,
    maxSubQuestions: input.maxSubQuestions,
    perQuestionTopK: input.perQuestionTopK,
    maxHopsPerQuestion: input.maxHopsPerQuestion,
    attribution: input.attribution,
  });

  return {
    answer: final.answer ?? "",
    citations: final.citations ?? [],
    sourceCount: final.citations?.length ?? 0,
    subQuestions: final.subQuestions ?? [],
    groundedness: final.groundedness ?? null,
    retrieved: final.retrieved ?? null,
  };
}
