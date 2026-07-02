/**
 * Toolflow (assistant-arm) scoring rules — the routing/extraneous edge cases
 * documented in `src/lib/eval/tool-categories.ts`, plus the transcript capping
 * and citation dedupe from `src/lib/eval/transcript.ts`. Pure logic, fast lane.
 */
import { describe, expect, it } from "vitest";

import {
  computeToolflowScore,
  isKnowledgeToolKind,
  KNOWLEDGE_TOOL_KINDS,
  type ObservedToolCall,
} from "@/lib/eval/tool-categories";
import { capTranscript, collectCitations, TRANSCRIPT_BUDGET } from "@/lib/eval/transcript";
import type { EvalTranscriptItem } from "@/lib/eval/types";

const call = (name: string, toolKind: string | null): ObservedToolCall => ({ name, toolKind });

describe("computeToolflowScore", () => {
  it("scores a clean first-call routing hit", () => {
    const s = computeToolflowScore(
      [call("search_knowledge", "search_knowledge")],
      ["search_knowledge"],
      false,
      2,
    );
    expect(s).toEqual({
      calledAnyTool: true,
      knowledgeCalls: 1,
      routingFirstCorrect: true,
      routingAnyCorrect: true,
      extraneousCalls: 0,
      stepsUsed: 2,
    });
  });

  it("skips helper and meta calls before the first knowledge call (not penalized)", () => {
    const s = computeToolflowScore(
      [
        call("get_chat_grounding", "grounding"),
        call("what_i_can_help_with", "describe_scope"),
        call("search_tools", null), // discovery meta-tool: no kind in the map
        call("overview", "overview"),
      ],
      ["overview"],
      false,
      4,
    );
    expect(s.routingFirstCorrect).toBe(true);
    expect(s.extraneousCalls).toBe(0);
    // Helper/meta calls still count toward calledAnyTool.
    expect(s.calledAnyTool).toBe(true);
    expect(s.knowledgeCalls).toBe(1);
  });

  it("marks a late hit: first knowledge call wrong, a later one expected", () => {
    const s = computeToolflowScore(
      [call("search_knowledge", "search_knowledge"), call("overview", "overview")],
      ["overview"],
      false,
      3,
    );
    expect(s.routingFirstCorrect).toBe(false);
    expect(s.routingAnyCorrect).toBe(true);
    expect(s.extraneousCalls).toBe(1);
  });

  it("scores a miss when no knowledge call matches", () => {
    const s = computeToolflowScore(
      [call("search_knowledge", "search_knowledge")],
      ["deep_research"],
      false,
      2,
    );
    expect(s.routingFirstCorrect).toBe(false);
    expect(s.routingAnyCorrect).toBe(false);
    expect(s.extraneousCalls).toBe(1);
  });

  it("no calls at all on a routing-scored question is a miss, not unscored", () => {
    const s = computeToolflowScore([], ["search_knowledge"], false, 1);
    expect(s.calledAnyTool).toBe(false);
    expect(s.routingFirstCorrect).toBe(false);
    expect(s.routingAnyCorrect).toBe(false);
    expect(s.extraneousCalls).toBe(0);
  });

  it("noToolExpected questions never score routing (nulls), helper calls allowed", () => {
    const s = computeToolflowScore([call("get_chat_grounding", "grounding")], [], true, 1);
    expect(s.routingFirstCorrect).toBeNull();
    expect(s.routingAnyCorrect).toBeNull();
    expect(s.extraneousCalls).toBeNull();
    // Compliance is derived from knowledgeCalls === 0 at rollup time.
    expect(s.knowledgeCalls).toBe(0);
  });

  it("empty expectedTools (and not noToolExpected) leaves routing unscored", () => {
    const s = computeToolflowScore([call("overview", "overview")], [], false, 2);
    expect(s.routingFirstCorrect).toBeNull();
    expect(s.extraneousCalls).toBeNull();
    expect(s.knowledgeCalls).toBe(1);
  });

  it("classifies only the routable knowledge kinds", () => {
    expect(isKnowledgeToolKind("search_knowledge")).toBe(true);
    expect(isKnowledgeToolKind("file_workbench_qa")).toBe(true);
    expect(isKnowledgeToolKind("grounding")).toBe(false);
    expect(isKnowledgeToolKind("ask_user")).toBe(false);
    expect(isKnowledgeToolKind("ingest_url")).toBe(false);
    expect(isKnowledgeToolKind("management_op")).toBe(false);
    expect(isKnowledgeToolKind(null)).toBe(false);
    // The retrieval ladder is always routable.
    for (const kind of ["search_knowledge", "deep_retrieve", "overview", "deep_research"]) {
      expect(KNOWLEDGE_TOOL_KINDS.has(kind)).toBe(true);
    }
  });
});

describe("capTranscript", () => {
  it("keeps a small transcript untouched", () => {
    const items: EvalTranscriptItem[] = [
      { type: "system", text: "prompt" },
      { type: "user", text: "question" },
      { type: "tool_result", name: "search_knowledge", text: "short", isError: false },
    ];
    const t = capTranscript(items);
    expect(t.truncated).toBe(false);
    expect(t.items).toHaveLength(3);
  });

  it("stubs the longest tool_result bodies until the budget fits", () => {
    const big = "x".repeat(TRANSCRIPT_BUDGET);
    const items: EvalTranscriptItem[] = [
      { type: "system", text: "prompt" },
      { type: "tool_result", name: "a", text: big, isError: false },
      { type: "tool_result", name: "b", text: "keep me", isError: false },
      { type: "assistant", text: "answer" },
    ];
    const t = capTranscript(items);
    expect(t.truncated).toBe(true);
    const a = t.items[1] as Extract<EvalTranscriptItem, { type: "tool_result" }>;
    const b = t.items[2] as Extract<EvalTranscriptItem, { type: "tool_result" }>;
    expect(a.text.endsWith("… (truncated)")).toBe(true);
    expect(b.text).toBe("keep me");
    expect(JSON.stringify(t.items).length).toBeLessThanOrEqual(TRANSCRIPT_BUDGET);
  });
});

describe("collectCitations", () => {
  it("dedupes by URL across tool results and renumbers", () => {
    const cites = collectCitations([
      {
        citations: [
          { n: 1, title: "A", source_url: "https://x.se/a", score: 0.9 },
          { n: 2, title: "B", source_url: "https://x.se/b" },
        ],
      },
      { citations: [{ n: 1, title: "A again", source_url: "https://x.se/a", score: 0.5 }] },
    ]);
    expect(cites).toHaveLength(2);
    expect(cites[0]).toEqual({ n: 1, title: "A", url: "https://x.se/a", score: 0.9 });
    expect(cites[1]).toEqual({ n: 2, title: "B", url: "https://x.se/b", score: 0 });
  });
});
