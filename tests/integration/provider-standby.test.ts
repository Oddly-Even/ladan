/**
 * Same-model standby provider — service + command coverage.
 *
 *   1. Embedding service (probe injected, no provider calls): set rejects
 *      same-as-active and failing probes (dim mismatch / low similarity),
 *      accepts a passing probe; swap exchanges active <-> standby (and
 *      back), clears failover_at, and pre-empts the (credential, model)
 *      unique-index collision with a clear error.
 *   2. Transcription commands (no probe, full audited path): RBAC viewer
 *      denial, set + swap + audit rows.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { desc, eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { auditLog, embeddingModel, providerCredential, transcriptionModel } from "@/lib/db/schema";
import { encryptString } from "@/lib/crypto/encryption";
import { makeAuthzContext, AuthzError, type AuthzContext } from "@/lib/auth/authz-context";
import { abilityForRole } from "@/lib/auth/rbac";
import {
  setEmbeddingModelStandby,
  swapEmbeddingModelProvider,
} from "@/lib/providers/embedding-models";
import type { ProbeEmbedFn } from "@/lib/providers/embedding-probe";
import {
  setTranscriptionModelStandbyCommand,
  swapTranscriptionModelProviderCommand,
} from "@/lib/commands/providers";
import { closeQueueConnections } from "@/lib/queue/queues";

const DIM = 8;

function ctx(role: "admin" | "viewer"): AuthzContext {
  return makeAuthzContext({
    actorKind: "operator",
    actorRef: `user-${role}`,
    ability: abilityForRole(role),
  });
}

function vec(salt: number, i: number, dim = DIM): number[] {
  return Array.from({ length: dim }, (_, k) => Math.sin(salt * 13.37 + i * 7.7 + k));
}

let credA: string;
let credB: string;

/** Probe stub: both credentials serve the same weights. */
const sameWeights: ProbeEmbedFn = async (_credentialId, texts) => texts.map((_, i) => vec(1, i));
/** Probe stub: the standby serves different weights. */
const differentWeights: ProbeEmbedFn = async (credentialId, texts) =>
  texts.map((_, i) => vec(credentialId === credA ? 1 : 99, i));
/** Probe stub: the standby returns a different dimension. */
const wrongDim: ProbeEmbedFn = async (credentialId, texts) =>
  texts.map((_, i) => vec(1, i, credentialId === credA ? DIM : DIM / 2));

async function makeCredential(label: string): Promise<string> {
  const id = randomUUID();
  await db.insert(providerCredential).values({
    id,
    kind: "openai-compatible",
    label,
    baseUrl: `https://${label}.example/v1`,
    apiKeyEncrypted: encryptString("sk-test"),
    apiKeyPreview: "test",
  });
  return id;
}

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE embedding_model, transcription_model, provider_credential, audit_log RESTART IDENTITY CASCADE`,
  );
  credA = await makeCredential("primary");
  credB = await makeCredential("standby");
});

afterAll(async () => {
  await closeQueueConnections();
});

async function makeEmbeddingModel(): Promise<string> {
  const id = randomUUID();
  await db.insert(embeddingModel).values({
    id,
    name: "test-embed",
    providerCredentialId: credA,
    modelName: "same-model/embed-v1",
    dim: DIM,
    seq: Math.floor(Math.random() * 1_000_000) + 992000,
  });
  return id;
}

describe("setEmbeddingModelStandby", () => {
  it("rejects the active credential and unknown credentials", async () => {
    const modelId = await makeEmbeddingModel();
    await expect(setEmbeddingModelStandby(modelId, credA, sameWeights)).rejects.toThrow(
      /must differ/,
    );
    await expect(setEmbeddingModelStandby(modelId, randomUUID(), sameWeights)).rejects.toThrow(
      /not found/,
    );
  });

  it("rejects a failing probe (different weights, wrong dimension)", async () => {
    const modelId = await makeEmbeddingModel();
    await expect(setEmbeddingModelStandby(modelId, credB, differentWeights)).rejects.toThrow(
      /cosine similarity/,
    );
    await expect(setEmbeddingModelStandby(modelId, credB, wrongDim)).rejects.toThrow(
      /dimensions differ/,
    );
    const [row] = await db.select().from(embeddingModel).where(eq(embeddingModel.id, modelId));
    expect(row!.standbyProviderCredentialId).toBeNull();
  });

  it("stores a probed standby and clears it with null", async () => {
    const modelId = await makeEmbeddingModel();
    const set = await setEmbeddingModelStandby(modelId, credB, sameWeights);
    expect(set.model.standbyProviderCredentialId).toBe(credB);
    expect(set.probe?.pass).toBe(true);
    expect(set.probe?.minSimilarity).toBeCloseTo(1, 6);

    const cleared = await setEmbeddingModelStandby(modelId, null);
    expect(cleared.model.standbyProviderCredentialId).toBeNull();
    expect(cleared.probe).toBeNull();
  });
});

describe("swapEmbeddingModelProvider", () => {
  it("exchanges active and standby (re-probed), and swapping back restores", async () => {
    const modelId = await makeEmbeddingModel();
    await setEmbeddingModelStandby(modelId, credB, sameWeights);
    // Simulate a prior automatic failover so the swap provably clears it.
    await db
      .update(embeddingModel)
      .set({ failoverAt: new Date() })
      .where(eq(embeddingModel.id, modelId));

    const swapped = await swapEmbeddingModelProvider(modelId, sameWeights);
    expect(swapped.model.providerCredentialId).toBe(credB);
    expect(swapped.model.standbyProviderCredentialId).toBe(credA);
    expect(swapped.model.failoverAt).toBeNull();

    const back = await swapEmbeddingModelProvider(modelId, sameWeights);
    expect(back.model.providerCredentialId).toBe(credA);
    expect(back.model.standbyProviderCredentialId).toBe(credB);
  });

  it("requires a standby, blocks failing probes, and pre-empts duplicate-row collisions", async () => {
    const modelId = await makeEmbeddingModel();
    await expect(swapEmbeddingModelProvider(modelId, sameWeights)).rejects.toThrow(/no standby/);

    await setEmbeddingModelStandby(modelId, credB, sameWeights);
    await expect(swapEmbeddingModelProvider(modelId, differentWeights)).rejects.toThrow(
      /cosine similarity/,
    );

    // A second row registering the same wire model under the standby
    // credential would violate the (credential, model_name) unique index.
    await db.insert(embeddingModel).values({
      id: randomUUID(),
      name: "duplicate-under-standby",
      providerCredentialId: credB,
      modelName: "same-model/embed-v1",
      dim: DIM,
      seq: Math.floor(Math.random() * 1_000_000) + 993000,
    });
    await expect(swapEmbeddingModelProvider(modelId, sameWeights)).rejects.toThrow(
      /already registers/,
    );
  });
});

describe("transcription standby commands (audited path, no probe)", () => {
  async function makeTranscriptionModel(): Promise<string> {
    const id = randomUUID();
    await db.insert(transcriptionModel).values({
      id,
      name: "test-whisper",
      providerCredentialId: credA,
      modelName: "same-model/whisper-v1",
    });
    return id;
  }

  it("viewer is denied before any work", async () => {
    const modelId = await makeTranscriptionModel();
    expect(() => setTranscriptionModelStandbyCommand(ctx("viewer"), modelId, credB)).toThrow(
      AuthzError,
    );
  });

  it("set + swap exchange credentials and write audit rows", async () => {
    const modelId = await makeTranscriptionModel();

    const set = await setTranscriptionModelStandbyCommand(ctx("admin"), modelId, credB);
    expect(set.standbyProviderCredentialId).toBe(credB);

    const swapped = await swapTranscriptionModelProviderCommand(ctx("admin"), modelId);
    expect(swapped.providerCredentialId).toBe(credB);
    expect(swapped.standbyProviderCredentialId).toBe(credA);

    const rows = await db
      .select({ action: auditLog.action, targetType: auditLog.targetType })
      .from(auditLog)
      .orderBy(desc(auditLog.seq))
      .limit(2);
    expect(rows.map((r) => r.action).sort()).toEqual([
      "admin.model.set_standby",
      "admin.model.swap_provider",
    ]);
    expect(rows.every((r) => r.targetType === "transcription_model")).toBe(true);
  });
});
