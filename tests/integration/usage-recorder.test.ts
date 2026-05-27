/**
 * Recorder integration: insert a `usage_event` row via the public
 * `recordLlmUsage()` and verify every DB-side invariant (constraint
 * format, currency consistency, embed/output-NULL rule, numeric
 * precision survives the round-trip).
 *
 * Failure-mode test: when the database is unreachable mid-insert, the
 * recorder swallows the error rather than throwing.
 */
import { sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { db } from "@/lib/db/client";
import { usageEvent } from "@/lib/db/schema";
import { recordLlmUsage } from "@/lib/usage/recorder";

beforeAll(async () => {
  await db.execute(sql`TRUNCATE usage_event RESTART IDENTITY`);
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE usage_event RESTART IDENTITY`);
});

describe("recordLlmUsage — happy paths", () => {
  it("inserts a completion row with cost in native currency (USD)", async () => {
    await recordLlmUsage({
      kind: "complete",
      provider: "openai",
      modelKind: "completion",
      modelId: null,
      modelName: "gpt-4o-mini",
      pricing: {
        currency: "USD",
        inputPerMillion: "2.50",
        outputPerMillion: "10.00",
      },
      tokens: { inputTokens: 1_000_000, outputTokens: 200_000 },
      latencyMs: 1234,
      attribution: {
        phase: "qa-synth",
        mcpServerId: null,
        mcpSessionId: "sess-abc",
        toolName: "file_qa",
        uploadedFileId: null,
      },
    });

    const rows = await db.select().from(usageEvent);
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.kind).toBe("complete");
    expect(row.provider).toBe("openai");
    expect(row.callPhase).toBe("qa-synth");
    expect(row.mcpSessionId).toBe("sess-abc");
    expect(row.inputTokens).toBe(1_000_000);
    expect(row.outputTokens).toBe(200_000);
    expect(row.costCurrency).toBe("USD");
    expect(row.costInput).toBe("2.50000000");
    expect(row.costOutput).toBe("2.00000000");
    expect(row.costTotal).toBe("4.50000000");
    expect(row.latencyMs).toBe(1234);
  });

  it("inserts an embedding row with output columns NULL", async () => {
    await recordLlmUsage({
      kind: "embed",
      provider: "openai",
      modelKind: "embedding",
      modelId: null,
      modelName: "text-embedding-3-small",
      pricing: { currency: "USD", inputPerMillion: "0.02" },
      tokens: { inputTokens: 5_000_000 },
      latencyMs: 80,
      attribution: { phase: "crawl-embed", collectionId: null, crawlRunId: null },
    });

    const rows = await db.select().from(usageEvent);
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.kind).toBe("embed");
    expect(row.outputTokens).toBeNull();
    expect(row.costOutput).toBeNull();
    expect(row.costInput).toBe("0.10000000");
    expect(row.costTotal).toBe("0.10000000");
    expect(row.costCurrency).toBe("USD");
  });

  it("normalizes non-finite token counts before writing usage rows", async () => {
    await recordLlmUsage({
      kind: "embed",
      provider: "openai",
      modelKind: "embedding",
      modelId: null,
      modelName: "deterministic-test-embedder",
      pricing: { currency: "USD", inputPerMillion: "0.02" },
      tokens: { inputTokens: Number.NaN },
      latencyMs: 4,
      attribution: { phase: "crawl-embed" },
    });

    const rows = await db.select().from(usageEvent);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.inputTokens).toBe(0);
    expect(rows[0]!.costInput).toBe("0.00000000");
    expect(rows[0]!.costTotal).toBe("0.00000000");
  });

  it("preserves SEK as the row currency for a Swedish-billed model", async () => {
    await recordLlmUsage({
      kind: "complete",
      provider: "openai-compatible",
      modelKind: "completion",
      modelId: null,
      modelName: "ai-sweden/gpt-sw3-40b",
      pricing: {
        currency: "SEK",
        inputPerMillion: "30.00",
        outputPerMillion: "120.00",
      },
      tokens: { inputTokens: 1_000_000, outputTokens: 500_000 },
      latencyMs: 5_000,
      attribution: { phase: "summarize-reduce" },
    });

    const rows = await db.select().from(usageEvent);
    expect(rows[0]!.costCurrency).toBe("SEK");
    expect(rows[0]!.costTotal).toBe("90.00000000");
  });
});

describe("recordLlmUsage — null-price / unpriced models", () => {
  it("records tokens with NULL cost when the model has no pricing", async () => {
    await recordLlmUsage({
      kind: "complete",
      provider: "anthropic",
      modelKind: "completion",
      modelId: null,
      modelName: "claude-3-5-sonnet-latest",
      pricing: null,
      tokens: { inputTokens: 1000, outputTokens: 500 },
      latencyMs: 700,
      attribution: { phase: "qa-synth" },
    });

    const rows = await db.select().from(usageEvent);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.inputTokens).toBe(1000);
    expect(rows[0]!.outputTokens).toBe(500);
    expect(rows[0]!.costCurrency).toBeNull();
    expect(rows[0]!.costInput).toBeNull();
    expect(rows[0]!.costOutput).toBeNull();
    expect(rows[0]!.costTotal).toBeNull();
  });
});

describe("recordLlmUsage — fail-open", () => {
  it("swallows DB errors so the caller's success path isn't disrupted", async () => {
    // Spy on db.insert and make it throw — simulates a DB outage between
    // the LLM call and the billing write. The recorder must not bubble.
    const insertSpy = vi.spyOn(db, "insert").mockImplementationOnce(() => {
      throw new Error("simulated postgres outage");
    });

    await expect(
      recordLlmUsage({
        kind: "complete",
        provider: "openai",
        modelKind: "completion",
        modelId: null,
        modelName: "gpt-4o-mini",
        pricing: null,
        tokens: { inputTokens: 1 },
        latencyMs: 1,
        attribution: { phase: "qa-synth" },
      }),
    ).resolves.toBeUndefined();

    expect(insertSpy).toHaveBeenCalledTimes(1);
    insertSpy.mockRestore();

    const rows = await db.select().from(usageEvent);
    expect(rows).toHaveLength(0);
  });
});

describe("recordLlmUsage — OTel span hooks are no-ops in Phase 1", () => {
  it("does not throw when no tracer is registered", async () => {
    const trace = await import("@opentelemetry/api");
    // The noop span returned by trace.getActiveSpan() should be either
    // undefined or a no-op. Either way, the recorder must complete.
    expect(typeof trace.trace.getActiveSpan).toBe("function");
    await recordLlmUsage({
      kind: "embed",
      provider: "openai",
      modelKind: "embedding",
      modelId: null,
      modelName: "text-embedding-3-small",
      pricing: { currency: "USD", inputPerMillion: "0.02" },
      tokens: { inputTokens: 1000 },
      latencyMs: 10,
      attribution: { phase: "search-embed" },
    });

    const rows = await db.select().from(usageEvent);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.traceId).toBeNull();
    expect(rows[0]!.spanId).toBeNull();
  });
});

// Silence the recorder's error-log emitted by the fail-open test so it
// doesn't clutter the run output. Pino writes to stdout; nothing to mock.
vi.spyOn(console, "error").mockImplementation(() => {});
