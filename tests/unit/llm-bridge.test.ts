/**
 * The llm/agent host bridge (src/lib/codemode/llm-bridge.ts): generate
 * (text + schema), the bounded sub-agent loop, and budget enforcement.
 * Models are AI SDK mocks — no network, no DB.
 */
import { describe, expect, it } from "vitest";
import { MockLanguageModelV3 } from "ai/test";
import type { LanguageModelV3GenerateResult } from "@ai-sdk/provider";

import { buildLlmProviders, type LlmUsageEvent } from "@/lib/codemode/llm-bridge";
import type { ToolFn } from "@/lib/codemode/quickjs-executor";

const usage = (input: number, output: number): LanguageModelV3GenerateResult["usage"] => ({
  inputTokens: { total: input, noCache: input, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: output, text: output, reasoning: undefined },
});

const textResult = (text: string, tokens = 10): LanguageModelV3GenerateResult => ({
  content: [{ type: "text", text }],
  finishReason: { unified: "stop", raw: undefined },
  usage: usage(tokens / 2, tokens / 2),
  warnings: [],
});

const toolCallResult = (
  toolName: string,
  input: unknown,
  tokens = 10,
): LanguageModelV3GenerateResult => ({
  content: [
    { type: "tool-call", toolCallId: `call-${toolName}`, toolName, input: JSON.stringify(input) },
  ],
  finishReason: { unified: "tool-calls", raw: undefined },
  usage: usage(tokens / 2, tokens / 2),
  warnings: [],
});

function fns(providers: ReturnType<typeof buildLlmProviders>) {
  const llm = providers.find((p) => p.name === "llm")!.fns;
  const agent = providers.find((p) => p.name === "agent")!.fns;
  return { generate: llm.generate!, run: agent.run! };
}

const budget = (maxCalls = 10, maxTotalTokens = 100_000) => ({ maxCalls, maxTotalTokens });

describe("llm bridge", () => {
  describe("llm.generate", () => {
    it("returns { text } and reports usage", async () => {
      const events: LlmUsageEvent[] = [];
      const { generate } = fns(
        buildLlmProviders({
          model: new MockLanguageModelV3({ doGenerate: async () => textResult("hej", 12) }),
          budget: budget(),
          onUsage: (e) => events.push(e),
        }),
      );
      await expect(generate({ prompt: "säg hej" })).resolves.toEqual({ text: "hej" });
      expect(events).toEqual([{ kind: "generate", calls: 1, totalTokens: 12 }]);
    });

    it("returns the validated object when a schema is passed", async () => {
      const { generate } = fns(
        buildLlmProviders({
          model: new MockLanguageModelV3({
            doGenerate: async () => textResult(`{"category":"bygglov"}`),
          }),
          budget: budget(),
        }),
      );
      await expect(
        generate({
          prompt: "klassificera",
          schema: {
            type: "object",
            properties: { category: { type: "string" } },
            required: ["category"],
            additionalProperties: false,
          },
        }),
      ).resolves.toEqual({ category: "bygglov" });
    });

    it("rejects malformed guest args", async () => {
      const { generate } = fns(
        buildLlmProviders({
          model: new MockLanguageModelV3({ doGenerate: async () => textResult("x") }),
          budget: budget(),
        }),
      );
      await expect(generate({})).rejects.toThrow();
      await expect(generate({ prompt: "" })).rejects.toThrow();
    });

    it("enforces the call budget", async () => {
      const { generate } = fns(
        buildLlmProviders({
          model: new MockLanguageModelV3({ doGenerate: async () => textResult("x") }),
          budget: budget(1),
        }),
      );
      await generate({ prompt: "first" });
      await expect(generate({ prompt: "second" })).rejects.toThrow(/call budget exhausted/);
    });

    it("enforces the token budget", async () => {
      const { generate } = fns(
        buildLlmProviders({
          model: new MockLanguageModelV3({ doGenerate: async () => textResult("x", 500) }),
          budget: budget(10, 400),
        }),
      );
      await expect(generate({ prompt: "big" })).rejects.toThrow(/token budget exhausted/);
    });
  });

  describe("agent.run", () => {
    it("loops over tools and returns the finish_run report", async () => {
      const seen: unknown[] = [];
      const listSources: ToolFn = async (args) => {
        seen.push(args);
        return [{ id: "s1", failed: true }];
      };
      let call = 0;
      const model = new MockLanguageModelV3({
        doGenerate: async () => {
          call += 1;
          return call === 1
            ? toolCallResult("listSources", { failedOnly: true })
            : toolCallResult("finish_run", { report: "s1 misslyckades" });
        },
      });
      const events: LlmUsageEvent[] = [];
      const { run } = fns(
        buildLlmProviders({
          model,
          budget: budget(),
          agentTools: [
            { name: "listSources", description: "List crawl sources", execute: listSources },
          ],
          onUsage: (e) => events.push(e),
        }),
      );
      const out = await run({ instructions: "Diagnose failed sources" });
      expect(out).toEqual({ report: "s1 misslyckades", steps: 2 });
      expect(seen).toEqual([{ failedOnly: true }]);
      expect(events).toEqual([{ kind: "agent", calls: 2, totalTokens: 20, steps: 2 }]);
    });

    it("rejects an unknown tool name in the requested subset", async () => {
      const { run } = fns(
        buildLlmProviders({
          model: new MockLanguageModelV3({ doGenerate: async () => textResult("x") }),
          budget: budget(),
          agentTools: [],
        }),
      );
      await expect(run({ instructions: "x", tools: ["nope"] })).rejects.toThrow(
        /unknown tool 'nope'/,
      );
    });

    it("clamps the loop to the remaining call budget", async () => {
      // Budget of 1 remaining call: the loop must stop after one step even
      // though the model keeps asking for tools and maxSteps requests more.
      const model = new MockLanguageModelV3({
        doGenerate: async () => toolCallResult("noop", {}),
      });
      const { run } = fns(
        buildLlmProviders({
          model,
          budget: budget(1),
          agentTools: [{ name: "noop", description: "noop", execute: async () => "ok" }],
        }),
      );
      const out = (await run({ instructions: "x", maxSteps: 6 })) as { steps: number };
      expect(out.steps).toBe(1);
    });

    it("charges agent steps against the shared budget", async () => {
      let call = 0;
      const model = new MockLanguageModelV3({
        doGenerate: async () => {
          call += 1;
          return call === 1
            ? toolCallResult("noop", {})
            : toolCallResult("finish_run", { report: "klar" });
        },
      });
      const providers = buildLlmProviders({
        model,
        budget: budget(2),
        agentTools: [{ name: "noop", description: "noop", execute: async () => "ok" }],
      });
      const { run, generate } = fns(providers);
      await run({ instructions: "x" }); // consumes both calls
      await expect(generate({ prompt: "more" })).rejects.toThrow(/call budget exhausted/);
    });
  });
});
