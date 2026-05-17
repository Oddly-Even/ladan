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
import { asc, eq } from "drizzle-orm";
import type { LanguageModelV3 } from "@ai-sdk/provider";

import { db } from "@/lib/db/client";
import { chunk } from "@/lib/db/schema";
import { chatModelForCredential, resolveCompletionModel } from "@/lib/llm/chat-model";
import { loadProviderCredential } from "@/lib/providers/credentials";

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

  chunks: Annotation<Array<{ chunkNo: number; text: string }> | undefined>(),
  chunkSummaries: Annotation<string[] | undefined>(),
  summary: Annotation<string | undefined>(),
});

export type SummarizeGraphState = typeof SummarizeState.State;

export type SummarizeGraphResult = {
  summary: string;
  /** Total chunk count, surfaced so the LLM client can show "summarized N passages". */
  chunkCount: number;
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
  const rows = await db
    .select({ chunkNo: chunk.chunkNo, text: chunk.text })
    .from(chunk)
    .where(eq(chunk.uploadedFileId, state.fileId))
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

  const chatModel = await resolveChatModel(state, deps);
  const summaries = new Array<string>(state.chunks.length);
  const chunks = state.chunks;

  // Bounded concurrency: walk an in-bounds index by all workers — simpler
  // than building a real semaphore for an in-process fan-out.
  let cursor = 0;
  async function worker(): Promise<void> {
    while (cursor < chunks.length) {
      const idx = cursor++;
      const c = chunks[idx]!;
      const { text } = await generateText({
        model: chatModel,
        system:
          "You are summarizing one passage of a larger document. " +
          "Produce a faithful 1-3 sentence summary capturing the key facts and entities. " +
          "Do not invent details; preserve numbers verbatim.",
        prompt: c.text,
      });
      summaries[idx] = text;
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
  const chatModel = await resolveChatModel(state, deps);

  const joined = state.chunkSummaries.map((s, i) => `[Chunk ${i + 1}] ${s}`).join("\n\n");

  const styleSpec =
    state.style === "bullets"
      ? "Format the final summary as a bullet list, one bullet per major topic."
      : state.style === "section_by_section"
        ? "Format the final summary as section-by-section paragraphs, preserving the document's narrative order."
        : "Format the final summary as a concise executive overview, 1-3 paragraphs.";

  const { text } = await generateText({
    model: chatModel,
    system:
      `You are merging per-chunk summaries into one cohesive summary. ${styleSpec} ` +
      "Cite chunk numbers like [Chunk 1] when a claim is anchored to a specific passage.",
    prompt: `Per-chunk summaries:\n${joined}\n\nFinal summary:`,
  });

  return { summary: text };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function resolveChatModel(
  state: SummarizeGraphState,
  deps: SummarizeGraphDeps,
): Promise<LanguageModelV3> {
  const { providerCredentialId, modelName } = await resolveCompletionModel(state.completionModelId);
  if (deps.buildChatModel) {
    return deps.buildChatModel(providerCredentialId, modelName);
  }
  const cred = await loadProviderCredential(providerCredentialId);
  if (!cred) throw new Error(`provider_credential ${providerCredentialId} not found`);
  return chatModelForCredential(cred, modelName);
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
};

export async function runSummarize(
  input: SummarizeGraphInput,
  deps?: SummarizeGraphDeps,
): Promise<SummarizeGraphResult> {
  const graph = buildSummarizeGraph(deps);
  const final = await graph.invoke(input);
  return {
    summary: final.summary ?? "",
    chunkCount: final.chunks?.length ?? 0,
  };
}
