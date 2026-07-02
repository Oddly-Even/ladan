/**
 * Pure transcript/citation shaping for assistant-arm results — split from
 * `assistant-chat.ts` (which pulls the MCP layer) so the fast unit lane can
 * test the capping and dedupe rules in isolation.
 */
import type { EvalCitation, EvalTranscript, EvalTranscriptItem } from "./types";

/** Per-item body caps + a whole-transcript budget (jsonb rows must stay bounded). */
export const TRANSCRIPT_ARGS_CHARS = 2_000;
export const TRANSCRIPT_RESULT_CHARS = 4_000;
export const TRANSCRIPT_BUDGET = 200_000;

/**
 * Enforce the whole-transcript budget: repeatedly stub the longest
 * tool_result body until the serialized size fits (tool results carry the
 * bulk; the calls and the answer are what the drawer needs to explain a
 * routing score). Sets `truncated` when anything was dropped.
 */
export function capTranscript(items: EvalTranscriptItem[]): EvalTranscript {
  let truncated = false;
  for (;;) {
    if (JSON.stringify(items).length <= TRANSCRIPT_BUDGET) break;
    const longest = items
      .filter(
        (item): item is Extract<EvalTranscriptItem, { type: "tool_result" }> =>
          item.type === "tool_result" && item.text.length > 200,
      )
      .sort((a, b) => b.text.length - a.text.length)[0];
    if (!longest) break; // nothing left to trim — accept the overshoot
    longest.text = `${longest.text.slice(0, 200)}… (truncated)`;
    truncated = true;
  }
  return { items, truncated };
}

/** Citation shape the MCP tools emit inside `structuredContent.citations`. */
export type RawToolCitation = {
  n: number;
  title: string | null;
  source_url: string;
  score?: number;
};

/** Dedupe tool-result citations by URL, renumbering sequentially. */
export function collectCitations(outputs: { citations: RawToolCitation[] }[]): EvalCitation[] {
  const byUrl = new Map<string, EvalCitation>();
  for (const out of outputs) {
    for (const c of out.citations) {
      if (!byUrl.has(c.source_url)) {
        byUrl.set(c.source_url, {
          n: byUrl.size + 1,
          title: c.title,
          url: c.source_url,
          score: c.score ?? 0,
        });
      }
    }
  }
  return [...byUrl.values()];
}
