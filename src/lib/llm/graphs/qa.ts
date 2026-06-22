/**
 * Q&A LangGraph for the file-workbench MCP template.
 *
 * Two nodes:
 *   1. retrieve — call `searchKnowledge` with the resolved pinned-collection
 *      ids and the LLM-supplied `file_ids` (already authorized server-side
 *      before the graph runs). The search service embeds the question itself,
 *      once per embedding model among the targets (pinned collections may
 *      span models; uploaded files carry their own).
 *   2. synthesize — resolve the LLM provider credential, build the chat
 *      model, generate an answer that cites the retrieved sources by
 *      number.
 *
 * Built as a factory (`buildQaGraph(deps?)`) so credentials are resolved
 * per-invocation, never at module load. `deps?` is the test-injection seam.
 *
 * LangSmith tracing is auto-enabled by `@langchain/core` when
 * `LANGCHAIN_TRACING_V2=true` + `LANGCHAIN_API_KEY` are set in the env —
 * no code change required beyond using `@langchain/langgraph`.
 */
import { Annotation, START, END, StateGraph } from "@langchain/langgraph";
import { generateText } from "ai";
import type { LanguageModelV3 } from "@ai-sdk/provider";

import { loadProviderCredential } from "@/lib/providers/credentials";
import { chatModelForCredential, resolveCompletionModel } from "@/lib/llm/chat-model";
import { searchKnowledge, type SearchHit, type SearchDeps } from "@/lib/mcp/search-service";
import type { RetrievalCitation } from "@/lib/mcp/citations";
import { toRetrievedSources, type RetrievedSource } from "@/lib/analytics/query-signal";
import { extractImageRefs, type ImageRef } from "@/lib/files/image-rewrite";
import { recordLlmUsage } from "@/lib/usage/recorder";
import { llmTelemetry } from "@/lib/usage/telemetry";
import { withLlmSpan } from "@/lib/usage/with-llm-span";
import type { UsageAttribution } from "@/lib/usage/types";
import {
  safeScoreGroundedness,
  type GroundednessResult,
  type ScoreGroundednessFn,
} from "@/lib/llm/groundedness";

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

const QaState = Annotation.Root({
  question: Annotation<string>(),
  fileIds: Annotation<string[]>(),
  pinnedCollectionIds: Annotation<string[]>(),
  embeddingModelId: Annotation<string>(),
  /** completion_model.id — resolved inside the synthesize node. */
  completionModelId: Annotation<string>(),
  topK: Annotation<number>(),
  /**
   * Threaded through from the caller (`runQa`) for cost attribution on every
   * LLM call this graph makes. The graph itself enforces the phase per node
   * (search-embed via searchKnowledge / qa-synth) — the caller supplies
   * everything else.
   */
  attribution: Annotation<Omit<UsageAttribution, "phase">>(),

  // Produced:
  hits: Annotation<SearchHit[] | undefined>(),
  answer: Annotation<string | undefined>(),
  citations: Annotation<Citation[] | undefined>(),
  groundedness: Annotation<GroundednessResult | null | undefined>(),
});

export type QaGraphState = typeof QaState.State;

/**
 * The shared retrieval-citation core (see lib/mcp/citations.ts) plus qa-specific
 * extras: the page range and the images referenced by the cited passage.
 */
export type Citation = RetrievalCitation & {
  page_range: string | null | undefined;
  /**
   * Images referenced by this cited passage (inline `![alt](url)` tokens from
   * the chunk text). Lets the answer surface figures from an uploaded document
   * — the calling assistant can inline them, and the `qa` tool also emits them
   * as typed `resource_link` blocks for hosts that render image content.
   */
  images: ImageRef[];
};

export type QaGraphResult = {
  answer: string;
  citations: Citation[];
  /** Set when a groundedness model is configured; null otherwise. */
  groundedness: GroundednessResult | null;
  /** The cited hits, projected for the query_signal retrieval record. */
  retrieved: RetrievedSource[] | null;
};

// ---------------------------------------------------------------------------
// Dep injection (tests)
// ---------------------------------------------------------------------------

/**
 * Test injection seams. Production callers omit and the nodes use the real
 * provider factories.
 */
export type QaGraphDeps = {
  /** Build the chat model for (credentialId, modelName). */
  buildChatModel?: (
    providerCredentialId: string,
    modelName: string,
  ) => Promise<LanguageModelV3> | LanguageModelV3;
  /** Test seam: replaces the underlying defaultEmbedQuery in searchKnowledge.
   *  Convenient for tests that already use `deterministicEmbedder` end-to-end. */
  searchDeps?: SearchDeps;
  /** Optional groundedness scorer, injected by the tool when a model is set. */
  scoreGroundedness?: ScoreGroundednessFn;
};

// ---------------------------------------------------------------------------
// Nodes
// ---------------------------------------------------------------------------

async function retrieveNode(
  state: QaGraphState,
  deps: QaGraphDeps,
): Promise<Partial<QaGraphState>> {
  // searchKnowledge embeds the question itself — once per embedding model
  // among the pinned collections + files — applying each model's query prefix
  // and recording `search-embed` usage with this graph's attribution. Tests
  // inject deps.searchDeps.embedQuery to keep the deterministic-embedder
  // pipeline end-to-end.
  const hits = await searchKnowledge(
    {
      collectionIds: state.pinnedCollectionIds,
      uploadedFileIds: state.fileIds,
      query: state.question,
      topK: state.topK,
      embeddingModelId: state.embeddingModelId,
      attribution: state.attribution,
    },
    deps.searchDeps ?? {},
  );
  return { hits };
}

async function synthesizeNode(
  state: QaGraphState,
  deps: QaGraphDeps,
): Promise<Partial<QaGraphState>> {
  const hits = state.hits ?? [];
  if (hits.length === 0) {
    return {
      answer:
        "I could not find anything relevant to your question in the uploaded files or pinned collections.",
      citations: [],
      groundedness: null,
    };
  }

  const citations: Citation[] = hits.map((h, i) => ({
    n: i + 1,
    title: h.title,
    source_url: h.source_url,
    page_range: h.pageRange,
    section: h.section,
    score: h.score,
    authority_tier: h.authorityTier,
    images: extractImageRefs(h.text),
  }));

  const resolved = await resolveCompletionModel(state.completionModelId);
  const chatModel: LanguageModelV3 = deps.buildChatModel
    ? await deps.buildChatModel(resolved.providerCredentialId, resolved.modelName)
    : await buildDefaultChatModel(resolved.providerCredentialId, resolved.modelName);

  const QA_SOURCE_MAX_CHARS = 6000;
  const sourceBlock = citations
    .map((c, i) => {
      const locator = [c.page_range && `page ${c.page_range}`, c.section]
        .filter(Boolean)
        .join(", ");
      const head = locator ? `${c.title ?? "(untitled)"} — ${locator}` : (c.title ?? "(untitled)");
      let text = hits[i]!.text;
      if (text.length > QA_SOURCE_MAX_CHARS) {
        text = text.slice(0, QA_SOURCE_MAX_CHARS - 1).trimEnd() + "…";
      }
      return `[${c.n}] ${head}\n${text}`;
    })
    .join("\n\n");

  const system =
    "You are a helpful assistant answering questions using only the provided sources. " +
    "Cite sources inline using their bracketed numbers like [1] [2]. " +
    "If the sources do not contain the answer, say so plainly — do not invent facts.";
  const prompt = `Sources:\n${sourceBlock}\n\nQuestion: ${state.question}\n\nAnswer:`;

  return withLlmSpan("qa-synth", async () => {
    const startedAt = Date.now();
    const result = await generateText({
      model: chatModel,
      system,
      prompt,
      experimental_telemetry: llmTelemetry("qa-synth", state.attribution),
    });
    const latencyMs = Date.now() - startedAt;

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
      attribution: { ...state.attribution, phase: "qa-synth" },
    });

    // Optional groundedness check against the same source texts the synthesizer
    // saw. Fail-open: a scoring error leaves groundedness null, never loses the answer.
    const groundedness = await safeScoreGroundedness(deps.scoreGroundedness, {
      query: state.question,
      answer: result.text,
      sources: citations.map((c, i) => ({ n: c.n, title: c.title, text: hits[i]!.text })),
    });

    return { answer: result.text, citations, groundedness };
  });
}

// ---------------------------------------------------------------------------
// Default factories
// ---------------------------------------------------------------------------

async function buildDefaultChatModel(
  providerCredentialId: string,
  modelName: string,
): Promise<LanguageModelV3> {
  const cred = await loadProviderCredential(providerCredentialId);
  if (!cred) throw new Error(`provider_credential ${providerCredentialId} not found`);
  return chatModelForCredential(cred, modelName);
}

// ---------------------------------------------------------------------------
// Graph factory
// ---------------------------------------------------------------------------

export function buildQaGraph(deps: QaGraphDeps = {}) {
  return new StateGraph(QaState)
    .addNode("retrieve", (s) => retrieveNode(s, deps))
    .addNode("synthesize", (s) => synthesizeNode(s, deps))
    .addEdge(START, "retrieve")
    .addEdge("retrieve", "synthesize")
    .addEdge("synthesize", END)
    .compile();
}

export type QaGraphInput = {
  question: string;
  fileIds: string[];
  pinnedCollectionIds: string[];
  embeddingModelId: string;
  /** completion_model.id — resolved inside the synthesize node. */
  completionModelId: string;
  topK: number;
  /**
   * Per-call cost-attribution context. Phase is set internally per node
   * (qa-embed / qa-synth); other fields are passed through verbatim.
   */
  attribution: Omit<UsageAttribution, "phase">;
};

/**
 * Convenience runner — invokes the graph and projects the final state into
 * a clean result shape suitable for the MCP `qa` tool's response.
 */
export async function runQa(input: QaGraphInput, deps?: QaGraphDeps): Promise<QaGraphResult> {
  const graph = buildQaGraph(deps);
  const final = await graph.invoke(input);
  return {
    answer: final.answer ?? "",
    citations: final.citations ?? [],
    groundedness: final.groundedness ?? null,
    retrieved: toRetrievedSources(final.hits ?? []),
  };
}
