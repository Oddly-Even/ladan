/**
 * `estimate_cost` — dry-run price tag computed from `usage_event` history.
 *
 * Asserts the pricing half of the estimator (the phase plans are unit-tested):
 * baselines averaged from seeded ledger rows, null estimates without history,
 * the never-sum-across-currencies rule, plus one in-process MCP roundtrip
 * pinning the wire schema (golden) and the JSON envelope.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { usageEvent } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createMcpServerInstance } from "@/lib/mcp/server";
import { createMcpServerFromTemplate } from "@/lib/mcp/mcp-servers";
import { estimateToolCost } from "@/lib/usage/estimate";
import { closeQueueConnections } from "@/lib/queue/queues";
// Side-effect: register the `knowledge` template.
import "@/mcp-templates";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, collection, embedding_model, provider_credential, usage_event RESTART IDENTITY CASCADE`,
  );
});

type Phase = (typeof usageEvent.callPhase.enumValues)[number];

async function seedUsage(
  phase: Phase,
  opts: { costTotal: string | null; currency: string | null; count?: number; inputTokens?: number },
): Promise<void> {
  const rows = Array.from({ length: opts.count ?? 3 }, () => ({
    kind: "complete" as const,
    provider: "openai" as const,
    modelKind: "completion" as const,
    modelName: "test-model",
    inputTokens: opts.inputTokens ?? 1000,
    outputTokens: 200,
    latencyMs: 100,
    callPhase: phase,
    costCurrency: opts.currency,
    costTotal: opts.costTotal,
    costInput: opts.costTotal,
  }));
  await db.insert(usageEvent).values(rows);
}

describe("estimateToolCost", () => {
  it("estimates null with zero history (never guesses)", async () => {
    const estimate = await estimateToolCost("search_knowledge");
    expect(estimate.totalCost).toBeNull();
    expect(estimate.currency).toBeNull();
    expect(estimate.pricedPhases).toBe(0);
    expect(estimate.totalPhases).toBe(1);
    expect(estimate.phases[0]).toMatchObject({
      phase: "search-embed",
      calls: 1,
      baseline: null,
      estimatedCost: null,
    });
  });

  it("prices phases from historical averages and multiplies by planned calls", async () => {
    // search-embed at avg cost 0.000002 → overview = 1 embed + 3 maps + 1 reduce.
    await seedUsage("search-embed", { costTotal: "0.00000200", currency: "USD" });
    await seedUsage("overview-map", { costTotal: "0.00100000", currency: "USD" });
    await seedUsage("overview-reduce", { costTotal: "0.00300000", currency: "USD" });

    const estimate = await estimateToolCost("overview", { topK: 3 });
    expect(estimate.pricedPhases).toBe(3);
    const map = estimate.phases.find((p) => p.phase === "overview-map")!;
    expect(map.calls).toBe(3);
    expect(map.baseline?.samples).toBe(3);
    expect(map.estimatedCost).toBeCloseTo(0.003, 8);
    expect(estimate.totalCost).toBeCloseTo(0.000002 + 0.003 + 0.003, 8);
    expect(estimate.currency).toBe("USD");
  });

  it("never sums across currencies", async () => {
    await seedUsage("search-embed", { costTotal: "0.00000200", currency: "USD" });
    await seedUsage("rerank", { costTotal: "0.00100000", currency: "EUR" });

    const estimate = await estimateToolCost("search_knowledge", { rerank: true });
    // Both phases priced individually…
    expect(estimate.phases.every((p) => p.estimatedCost !== null)).toBe(true);
    // …but the total refuses to mix USD with EUR.
    expect(estimate.totalCost).toBeNull();
    expect(estimate.currency).toBeNull();
  });

  it("reports unpriced history as a baseline without a cost estimate", async () => {
    await seedUsage("search-embed", { costTotal: null, currency: null });
    const estimate = await estimateToolCost("search_knowledge");
    const phase = estimate.phases[0]!;
    expect(phase.baseline?.samples).toBe(3);
    expect(phase.baseline?.avgCost).toBeNull();
    expect(phase.estimatedCost).toBeNull();
    expect(estimate.totalCost).toBeNull();
  });

  it("tools/list pins the golden schema; tools/call returns the estimate envelope", async () => {
    await seedUsage("search-embed", { costTotal: "0.00000200", currency: "USD" });

    // The knowledge template requires at least one collection; estimate_cost
    // itself reads only the usage ledger.
    const cred = await createProviderCredential({
      kind: "openai",
      label: "est-cred",
      apiKey: "sk-test-est-XXXX",
    });
    const model = await createEmbeddingModel({
      name: "est-model",
      providerCredentialId: cred.id,
      modelName: "text-embedding-3-small",
      dim: 3,
    });
    await createCollection({ slug: "est-wire", name: "Estimate wire", embeddingModelId: model.id });
    const server = await createMcpServerFromTemplate({
      slug: "est-server",
      name: "Estimate server",
      templateId: "knowledge",
      parameterValues: { collections: ["est-wire"], enable_estimate_cost: true },
    });

    const instance = await createMcpServerInstance({
      mcpServerId: server.id,
      ctx: {
        mcpServerId: server.id,
        mcpServerSlug: "est-server",
        publicBaseUrl: "http://localhost:3001",
        caller: null,
      },
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await instance.connect(serverTransport);
    const client = new Client({ name: "test-client", version: "1.0.0" });
    await client.connect(clientTransport);

    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === "estimate_cost");
    expect(tool).toBeTruthy();
    await expect(JSON.stringify(tool, null, 2)).toMatchFileSnapshot("./golden/estimate_cost.json");

    const res = (await client.callTool({
      name: "estimate_cost",
      arguments: { tool: "search_knowledge" },
    })) as { content: { type: string; text?: string }[] };
    const payload = JSON.parse(res.content[0]!.text!) as {
      tool: string;
      totalCost: number | null;
      currency: string | null;
      phases: Array<{ phase: string }>;
    };
    expect(payload.tool).toBe("search_knowledge");
    expect(payload.totalCost).toBeCloseTo(0.000002, 8);
    expect(payload.currency).toBe("USD");
    expect(payload.phases.map((p) => p.phase)).toEqual(["search-embed"]);

    await client.close();
  });
});
