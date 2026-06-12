/**
 * The routine execution core (src/lib/codemode/routine-runner.ts): a saved
 * function running in the QuickJS sandbox with member tools, library
 * functions, and the llm/agent bridge composed in. Mock model, no DB.
 */
import { describe, expect, it } from "vitest";
import { MockLanguageModelV3 } from "ai/test";
import type { LanguageModelV3GenerateResult } from "@ai-sdk/provider";

import { runRoutine } from "@/lib/codemode/routine-runner";
import type { ResolvedProvider } from "@/lib/codemode/quickjs-executor";
import type { SavedFunction } from "@/lib/codemode/saved-functions";

const textResult = (text: string): LanguageModelV3GenerateResult => ({
  content: [{ type: "text", text }],
  finishReason: { unified: "stop", raw: undefined },
  usage: {
    inputTokens: { total: 7, noCache: 7, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 5, text: 5, reasoning: undefined },
  },
  warnings: [],
});

const slugify: SavedFunction = {
  name: "slugify",
  description: "slug",
  tier: "pure",
  version: 1,
  body: `return String(input).toLowerCase().trim().replace(/\\s+/g, "-");`,
};

const crawl: ResolvedProvider = {
  name: "crawl",
  fns: {
    listSources: async () => [
      { id: "s1", title: "Bygglov Sidan", failed: true },
      { id: "s2", title: "Avfall", failed: false },
    ],
  },
};

describe("routine runner", () => {
  it("runs an llm-tier routine composing tools, pure helpers, and llm.generate", async () => {
    const triage: SavedFunction = {
      name: "triage",
      description: "Weekly source health check",
      tier: "llm",
      version: 1,
      body: `
        const sources = await codemode.crawl.listSources({});
        const failed = sources.filter((s) => s.failed);
        console.log("failed sources:", failed.length);
        const verdict = await llm.generate({ prompt: "diagnose " + failed.map((s) => s.id).join(",") });
        return { slug: codemode.fns.slugify(failed[0].title), verdict: verdict.text, input };
      `,
    };
    const record = await runRoutine(
      { entry: triage, library: [slugify], input: { week: 24 } },
      {
        providers: [crawl],
        llm: {
          model: new MockLanguageModelV3({ doGenerate: async () => textResult("trasig sitemap") }),
          budget: { maxCalls: 5, maxTotalTokens: 1000 },
        },
      },
    );
    expect(record.status).toBe("succeeded");
    expect(record.result).toEqual({
      slug: "bygglov-sidan",
      verdict: "trasig sitemap",
      input: { week: 24 },
    });
    expect(record.usage).toEqual({ llmCalls: 1, llmTokens: 12 });
    expect(record.logs.some((l) => l.includes("failed sources: 1"))).toBe(true);
    expect(record.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("runs a tools-tier routine without an llm bridge", async () => {
    const count: SavedFunction = {
      name: "countFailed",
      description: "",
      tier: "tools",
      version: 1,
      body: `const s = await codemode.crawl.listSources({}); return s.filter((x) => x.failed).length;`,
    };
    const record = await runRoutine({ entry: count }, { providers: [crawl] });
    expect(record.status).toBe("succeeded");
    expect(record.result).toBe(1);
    expect(record.usage).toEqual({ llmCalls: 0, llmTokens: 0 });
  });

  it("rejects an llm-tier entry when no llm bridge is configured", async () => {
    const needsLlm: SavedFunction = {
      name: "needsLlm",
      description: "",
      tier: "llm",
      version: 1,
      body: `return await llm.generate({ prompt: "x" });`,
    };
    await expect(runRoutine({ entry: needsLlm }, { providers: [crawl] })).rejects.toThrow(
      /exceeds profile tier/,
    );
  });

  it("rejects member providers that collide with reserved namespaces", async () => {
    const fn: SavedFunction = { ...slugify, tier: "tools", body: `return 1;` };
    for (const name of ["fns", "llm", "agent"]) {
      await expect(
        runRoutine({ entry: fn }, { providers: [{ name, fns: { x: async () => 1 } }] }),
      ).rejects.toThrow(/reserved/);
    }
  });

  it("reports a throwing routine as a failed run with logs preserved", async () => {
    const boom: SavedFunction = {
      name: "boom",
      description: "",
      tier: "tools",
      version: 1,
      body: `console.log("about to fail"); throw new Error("routine exploded");`,
    };
    const record = await runRoutine({ entry: boom });
    expect(record.status).toBe("failed");
    expect(record.error).toContain("routine exploded");
    expect(record.logs.some((l) => l.includes("about to fail"))).toBe(true);
  });

  it("a blown LLM budget fails the routine with the budget error", async () => {
    const greedy: SavedFunction = {
      name: "greedy",
      description: "",
      tier: "llm",
      version: 1,
      body: `
        await llm.generate({ prompt: "one" });
        await llm.generate({ prompt: "two" });
        return "never";
      `,
    };
    const record = await runRoutine(
      { entry: greedy },
      {
        llm: {
          model: new MockLanguageModelV3({ doGenerate: async () => textResult("ok") }),
          budget: { maxCalls: 1, maxTotalTokens: 1000 },
        },
      },
    );
    expect(record.status).toBe("failed");
    expect(record.error).toContain("call budget exhausted");
    expect(record.usage.llmCalls).toBe(1);
  });
});
