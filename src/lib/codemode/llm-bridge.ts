/**
 * The llm-tier host bridge: exposes `llm.generate` and `agent.run` into the
 * QuickJS sandbox as bridged namespaces (`codemode.llm` / `codemode.agent`,
 * aliased to bare `llm` / `agent` inside llm-tier saved-function bodies).
 * Design: docs/rfcs/saved-functions-and-routines.md.
 *
 * These MUST be host functions: LLM calls need network and provider
 * credentials, and the sandbox has neither by design. From the executor's
 * perspective they are ordinary tools over the deferred-promise bridge.
 *
 *   - `llm.generate({ prompt, system?, schema? })` — one call. With `schema`
 *     (a JSON Schema object) the host runs `generateObject` and returns the
 *     validated object; without it, `generateText` and `{ text }`.
 *   - `agent.run({ instructions, prompt?, tools?, maxSteps? })` — a bounded
 *     sub-agent: the AI SDK loop over a scoped subset of the bridge's tools,
 *     terminated by `finish_run` or the step cap, returning
 *     `{ report, steps }`.
 *
 * Budget enforcement lives here, not in the executor: `maxCalls` counts
 * `llm.generate` invocations and `agent.run` steps, `maxTotalTokens` the
 * provider-reported totals across them. A blown budget rejects the bridged
 * call, which the guest sees as a thrown error.
 *
 * The `model` is an AI SDK `LanguageModel` — production callers resolve it
 * through the existing credential machinery (src/lib/llm/chat-model.ts);
 * tests inject a mock. Usage reporting is the `onUsage` seam so the routine
 * runner (and later `recordLlmUsage`) can attribute cost without this module
 * touching the DB.
 */
import { generateObject, generateText, hasToolCall, jsonSchema, stepCountIs, tool } from "ai";
import type { LanguageModel, LanguageModelUsage, ToolSet } from "ai";
import { z } from "zod";

import type { RoutineLlmBudget } from "@/lib/sandbox/limits";
import type { ResolvedProvider, ToolFn } from "./quickjs-executor";

/** A member tool the sub-agent may call, with the schema the model sees. */
export interface BridgeAgentTool {
  name: string;
  description: string;
  /** JSON Schema for the tool input. Default: permissive object. */
  inputSchema?: Record<string, unknown>;
  execute: ToolFn;
}

export interface LlmUsageEvent {
  kind: "generate" | "agent";
  /** LLM calls charged against the budget by this event. */
  calls: number;
  totalTokens: number;
  /** agent.run only: steps the loop actually took. */
  steps?: number;
}

export interface LlmBridgeOptions {
  model: LanguageModel;
  budget: RoutineLlmBudget;
  /** Tools available to `agent.run`. `llm.generate` never sees tools. */
  agentTools?: BridgeAgentTool[];
  /** Hard per-`agent.run` step ceiling. Guest `maxSteps` is clamped to it. */
  maxAgentSteps?: number;
  onUsage?: (event: LlmUsageEvent) => void;
}

const DEFAULT_MAX_AGENT_STEPS = 8;

const generateArgsSchema = z.object({
  prompt: z.string().min(1),
  system: z.string().optional(),
  schema: z.record(z.string(), z.unknown()).optional(),
});

const agentRunArgsSchema = z.object({
  instructions: z.string().min(1),
  prompt: z.string().optional(),
  tools: z.array(z.string()).optional(),
  maxSteps: z.number().int().min(1).max(64).optional(),
});

function tokensOf(usage: LanguageModelUsage | undefined): number {
  if (!usage) return 0;
  if (typeof usage.totalTokens === "number") return usage.totalTokens;
  return (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
}

class BudgetTracker {
  calls = 0;
  totalTokens = 0;

  constructor(private readonly budget: RoutineLlmBudget) {}

  /** Remaining call budget. Throws when already exhausted. */
  remainingCalls(): number {
    const left = this.budget.maxCalls - this.calls;
    if (left <= 0) throw new Error(`LLM call budget exhausted (${this.budget.maxCalls})`);
    return left;
  }

  charge(calls: number, tokens: number): void {
    this.calls += calls;
    this.totalTokens += tokens;
    if (this.totalTokens > this.budget.maxTotalTokens) {
      throw new Error(`LLM token budget exhausted (${this.budget.maxTotalTokens})`);
    }
  }
}

/**
 * Build the `llm` and `agent` namespaces. Compose the result into the
 * provider list passed to `runInQuickJs` next to the member tools.
 */
export function buildLlmProviders(opts: LlmBridgeOptions): ResolvedProvider[] {
  const tracker = new BudgetTracker(opts.budget);
  const stepCeiling = opts.maxAgentSteps ?? DEFAULT_MAX_AGENT_STEPS;

  const generate: ToolFn = async (args, signal) => {
    const a = generateArgsSchema.parse(args ?? {});
    tracker.remainingCalls();
    if (a.schema) {
      const res = await generateObject({
        model: opts.model,
        system: a.system,
        prompt: a.prompt,
        schema: jsonSchema(a.schema),
        abortSignal: signal,
      });
      const tokens = tokensOf(res.usage);
      tracker.charge(1, tokens);
      opts.onUsage?.({ kind: "generate", calls: 1, totalTokens: tokens });
      return res.object;
    }
    const res = await generateText({
      model: opts.model,
      system: a.system,
      prompt: a.prompt,
      abortSignal: signal,
    });
    const tokens = tokensOf(res.totalUsage);
    tracker.charge(1, tokens);
    opts.onUsage?.({ kind: "generate", calls: 1, totalTokens: tokens });
    return { text: res.text };
  };

  const run: ToolFn = async (args, signal) => {
    const a = agentRunArgsSchema.parse(args ?? {});
    const available = opts.agentTools ?? [];
    const selected = a.tools
      ? a.tools.map((name) => {
          const t = available.find((x) => x.name === name);
          if (!t) throw new Error(`agent.run: unknown tool '${name}'`);
          return t;
        })
      : available;

    // Clamp the loop to both the per-run ceiling and the remaining call
    // budget, so a sub-agent cannot overshoot what the routine has left.
    const maxSteps = Math.min(a.maxSteps ?? stepCeiling, stepCeiling, tracker.remainingCalls());

    const tools: ToolSet = Object.fromEntries(
      selected.map((t) => [
        t.name,
        tool({
          description: t.description,
          inputSchema: jsonSchema<unknown>(
            t.inputSchema ?? { type: "object", additionalProperties: true },
          ),
          execute: async (input, callOpts) => t.execute(input, callOpts.abortSignal),
        }),
      ]),
    );
    tools.finish_run = tool({
      description:
        "Call this exactly once, when the task is complete, with your final report. This ends the run.",
      inputSchema: jsonSchema<{ report: string }>({
        type: "object",
        properties: { report: { type: "string", description: "The final report." } },
        required: ["report"],
        additionalProperties: false,
      }),
      execute: async ({ report }) => report,
    });

    const res = await generateText({
      model: opts.model,
      system: a.instructions,
      prompt: a.prompt ?? "Carry out your instructions, then call finish_run with your report.",
      tools,
      stopWhen: [hasToolCall("finish_run"), stepCountIs(maxSteps)],
      abortSignal: signal,
    });

    const steps = res.steps.length;
    const tokens = tokensOf(res.totalUsage);
    tracker.charge(steps, tokens);
    opts.onUsage?.({ kind: "agent", calls: steps, totalTokens: tokens, steps });

    const finish = res.toolCalls.find((c) => c.toolName === "finish_run");
    const report = finish ? (finish.input as { report: string }).report : res.text;
    return { report, steps };
  };

  return [
    { name: "llm", fns: { generate } },
    { name: "agent", fns: { run } },
  ];
}
