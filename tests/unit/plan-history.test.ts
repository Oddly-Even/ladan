/**
 * `foldPlanParts` — the playground chat's history transform. `data-plan` UI
 * parts are dropped by `convertToModelMessages`, so the route folds them into
 * text first; these tests pin the phrasing the model relies on to explain
 * plan mode on later turns.
 */
import { describe, expect, it } from "vitest";
import type { UIMessage } from "ai";

import { foldPlanParts } from "@/lib/mcp/chat/plan-history";
import type { PlanUIData } from "@/lib/mcp/chat/plan-ui";

function assistantWithPlan(data: PlanUIData, answer = "Done."): UIMessage {
  return {
    id: "a1",
    role: "assistant",
    parts: [
      { type: "data-plan", id: "plan", data } as unknown as UIMessage["parts"][number],
      { type: "text", text: answer },
    ],
  };
}

function textOf(message: UIMessage, index: number): string {
  const part = message.parts[index] as { type: string; text?: string };
  expect(part.type).toBe("text");
  return part.text ?? "";
}

describe("foldPlanParts", () => {
  it("replaces the data-plan part with text in place, steps and plan included", () => {
    const data: PlanUIData = {
      status: "ready",
      plan: "1. add_pii_safe_value with {value: 'x'}",
      steps: [
        { id: "c1", tool: "list_pii_identifiers", state: "done" },
        { id: "c2", tool: "add_pii_safe_value", state: "deferred" },
        { id: "c3", tool: "search_tools", state: "error" },
      ],
    };
    const [folded] = foldPlanParts([assistantWithPlan(data)]);
    expect(folded!.parts).toHaveLength(2);
    const text = textOf(folded!, 0);
    expect(text).toContain("Plan mode ran before this answer");
    expect(text).toContain("list_pii_identifiers (ran, read-only)");
    expect(text).toContain(
      "add_pii_safe_value (deferred to act pass, not executed during planning)",
    );
    expect(text).toContain("search_tools (failed during planning)");
    expect(text).toContain("Plan:\n1. add_pii_safe_value with {value: 'x'}");
    // The answer text stays after the folded plan, order preserved.
    expect(textOf(folded!, 1)).toBe("Done.");
  });

  it("passes user messages and plan-free assistant messages through unchanged", () => {
    const user: UIMessage = { id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] };
    const assistant: UIMessage = {
      id: "a1",
      role: "assistant",
      parts: [{ type: "text", text: "hello" }],
    };
    const out = foldPlanParts([user, assistant]);
    expect(out[0]).toBe(user);
    expect(out[1]).toBe(assistant);
  });

  it("marks an aborted planning pass as interrupted", () => {
    const data: PlanUIData = {
      status: "planning",
      plan: "",
      steps: [{ id: "c1", tool: "list_collections", state: "running" }],
    };
    const [folded] = foldPlanParts([assistantWithPlan(data)]);
    const text = textOf(folded!, 0);
    expect(text).toContain("interrupted before it finished");
    expect(text).toContain("list_collections (interrupted)");
  });

  it("tolerates step states this build does not know", () => {
    const data: PlanUIData = {
      status: "ready",
      plan: "",
      steps: [{ id: "c1", tool: "x", state: "skipped" as unknown as "done" }],
    };
    const [folded] = foldPlanParts([assistantWithPlan(data)]);
    expect(textOf(folded!, 0)).toContain("x (skipped)");
  });
});
