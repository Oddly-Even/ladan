/**
 * Summarize LangGraph for the file-workbench MCP template. Map-reduce:
 *
 *   1. loadChunks — fetch all chunks for the file ordered by `chunkNo`.
 *      Authorization (mcpServerId + sessionId scoping) is already enforced
 *      by the tool wrapper before the graph runs.
 *   2. mapSummarize — one LLM call per chunk producing a per-chunk summary.
 *      Bounded concurrency (≤ MAP_CONCURRENCY) so we don't fan out 100s of
 *      requests against a provider rate-limit for a large file.
 *   3. reduceSummarize — single LLM call joining the per-chunk summaries
 *      into a final summary, styled per the user's `style` choice.
 *
 * Single-chunk files still run map (one call) and reduce (one call), so
 * the graph shape is identical regardless of file size — predictable
 * latency profile and one observability target in LangSmith.
 *
 * LangSmith tracing auto-enabled by env (`LANGCHAIN_TRACING_V2` + key).
 */
import { Annotation, START, END, StateGraph } from "@langchain/langgraph";
import { generateText } from "ai";
import { asc, eq, sql } from "drizzle-orm";
import type { LanguageModelV3 } from "@ai-sdk/provider";

import { db } from "@/lib/db/client";
import { chunk, uploadedFile } from "@/lib/db/schema";
import {
  chatModelForCredential,
  resolveCompletionModel,
  type ResolvedCompletionModel,
} from "@/lib/llm/chat-model";
import { loadProviderCredential } from "@/lib/providers/credentials";
import { extractImageRefs, type ImageRef } from "@/lib/files/image-rewrite";
import { recordLlmUsage } from "@/lib/usage/recorder";
import { llmTelemetry } from "@/lib/usage/telemetry";
import { withLlmSpan } from "@/lib/usage/with-llm-span";
import type { CallPhase, UsageAttribution } from "@/lib/usage/types";

const MAP_CONCURRENCY = 4;

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

export type SummarizeStyle = "executive" | "bullets" | "section_by_section";

const SummarizeState = Annotation.Root({
  fileId: Annotation<string>(),
  /** completion_model.id — resolved inside the map/reduce nodes. */
  completionModelId: Annotation<string>(),
  style: Annotation<SummarizeStyle>(),
  /**
   * Threaded through from `runSummarize` for per-call cost attribution.
   * Phase is set internally per node (summarize-map / summarize-reduce).
   */
  attribution: Annotation<Omit<UsageAttribution, "phase">>(),

  chunks: Annotation<Array<{ chunkNo: number; text: string }> | undefined>(),
  chunkSummaries: Annotation<string[] | undefined>(),
  summary: Annotation<string | undefined>(),
});

export type SummarizeGraphState = typeof SummarizeState.State;

export type SummarizeGraphResult = {
  summary: string;
  /** Total chunk count, surfaced so the LLM client can show "summarized N passages". */
  chunkCount: number;
  /**
   * Distinct images referenced anywhere in the document (inline `![alt](url)`
   * tokens across all chunks). Lets a summary of an illustrated doc surface its
   * figures — the `summarize` tool emits them as typed `resource_link` blocks.
   */
  images: ImageRef[];
};

// ---------------------------------------------------------------------------
// Dep injection (tests)
// ---------------------------------------------------------------------------

export type SummarizeGraphDeps = {
  /** Build the chat model for (credentialId, modelName). */
  buildChatModel?: (
    providerCredentialId: string,
    modelName: string,
  ) => Promise<LanguageModelV3> | LanguageModelV3;
};

// ---------------------------------------------------------------------------
// Nodes
// ---------------------------------------------------------------------------

async function loadChunksNode(state: SummarizeGraphState): Promise<Partial<SummarizeGraphState>> {
  const [file] = await db
    .select({ embeddingModelId: uploadedFile.embeddingModelId })
    .from(uploadedFile)
    .where(eq(uploadedFile.id, state.fileId))
    .limit(1);
  if (!file) throw new Error(`summarize: uploaded_file ${state.fileId} not found`);

  const rows = await db
    .select({ chunkNo: chunk.chunkNo, text: chunk.text })
    .from(chunk)
    .where(
      sql`${chunk.uploadedFileId} = ${state.fileId} AND ${chunk.embeddingModelId} = ${file.embeddingModelId}`,
    )
    .orderBy(asc(chunk.chunkNo));
  if (rows.length === 0) {
    // No chunks → file isn't indexed yet (caller should have checked status).
    // Bail out with an explicit error so the tool wrapper surfaces a clean
    // message instead of synthesizing nothing.
    throw new Error(`summarize: no chunks found for file ${state.fileId} — is it status='ready'?`);
  }
  return { chunks: rows };
}

async function mapSummarizeNode(
  state: SummarizeGraphState,
  deps: SummarizeGraphDeps,
): Promise<Partial<SummarizeGraphState>> {
  if (!state.chunks) throw new Error("mapSummarizeNode: chunks missing");

  const { resolved, chatModel } = await resolveChatModel(state, deps);
  const summaries = new Array<string>(state.chunks.length);
  const chunks = state.chunks;

  // Bounded concurrency: walk an in-bounds index by all workers — simpler
  // than building a real semaphore for an in-process fan-out.
  let cursor = 0;
  async function worker(): Promise<void> {
    while (cursor < chunks.length) {
      const idx = cursor++;
      const c = chunks[idx]!;
      await withLlmSpan("summarize-map", async () => {
        const startedAt = Date.now();
        const result = await generateText({
          model: chatModel,
          system:
            "You are summarizing one passage of a larger document. " +
            "Produce a faithful 1-3 sentence summary capturing the key facts and entities. " +
            "Do not invent details; preserve numbers verbatim.",
          prompt: c.text,
          experimental_telemetry: llmTelemetry("summarize-map", state.attribution),
        });
        summaries[idx] = result.text;
        // One usage row per chunk so operators see the fan-out shape.
        await recordCompletionUsage(
          resolved,
          result,
          Date.now() - startedAt,
          state.attribution,
          "summarize-map",
        );
      });
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(MAP_CONCURRENCY, chunks.length) }, () => worker()),
  );

  return { chunkSummaries: summaries };
}

async function reduceSummarizeNode(
  state: SummarizeGraphState,
  deps: SummarizeGraphDeps,
): Promise<Partial<SummarizeGraphState>> {
  if (!state.chunkSummaries) throw new Error("reduceSummarizeNode: chunkSummaries missing");
  const { resolved, chatModel } = await resolveChatModel(state, deps);

  const joined = state.chunkSummaries.map((s, i) => `[Chunk ${i + 1}] ${s}`).join("\n\n");

  const styleSpec =
    state.style === "bullets"
      ? "Format the final summary as a bullet list, one bullet per major topic."
      : state.style === "section_by_section"
        ? "Format the final summary as section-by-section paragraphs, preserving the document's narrative order."
        : "Format the final summary as a concise executive overview, 1-3 paragraphs.";

  return withLlmSpan("summarize-reduce", async () => {
    const startedAt = Date.now();
    const result = await generateText({
      model: chatModel,
      system:
        `You are merging per-chunk summaries into one cohesive summary. ${styleSpec} ` +
        "Cite chunk numbers like [Chunk 1] when a claim is anchored to a specific passage.",
      prompt: `Per-chunk summaries:\n${joined}\n\nFinal summary:`,
      experimental_telemetry: llmTelemetry("summarize-reduce", state.attribution),
    });
    await recordCompletionUsage(
      resolved,
      result,
      Date.now() - startedAt,
      state.attribution,
      "summarize-reduce",
    );

    return { summary: result.text };
  });
}

/**
 * Shared usage-recording shim for the map/reduce nodes. Pulls the
 * standard fields off `result.usage` and forwards to the recorder.
 */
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
// Helpers
// ---------------------------------------------------------------------------

async function resolveChatModel(
  state: SummarizeGraphState,
  deps: SummarizeGraphDeps,
): Promise<{ resolved: ResolvedCompletionModel; chatModel: LanguageModelV3 }> {
  const resolved = await resolveCompletionModel(state.completionModelId);
  if (deps.buildChatModel) {
    const chatModel = await deps.buildChatModel(resolved.providerCredentialId, resolved.modelName);
    return { resolved, chatModel };
  }
  const cred = await loadProviderCredential(resolved.providerCredentialId);
  if (!cred) throw new Error(`provider_credential ${resolved.providerCredentialId} not found`);
  return { resolved, chatModel: chatModelForCredential(cred, resolved.modelName) };
}

// ---------------------------------------------------------------------------
// Graph factory
// ---------------------------------------------------------------------------

export function buildSummarizeGraph(deps: SummarizeGraphDeps = {}) {
  return new StateGraph(SummarizeState)
    .addNode("loadChunks", (s) => loadChunksNode(s))
    .addNode("mapSummarize", (s) => mapSummarizeNode(s, deps))
    .addNode("reduceSummarize", (s) => reduceSummarizeNode(s, deps))
    .addEdge(START, "loadChunks")
    .addEdge("loadChunks", "mapSummarize")
    .addEdge("mapSummarize", "reduceSummarize")
    .addEdge("reduceSummarize", END)
    .compile();
}

export type SummarizeGraphInput = {
  fileId: string;
  /** completion_model.id — resolved inside the map/reduce nodes. */
  completionModelId: string;
  style: SummarizeStyle;
  /** Per-call cost-attribution context. Phase is set internally per node. */
  attribution: Omit<UsageAttribution, "phase">;
};

export async function runSummarize(
  input: SummarizeGraphInput,
  deps?: SummarizeGraphDeps,
): Promise<SummarizeGraphResult> {
  const graph = buildSummarizeGraph(deps);
  const final = await graph.invoke(input);
  const chunks = final.chunks ?? [];
  // Collect every image across the document, deduped by URL (the same figure
  // can recur across chunks). Order follows first appearance.
  const seen = new Set<string>();
  const images: ImageRef[] = [];
  for (const c of chunks) {
    for (const ref of extractImageRefs(c.text)) {
      if (seen.has(ref.url)) continue;
      seen.add(ref.url);
      images.push(ref);
    }
  }
  return {
    summary: final.summary ?? "",
    chunkCount: chunks.length,
    images,
  };
}
