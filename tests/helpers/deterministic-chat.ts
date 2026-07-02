/**
 * Test chat-model fake. Conforms to `LanguageModelV3` so it works with the
 * Vercel AI SDK's `generateText`. Produces a deterministic text response
 * based on the prompt — useful for asserting the LangGraph qa + summarize
 * pipelines without hitting a real provider.
 *
 * The fake's response is a JSON-like marker string that includes the last
 * user-message text (so the test can assert the LLM "saw" the question)
 * AND a `[1]` citation token (so the test can assert the synthesize prompt
 * was structured with numbered sources).
 */
import type {
  LanguageModelV3,
  LanguageModelV3CallOptions,
  LanguageModelV3GenerateResult,
} from "@ai-sdk/provider";

export type DeterministicChatOptions = {
  /** Optional response prefix — defaults to "SYNTH:". Tests use this to disambiguate. */
  responsePrefix?: string;
  /** Optional explicit response builder. Overrides the default echo+citation behaviour. */
  build?: (prompt: LanguageModelV3CallOptions["prompt"]) => string;
};

export function deterministicChatModel(opts: DeterministicChatOptions = {}): LanguageModelV3 {
  const prefix = opts.responsePrefix ?? "SYNTH:";
  return {
    specificationVersion: "v3",
    provider: "deterministic-test-chat",
    modelId: "deterministic-test-chat-1",
    supportedUrls: {},
    async doGenerate(options: LanguageModelV3CallOptions): Promise<LanguageModelV3GenerateResult> {
      const text = opts.build
        ? opts.build(options.prompt)
        : defaultResponse(options.prompt, prefix);
      return {
        content: [{ type: "text", text }],
        finishReason: { unified: "stop", raw: "stop" },
        usage: {
          inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 0, text: 0, reasoning: 0 },
        },
        warnings: [],
      };
    },
    async doStream() {
      // generateText doesn't call doStream, but the interface requires it.
      throw new Error("deterministicChatModel: doStream not implemented; use generateText");
    },
  };
}

export type ToolCallingChatOptions = {
  /** Answer in plain text (no tool) when the latest user text matches. */
  noToolPattern?: RegExp;
  /** Which advertised tool to call (first name match wins). Defaults to the first tool. */
  pickTool?: RegExp;
  /** Arguments for the tool call. */
  input?: Record<string, unknown>;
  /** Final answer text emitted after the tool roundtrip (and for no-tool turns). */
  answer?: string;
};

/**
 * Scripted tool-calling fake for host-LLM (assistant-arm) tests: on a turn
 * with no tool results yet it calls one advertised tool (chosen from
 * `options.tools`, so the test doesn't hard-code wire tool names); once the
 * prompt carries a tool result — or the user text matches `noToolPattern` —
 * it answers in plain text. `generateText` drives the loop: call → tool
 * executes for real → final answer.
 */
export function toolCallingChatModel(opts: ToolCallingChatOptions = {}): LanguageModelV3 {
  const answer = opts.answer ?? "TOOLFLOW: grounded answer citing [1].";
  return {
    specificationVersion: "v3",
    provider: "deterministic-test-chat",
    modelId: "tool-calling-test-chat-1",
    supportedUrls: {},
    async doGenerate(options: LanguageModelV3CallOptions): Promise<LanguageModelV3GenerateResult> {
      const usage = {
        inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 0, text: 0, reasoning: 0 },
      };
      const textResult = (text: string): LanguageModelV3GenerateResult => ({
        content: [{ type: "text", text }],
        finishReason: { unified: "stop", raw: "stop" },
        usage,
        warnings: [],
      });

      const hasToolResult = options.prompt.some((m) => m.role === "tool");
      if (hasToolResult) return textResult(answer);

      const lastUser = [...options.prompt].reverse().find((m) => m.role === "user");
      const userText =
        lastUser && Array.isArray(lastUser.content)
          ? lastUser.content.map((c) => (c.type === "text" ? c.text : "")).join(" ")
          : "";
      if (opts.noToolPattern?.test(userText)) return textResult(answer);

      const tools = options.tools ?? [];
      const chosen = opts.pickTool ? tools.find((t) => opts.pickTool!.test(t.name)) : tools[0];
      if (!chosen) return textResult(answer);
      return {
        content: [
          {
            type: "tool-call",
            toolCallId: "call-1",
            toolName: chosen.name,
            input: JSON.stringify(opts.input ?? {}),
          },
        ],
        finishReason: { unified: "tool-calls", raw: "tool_calls" },
        usage,
        warnings: [],
      };
    },
    async doStream() {
      throw new Error("toolCallingChatModel: doStream not implemented; use generateText");
    },
  };
}

function defaultResponse(prompt: LanguageModelV3CallOptions["prompt"], prefix: string): string {
  // The prompt is an array of messages. Join all user-message text content
  // into one searchable blob so the test can assert the synthesize prompt
  // included the question + numbered sources.
  const flatPrompt = stringifyPrompt(prompt);
  // Echo a chunk of the prompt + a [1] citation marker so callers can both
  // verify the model "saw" their input AND assert citation conventions.
  const echo = flatPrompt.length > 200 ? flatPrompt.slice(0, 200) + "…" : flatPrompt;
  return `${prefix} grounded answer citing [1]. prompt-echo: ${echo}`;
}

function stringifyPrompt(prompt: LanguageModelV3CallOptions["prompt"]): string {
  const parts: string[] = [];
  for (const message of prompt) {
    if (typeof message.content === "string") {
      parts.push(`[${message.role}] ${message.content}`);
      continue;
    }
    const fragments: string[] = [];
    for (const c of message.content) {
      if (c.type === "text") fragments.push(c.text);
    }
    if (fragments.length > 0) {
      parts.push(`[${message.role}] ${fragments.join(" ")}`);
    }
  }
  return parts.join("\n");
}
