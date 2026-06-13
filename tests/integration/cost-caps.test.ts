/**
 * Rolling 30-day cost caps — storage, guard, and enforcement at the LLM
 * choke points.
 *
 *   1. Guard semantics: a kind cap blocks its kind only; the total cap
 *      blocks every kind; other-currency and unpriced (NULL-cost) spend
 *      never count; disabling or deleting a cap unblocks immediately
 *      (command invalidates the in-process cache).
 *   2. Warm cache: `noteSpend` (called by the recorder) trips a cap inside
 *      the 30 s cache TTL without a DB reload.
 *   3. Enforcement: `resolveCompletionModel` rejects under a completion
 *      cap; `embedAll` rejects under an embedding cap before any provider
 *      call; `rerankHits` degrades to dense order without calling the
 *      reranker; `processAudioTranscription` marks the file failed and
 *      returns (no throw → no BullMQ retry burn).
 *   4. RBAC + audit: viewer denied; upsert/delete write audit rows.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { desc, eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import {
  auditLog,
  completionModel,
  costCap,
  embeddingModel,
  mcpServer,
  providerCredential,
  transcriptionModel,
  uploadedFile,
  usageEvent,
} from "@/lib/db/schema";
import { encryptString } from "@/lib/crypto/encryption";
import { makeAuthzContext, AuthzError, type AuthzContext } from "@/lib/auth/authz-context";
import { abilityForRole } from "@/lib/auth/rbac";
import {
  deleteCostCapCommand,
  listCostCapStatusCommand,
  upsertCostCapCommand,
} from "@/lib/commands/cost-caps";
import {
  assertCostCapAllows,
  CostCapExceededError,
  invalidateCostCapCache,
  noteSpend,
} from "@/lib/usage/cost-caps";
import { resolveCompletionModel } from "@/lib/llm/chat-model";
import { embedAll } from "@/lib/indexer/embedding";
import { rerankHits } from "@/lib/mcp/rerank-service";
import type { SearchHit } from "@/lib/mcp/search-service";
import { createMcpUploadedFile } from "@/lib/files/uploaded-files";
import { processAudioTranscription } from "@/lib/files/process-audio-transcription";
import { closeFileIngestQueueConnections } from "@/lib/queue/file-ingest-queue";
import { deterministicEmbedder } from "../helpers/deterministic-embedder";

const DIM = 1536;

function ctx(role: "admin" | "viewer"): AuthzContext {
  return makeAuthzContext({
    actorKind: "operator",
    actorRef: `user-${role}`,
    ability: abilityForRole(role),
  });
}

/** Seed one priced usage_event in the window. */
async function seedSpend(
  modelKind: "embedding" | "completion" | "rerank" | "transcription",
  costTotal: string,
  currency = "USD",
): Promise<void> {
  const kind =
    modelKind === "embedding"
      ? "embed"
      : modelKind === "completion"
        ? "complete"
        : modelKind === "rerank"
          ? "rerank"
          : "transcribe";
  const phase =
    modelKind === "embedding"
      ? "crawl-embed"
      : modelKind === "completion"
        ? "qa-synth"
        : modelKind === "rerank"
          ? "rerank"
          : "file-ingest-transcribe";
  await db.insert(usageEvent).values({
    kind,
    provider: "openai",
    modelKind,
    modelName: `seed-${modelKind}`,
    inputTokens: 1000,
    outputTokens: modelKind === "completion" ? 500 : null,
    audioSeconds: modelKind === "transcription" ? 60 : null,
    costCurrency: currency,
    costInput: costTotal,
    costTotal,
    latencyMs: 10,
    callPhase: phase,
  });
}

async function setCap(
  scope: "total" | "embedding" | "completion" | "rerank" | "transcription",
  amount: number,
  opts: { currency?: string; enabled?: boolean } = {},
): Promise<void> {
  await upsertCostCapCommand(ctx("admin"), {
    scope,
    amount,
    currency: opts.currency ?? "USD",
    enabled: opts.enabled ?? true,
  });
}

beforeEach(async () => {
  await db.execute(sql`TRUNCATE usage_event, cost_cap, audit_log RESTART IDENTITY CASCADE`);
  invalidateCostCapCache();
});

afterAll(async () => {
  await closeFileIngestQueueConnections();
});

describe("assertCostCapAllows", () => {
  it("blocks the capped kind only; other kinds pass", async () => {
    await seedSpend("completion", "10.00000000");
    await setCap("completion", 5);

    await expect(assertCostCapAllows("completion")).rejects.toThrow(CostCapExceededError);
    await expect(assertCostCapAllows("embedding")).resolves.toBeUndefined();
    await expect(assertCostCapAllows("transcription")).resolves.toBeUndefined();
    await expect(assertCostCapAllows("rerank")).resolves.toBeUndefined();
  });

  it("total cap blocks every kind", async () => {
    await seedSpend("embedding", "3.00000000");
    await seedSpend("completion", "3.00000000");
    await setCap("total", 6);

    for (const kind of ["embedding", "completion", "rerank", "transcription"] as const) {
      await expect(assertCostCapAllows(kind)).rejects.toThrow(CostCapExceededError);
    }
  });

  it("ignores other-currency and unpriced spend", async () => {
    await seedSpend("completion", "100.00000000", "SEK");
    // Unpriced row: tokens recorded, no cost.
    await db.insert(usageEvent).values({
      kind: "complete",
      provider: "openai",
      modelKind: "completion",
      modelName: "unpriced",
      inputTokens: 999_999,
      outputTokens: 999_999,
      latencyMs: 10,
      callPhase: "qa-synth",
    });
    await setCap("completion", 5, { currency: "USD" });

    await expect(assertCostCapAllows("completion")).resolves.toBeUndefined();
  });

  it("excludes spend older than the 30-day window", async () => {
    await db.execute(sql`
      INSERT INTO usage_event (
        kind, provider, model_kind, model_name, input_tokens, latency_ms,
        call_phase, cost_currency, cost_input, cost_total, ts
      ) VALUES (
        'complete', 'openai', 'completion', 'old', 10, 10,
        'qa-synth', 'USD', '99.00000000', '99.00000000', now() - interval '40 days'
      )
    `);
    await setCap("completion", 5);

    await expect(assertCostCapAllows("completion")).resolves.toBeUndefined();
  });

  it("disabling or deleting a cap unblocks immediately (cache invalidated by the command)", async () => {
    await seedSpend("embedding", "10.00000000");
    await setCap("embedding", 5);
    await expect(assertCostCapAllows("embedding")).rejects.toThrow(CostCapExceededError);

    await setCap("embedding", 5, { enabled: false });
    await expect(assertCostCapAllows("embedding")).resolves.toBeUndefined();

    await setCap("embedding", 5);
    await expect(assertCostCapAllows("embedding")).rejects.toThrow(CostCapExceededError);

    await deleteCostCapCommand(ctx("admin"), { scope: "embedding", currency: "USD" });
    await expect(assertCostCapAllows("embedding")).resolves.toBeUndefined();
  });

  it("a scope holds one cap per currency; each blocks independently", async () => {
    await seedSpend("completion", "10.00000000", "SEK");
    await seedSpend("completion", "1.00000000", "EUR");
    await setCap("completion", 5, { currency: "SEK" });
    await setCap("completion", 5, { currency: "EUR" });

    // SEK cap is exhausted → blocked, even though the EUR cap has headroom.
    await expect(assertCostCapAllows("completion")).rejects.toThrow(CostCapExceededError);

    await deleteCostCapCommand(ctx("admin"), { scope: "completion", currency: "SEK" });
    // Only the EUR cap remains, and EUR spend (1) is under its cap (5).
    await expect(assertCostCapAllows("completion")).resolves.toBeUndefined();
  });

  it("noteSpend trips a cap inside the cache TTL without a DB reload", async () => {
    await seedSpend("completion", "0.60000000");
    await setCap("completion", 1);
    // Warm the cache below the cap.
    await expect(assertCostCapAllows("completion")).resolves.toBeUndefined();

    // What the recorder does after each insert — no DB write needed here.
    noteSpend("completion", "USD", "0.50000000");
    await expect(assertCostCapAllows("completion")).rejects.toThrow(CostCapExceededError);
  });
});

describe("enforcement at the choke points", () => {
  it("resolveCompletionModel rejects under a completion cap", async () => {
    const credentialId = randomUUID();
    await db.insert(providerCredential).values({
      id: credentialId,
      kind: "openai",
      label: "cap-test-cred",
      apiKeyEncrypted: encryptString("sk-test"),
      apiKeyPreview: "test",
    });
    const completionModelId = randomUUID();
    await db.insert(completionModel).values({
      id: completionModelId,
      name: "cap-test-chat",
      providerCredentialId: credentialId,
      modelName: "gpt-4o-mini",
    });

    try {
      await seedSpend("completion", "10.00000000");
      await setCap("completion", 5);
      await expect(resolveCompletionModel(completionModelId)).rejects.toThrow(CostCapExceededError);

      await setCap("completion", 50);
      await expect(resolveCompletionModel(completionModelId)).resolves.toMatchObject({
        completionModelId,
      });
    } finally {
      await db.delete(completionModel).where(eq(completionModel.id, completionModelId));
      await db.delete(providerCredential).where(eq(providerCredential.id, credentialId));
    }
  });

  it("embedAll rejects under an embedding cap before any provider call", async () => {
    await seedSpend("embedding", "10.00000000");
    await setCap("embedding", 5);

    await expect(embedAll(["some text"], deterministicEmbedder(DIM))).rejects.toThrow(
      CostCapExceededError,
    );
  });

  it("rerankHits degrades to dense order without calling the reranker", async () => {
    await seedSpend("rerank", "10.00000000");
    await setCap("rerank", 5);

    let called = false;
    const hit = (text: string, score: number): SearchHit =>
      ({
        text,
        source_url: `https://example.test/${text}`,
        title: text,
        score,
        sourceType: "crawl-page",
        sourceId: randomUUID(),
        chunkId: randomUUID(),
        sourceDocumentId: null,
        mimeType: "text/html",
        crawledAt: null,
        publishedAt: null,
        modifiedAt: null,
      }) as SearchHit;
    const hits = [hit("first", 0.9), hit("second", 0.8), hit("third", 0.7)];
    const result = await rerankHits(
      {
        rerankModelId: randomUUID(),
        query: "q",
        hits,
        topN: 2,
        attribution: {},
      },
      {
        rerank: {
          rerank: async () => {
            called = true;
            return { results: [{ index: 2, relevanceScore: 1 }], tokens: 10 };
          },
        },
      },
    );

    expect(called).toBe(false);
    expect(result.map((h) => h.text)).toEqual(["first", "second"]);
  });

  it("processAudioTranscription marks the file failed without throwing (no retry burn)", async () => {
    const credentialId = randomUUID();
    await db.insert(providerCredential).values({
      id: credentialId,
      kind: "openai-compatible",
      label: "cap-audio-cred",
      baseUrl: "https://llm.example/v1",
      apiKeyEncrypted: encryptString("sk-test"),
      apiKeyPreview: "test",
    });
    const embeddingModelId = randomUUID();
    await db.insert(embeddingModel).values({
      id: embeddingModelId,
      name: "cap-audio-embed",
      providerCredentialId: credentialId,
      modelName: "text-embedding-3-small",
      dim: DIM,
      seq: 991002,
    });
    const transcriptionModelId = randomUUID();
    await db.insert(transcriptionModel).values({
      id: transcriptionModelId,
      name: "cap-audio-whisper",
      providerCredentialId: credentialId,
      modelName: "whisper-1",
      pricingCurrency: "USD",
      pricePerMinute: "0.006",
    });
    const serverId = randomUUID();
    await db.insert(mcpServer).values({
      id: serverId,
      slug: `cap-audio-${serverId.slice(0, 8)}`,
      name: "cap-audio-test",
      templateId: "audio-transcription",
      parameterValues: {},
    });
    const fileId = randomUUID();
    await createMcpUploadedFile({
      id: fileId,
      mcpServerId: serverId,
      mcpSessionId: "sess-cap-1",
      name: "meeting.mp3",
      mimeType: "audio/mpeg",
      sizeBytes: 1024,
      embeddingModelId,
      transcriptionModelId,
      storageKey: `mcp/${serverId}/sess-cap-1/${fileId}/meeting.mp3`,
      contentHash: Buffer.from(`hash-${fileId}`),
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    await db.update(uploadedFile).set({ status: "ready" }).where(eq(uploadedFile.id, fileId));

    try {
      await seedSpend("transcription", "10.00000000");
      await setCap("transcription", 5);

      let transcribeCalled = false;
      // Must RESOLVE (no throw) — a throw would burn BullMQ retry attempts.
      await processAudioTranscription(fileId, {
        rawBytesOverride: Buffer.from("fake-mp3-bytes"),
        embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
        transcribeOverride: async () => {
          transcribeCalled = true;
          return { text: "x", segments: [], language: "sv", durationInSeconds: 1 };
        },
      });

      expect(transcribeCalled).toBe(false);
      const [row] = await db
        .select({ status: uploadedFile.status, error: uploadedFile.error })
        .from(uploadedFile)
        .where(eq(uploadedFile.id, fileId))
        .limit(1);
      expect(row!.status).toBe("failed");
      expect(row!.error).toContain("Cost cap exceeded");
    } finally {
      await db.delete(uploadedFile).where(eq(uploadedFile.id, fileId));
      await db.delete(mcpServer).where(eq(mcpServer.id, serverId));
      await db.delete(transcriptionModel).where(eq(transcriptionModel.id, transcriptionModelId));
      await db.delete(embeddingModel).where(eq(embeddingModel.id, embeddingModelId));
      await db.delete(providerCredential).where(eq(providerCredential.id, credentialId));
    }
  });
});

describe("commands: RBAC + audit", () => {
  it("viewer is denied before any work", async () => {
    // The RBAC check runs synchronously, before withAudit creates a promise.
    expect(() =>
      upsertCostCapCommand(ctx("viewer"), {
        scope: "total",
        amount: 100,
        currency: "USD",
        enabled: true,
      }),
    ).toThrow(AuthzError);
    const caps = await db.select().from(costCap);
    expect(caps).toHaveLength(0);
  });

  it("upsert + delete write audit rows; list returns statuses + summary", async () => {
    await setCap("transcription", 25, { currency: "SEK" });

    const status = await listCostCapStatusCommand(ctx("admin"));
    expect(status.caps).toHaveLength(1);
    expect(status.caps[0]).toMatchObject({
      scope: "transcription",
      amount: 25,
      currency: "SEK",
      enabled: true,
      exceeded: false,
    });
    expect(status.summary.period).toEqual({ kind: "rolling", days: 30 });

    await deleteCostCapCommand(ctx("admin"), { scope: "transcription", currency: "SEK" });

    const rows = await db
      .select({ action: auditLog.action, targetId: auditLog.targetId, result: auditLog.result })
      .from(auditLog)
      .orderBy(desc(auditLog.seq))
      .limit(2);
    expect(rows.map((r) => r.action).sort()).toEqual([
      "admin.cost_cap.delete",
      "admin.cost_cap.upsert",
    ]);
    expect(rows.every((r) => r.targetId === "transcription:SEK" && r.result === "ok")).toBe(true);
  });
});
