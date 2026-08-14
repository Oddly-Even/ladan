/**
 * Deep-retrieve LangGraph — the server-side multi-hop retrieval + grading
 * loop behind the `deep_retrieve` MCP tool.
 *
 * Unlike the qa graph (which ends in prose synthesis), this graph returns
 * *ranked, grounded chunks* — the client model writes the answer. The loop:
 *
 *   1. analyze   — the judge turns the question into 1-3 focused search
 *                  queries (query decomposition / Adaptive-RAG routing).
 *   2. retrieve  — run `searchKnowledge` (precise / chunk-level, no page
 *                  expansion) for each pending query; accumulate + dedupe
 *                  candidates by chunkId.
 *   3. grade     — the judge marks which candidates are relevant to the
 *                  ORIGINAL question, whether they're sufficient, and—if
 *                  not—a refined query targeting the gap (CRAG-style).
 *   4. (loop)    — refine → retrieve again, bounded by `maxHops`.
 *   5. assemble  — sort the relevant chunks by score, trim to topK.
 *
 * The judge is the operator-configured completion model. It is isolated
 * behind the `DeepRetrieveJudge` interface so tests inject a deterministic
 * judge instead of mocking the AI SDK. Every judge call records a
 * `usage_event` (phases `deep-retrieve-analyze` / `deep-retrieve-grade`);
 * the per-query embeddings record `search-embed` via `searchKnowledge`.
 *
 * Built as a factory so credentials resolve per-invocation, never at module
 * load — same discipline as `buildQaGraph`.
 */
import { Annotation, START, END, StateGraph } from "@langchain/langgraph";
import { generateObject } from "ai";
import { z } from "zod";
import type { LanguageModelV3 } from "@ai-sdk/provider";

import { chatModelForCredential, resolveCompletionModel } from "@/lib/llm/chat-model";
import { loadProviderCredential } from "@/lib/providers/credentials";
import { searchKnowledge, type SearchHit, type SearchDeps } from "@/lib/mcp/search-service";
import type { FormatFamily } from "@/lib/mcp/format-families";
import type { PageType } from "@/lib/db/chunk-embedding-tables";
import { recordLlmUsage } from "@/lib/usage/recorder";
import { llmTelemetry } from "@/lib/usage/telemetry";
import { withLlmSpan } from "@/lib/usage/with-llm-span";
import type { UsageAttribution } from "@/lib/usage/types";

// ---------------------------------------------------------------------------
// Judge — the LLM relevance grader, isolated behind an interface
// ---------------------------------------------------------------------------

export type JudgeCandidate = { title: string | null; text: string };

export type AnalyzeResult = { searchQueries: string[] };

export type GradeResult = {
  /** Indices (into the graded candidate list) the judge deems relevant. */
  relevantIndices: number[];
  /** Whether the relevant candidates suffice to answer the question. */
  sufficient: boolean;
  /** When not sufficient: a refined search query targeting the gap. */
  refinedQuery: string | null;
};

export type DeepRetrieveJudge = {
  analyze(originalQuery: string): Promise<AnalyzeResult>;
  grade(originalQuery: string, candidates: JudgeCandidate[]): Promise<GradeResult>;
};

/** How much of each candidate's text the judge sees while grading. */
const GRADE_SNIPPET_CHARS = 800;

const AnalyzeSchema = z.object({
  searchQueries: z.array(z.string().min(1)).min(1).max(3),
});

const GradeSchema = z.object({
  relevantIndices: z.array(z.number().int()),
  sufficient: z.boolean(),
  refinedQuery: z.string().nullable(),
});

async function buildDefaultChatModel(
  providerCredentialId: string,
  modelName: string,
): Promise<LanguageModelV3> {
  const cred = await loadProviderCredential(providerCredentialId);
  if (!cred) throw new Error(`provider_credential ${providerCredentialId} not found`);
  return chatModelForCredential(cred, modelName);
}

/**
 * The production judge: resolves the operator-configured completion model
 * once, then drives `generateObject` for analyze + grade, recording usage
 * for each call.
 */
async function createCompletionModelJudge(
  completionModelId: string,
  attribution: Omit<UsageAttribution, "phase">,
  buildChatModel?: (
    providerCredentialId: string,
    modelName: string,
  ) => Promise<LanguageModelV3> | LanguageModelV3,
): Promise<DeepRetrieveJudge> {
  const resolved = await resolveCompletionModel(completionModelId);
  const model = buildChatModel
    ? await buildChatModel(resolved.providerCredentialId, resolved.modelName)
    : await buildDefaultChatModel(resolved.providerCredentialId, resolved.modelName);

  async function record(
    phase: "deep-retrieve-analyze" | "deep-retrieve-grade",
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
    async analyze(originalQuery: string): Promise<AnalyzeResult> {
      return withLlmSpan("deep-retrieve-analyze", async () => {
        const startedAt = Date.now();
        const result = await generateObject({
          model,
          schema: AnalyzeSchema,
          system:
            "You turn a user's question into 1-3 focused search queries for a vector knowledge base. " +
            "Each query is 3-8 keywords capturing one angle of the question — not a full sentence. " +
            "Use multiple queries only when the question genuinely spans distinct sub-topics.",
          prompt: `Question: ${originalQuery}\n\nProduce the search queries.`,
          experimental_telemetry: llmTelemetry("deep-retrieve-analyze", {
            ...attribution,
            phase: "deep-retrieve-analyze",
          }),
        });
        await record("deep-retrieve-analyze", result.usage, Date.now() - startedAt);
        return { searchQueries: result.object.searchQueries };
      });
    },

    async grade(originalQuery: string, candidates: JudgeCandidate[]): Promise<GradeResult> {
      return withLlmSpan("deep-retrieve-grade", async () => {
        const startedAt = Date.now();
        const list = candidates
          .map(
            (c, i) => `[${i}] ${c.title ?? "(untitled)"}\n${c.text.slice(0, GRADE_SNIPPET_CHARS)}`,
          )
          .join("\n\n");
        const result = await generateObject({
          model,
          schema: GradeSchema,
          system:
            "You grade retrieved passages for relevance to the user's question. " +
            "Return `relevantIndices` (the indices of passages that help answer it), " +
            "`sufficient` (true if those passages together answer the question), and " +
            "`refinedQuery` (when not sufficient, a short search query targeting the missing " +
            "information; otherwise null). Be strict: exclude passages that are only loosely related.",
          prompt: `Question: ${originalQuery}\n\nPassages:\n${list}`,
          experimental_telemetry: llmTelemetry("deep-retrieve-grade", {
            ...attribution,
            phase: "deep-retrieve-grade",
          }),
        });
        await record("deep-retrieve-grade", result.usage, Date.now() - startedAt);
        return result.object;
      });
    },
  };
}

// ---------------------------------------------------------------------------
// Graph state
// ---------------------------------------------------------------------------

const DeepRetrieveState = Annotation.Root({
  // Inputs:
  query: Annotation<string>(),
  collectionIds: Annotation<string[]>(),
  embeddingModelId: Annotation<string | undefined>(),
  types: Annotation<PageType[] | undefined>(),
  dateFrom: Annotation<string | undefined>(),
  dateTo: Annotation<string | undefined>(),
  tags: Annotation<string[] | undefined>(),
  tagCeiling: Annotation<string[] | undefined>(),
  formats: Annotation<FormatFamily[] | undefined>(),
  metadata: Annotation<Record<string, string | number | boolean> | undefined>(),
  topK: Annotation<number>(),
  maxHops: Annotation<number>(),
  candidatePoolPerQuery: Annotation<number>(),
  attribution: Annotation<Omit<UsageAttribution, "phase">>(),

  // Working:
  pendingQueries: Annotation<string[]>(),
  hop: Annotation<number>(),
  candidates: Annotation<SearchHit[] | undefined>(),
  relevant: Annotation<SearchHit[] | undefined>(),
  result: Annotation<SearchHit[] | undefined>(),
});

type DeepRetrieveStateT = typeof DeepRetrieveState.State;

/** Largest candidate set handed to the judge in one grade call (bounds the prompt). */
const MAX_GRADE_POOL = 30;

// ---------------------------------------------------------------------------
// Progress (best-effort)
// ---------------------------------------------------------------------------

export type DeepRetrieveProgress = (message: string, progress: number, total: number) => void;

type GraphClosures = {
  searchDeps?: SearchDeps;
  judge: DeepRetrieveJudge;
  onProgress?: DeepRetrieveProgress;
};

// ---------------------------------------------------------------------------
// Nodes
// ---------------------------------------------------------------------------

function progressTotal(maxHops: number): number {
  // analyze + (retrieve + grade) per hop + assemble.
  return 2 + maxHops * 2;
}

async function analyzeNode(
  state: DeepRetrieveStateT,
  c: GraphClosures,
): Promise<Partial<DeepRetrieveStateT>> {
  c.onProgress?.("Planning search…", 1, progressTotal(state.maxHops));
  let queries: string[];
  try {
    queries = (await c.judge.analyze(state.query)).searchQueries;
  } catch {
    // Degrade gracefully: a judge failure must not break retrieval.
    queries = [state.query];
  }
  if (queries.length === 0) queries = [state.query];
  return { pendingQueries: queries, hop: 0, candidates: [] };
}

async function retrieveNode(
  state: DeepRetrieveStateT,
  c: GraphClosures,
): Promise<Partial<DeepRetrieveStateT>> {
  c.onProgress?.(
    `Searching (round ${state.hop + 1})…`,
    2 + state.hop * 2,
    progressTotal(state.maxHops),
  );
  const existing = state.candidates ?? [];
  const seen = new Set(existing.map((h) => h.chunkId));
  const merged = [...existing];
  for (const q of state.pendingQueries) {
    const hits = await searchKnowledge(
      {
        collectionIds: state.collectionIds,
        query: q,
        topK: state.candidatePoolPerQuery,
        expand: false, // chunk-level hits are what the judge grades
        types: state.types,
        dateFrom: state.dateFrom,
        dateTo: state.dateTo,
        tags: state.tags,
        tagCeiling: state.tagCeiling,
        formats: state.formats,
        metadata: state.metadata,
        embeddingModelId: state.embeddingModelId,
        attribution: state.attribution,
      },
      c.searchDeps,
    );
    for (const h of hits) {
      if (!seen.has(h.chunkId)) {
        seen.add(h.chunkId);
        merged.push(h);
      }
    }
  }
  merged.sort((a, b) => b.score - a.score);
  return { candidates: merged, pendingQueries: [] };
}

async function gradeNode(
  state: DeepRetrieveStateT,
  c: GraphClosures,
): Promise<Partial<DeepRetrieveStateT>> {
  c.onProgress?.("Grading results…", 3 + state.hop * 2, progressTotal(state.maxHops));
  const candidates = state.candidates ?? [];
  if (candidates.length === 0) {
    return { relevant: [] };
  }
  const pool = candidates.slice(0, MAX_GRADE_POOL);

  let grade: GradeResult;
  try {
    grade = await c.judge.grade(
      state.query,
      pool.map((h) => ({ title: h.title, text: h.text })),
    );
  } catch {
    // Degrade gracefully: keep the pool, stop looping.
    grade = { relevantIndices: pool.map((_, i) => i), sufficient: true, refinedQuery: null };
  }

  const relevant = grade.relevantIndices
    .filter((i) => Number.isInteger(i) && i >= 0 && i < pool.length)
    .map((i) => pool[i]!);

  const enough =
    grade.sufficient || relevant.length >= state.topK || state.hop + 1 >= state.maxHops;

  if (enough || !grade.refinedQuery) {
    return { relevant };
  }
  return { relevant, pendingQueries: [grade.refinedQuery], hop: state.hop + 1 };
}

function decideAfterGrade(state: DeepRetrieveStateT): "retrieve" | "assemble" {
  if ((state.pendingQueries?.length ?? 0) > 0 && state.hop < state.maxHops) return "retrieve";
  return "assemble";
}

function assembleNode(state: DeepRetrieveStateT, c: GraphClosures): Partial<DeepRetrieveStateT> {
  const total = progressTotal(state.maxHops);
  c.onProgress?.("Assembling results…", total, total);
  const relevant = state.relevant ?? [];
  // Fallback: if the judge marked nothing relevant, return the best
  // candidates by score rather than an empty result.
  const base = relevant.length > 0 ? relevant : (state.candidates ?? []);
  const sorted = [...base].sort((a, b) => b.score - a.score);
  return { result: sorted.slice(0, state.topK) };
}

// ---------------------------------------------------------------------------
// Graph factory + runner
// ---------------------------------------------------------------------------

function buildDeepRetrieveGraph(c: GraphClosures) {
  return new StateGraph(DeepRetrieveState)
    .addNode("analyze", (s) => analyzeNode(s, c))
    .addNode("retrieve", (s) => retrieveNode(s, c))
    .addNode("grade", (s) => gradeNode(s, c))
    .addNode("assemble", (s) => assembleNode(s, c))
    .addEdge(START, "analyze")
    .addEdge("analyze", "retrieve")
    .addEdge("retrieve", "grade")
    .addConditionalEdges("grade", decideAfterGrade, {
      retrieve: "retrieve",
      assemble: "assemble",
    })
    .addEdge("assemble", END)
    .compile();
}

export type DeepRetrieveGraphDeps = {
  /** Inject a deterministic embedder in tests (flows into searchKnowledge). */
  searchDeps?: SearchDeps;
  /** Replace the LLM judge entirely (tests). */
  judge?: DeepRetrieveJudge;
  /** Override chat-model construction for the default judge (tests). */
  buildChatModel?: (
    providerCredentialId: string,
    modelName: string,
  ) => Promise<LanguageModelV3> | LanguageModelV3;
};

export type DeepRetrieveInput = {
  query: string;
  collectionIds: string[];
  /** Optional — derived from collections when omitted; asserted to match if set. */
  embeddingModelId?: string;
  /** completion_model.id used as the relevance judge. */
  completionModelId: string;
  /** Final number of ranked chunks to return. */
  topK: number;
  /** Max retrieval rounds (analyze counts as round 0's query source). */
  maxHops: number;
  /** Optional page-type filter (already narrowed against the operator ceiling). */
  types?: PageType[];
  /** Optional ISO-8601 content-date bounds, forwarded to each inner search. */
  dateFrom?: string;
  dateTo?: string;
  /** Caller tag narrowing + operator tag slice, forwarded to each inner search. */
  tags?: string[];
  tagCeiling?: string[];
  /** Format-family and metadata-containment filters, forwarded likewise. */
  formats?: FormatFamily[];
  metadata?: Record<string, string | number | boolean>;
  attribution: Omit<UsageAttribution, "phase">;
};

/**
 * Run the deep-retrieve loop and return the ranked, grounded chunks. The
 * caller (`buildDeepRetrieveTool`) formats them into the standard
 * `search_knowledge` wire shape.
 */
export async function runDeepRetrieve(
  input: DeepRetrieveInput,
  deps: DeepRetrieveGraphDeps = {},
  onProgress?: DeepRetrieveProgress,
): Promise<SearchHit[]> {
  const judge =
    deps.judge ??
    (await createCompletionModelJudge(
      input.completionModelId,
      input.attribution,
      deps.buildChatModel,
    ));
  const graph = buildDeepRetrieveGraph({ searchDeps: deps.searchDeps, judge, onProgress });
  const final = await graph.invoke({
    query: input.query,
    collectionIds: input.collectionIds,
    embeddingModelId: input.embeddingModelId,
    types: input.types,
    dateFrom: input.dateFrom,
    dateTo: input.dateTo,
    tags: input.tags,
    tagCeiling: input.tagCeiling,
    formats: input.formats,
    metadata: input.metadata,
    topK: input.topK,
    maxHops: input.maxHops,
    candidatePoolPerQuery: Math.max(input.topK, 8),
    attribution: input.attribution,
    pendingQueries: [],
    hop: 0,
  });
  return final.result ?? [];
}
