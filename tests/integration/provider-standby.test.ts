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
const sameWeights: ProbeEmbedFn = async (_credentialId, _modelName, texts) =>
  texts.map((_, i) => vec(1, i));
/** Probe stub: the standby serves different weights. */
const differentWeights: ProbeEmbedFn = async (credentialId, _modelName, texts) =>
  texts.map((_, i) => vec(credentialId === credA ? 1 : 99, i));
/** Probe stub: the standby returns a different dimension. */
const wrongDim: ProbeEmbedFn = async (credentialId, _modelName, texts) =>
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
    await expect(setEmbeddingModelStandby(modelId, credA, null, sameWeights)).rejects.toThrow(
      /must differ/,
    );
    await expect(
      setEmbeddingModelStandby(modelId, randomUUID(), null, sameWeights),
    ).rejects.toThrow(/not found/);
  });

  it("rejects a failing probe (different weights, wrong dimension)", async () => {
    const modelId = await makeEmbeddingModel();
    await expect(setEmbeddingModelStandby(modelId, credB, null, differentWeights)).rejects.toThrow(
      /cosine similarity/,
    );
    await expect(setEmbeddingModelStandby(modelId, credB, null, wrongDim)).rejects.toThrow(
      /dimensions differ/,
    );
    const [row] = await db.select().from(embeddingModel).where(eq(embeddingModel.id, modelId));
    expect(row!.standbyProviderCredentialId).toBeNull();
  });

  it("stores a probed standby and clears it with null", async () => {
    const modelId = await makeEmbeddingModel();
    const set = await setEmbeddingModelStandby(modelId, credB, null, sameWeights);
    expect(set.model.standbyProviderCredentialId).toBe(credB);
    expect(set.probe?.pass).toBe(true);
    expect(set.probe?.minSimilarity).toBeCloseTo(1, 6);

    const cleared = await setEmbeddingModelStandby(modelId, null);
    expect(cleared.model.standbyProviderCredentialId).toBeNull();
    expect(cleared.probe).toBeNull();
  });

  it("stores a variant wire id, probes the standby with it, and clear nulls both columns", async () => {
    const modelId = await makeEmbeddingModel();
    const probeCalls: Array<{ credentialId: string; modelName: string }> = [];
    const recording: ProbeEmbedFn = async (credentialId, modelName, texts) => {
      probeCalls.push({ credentialId, modelName });
      return texts.map((_, i) => vec(1, i));
    };

    const set = await setEmbeddingModelStandby(modelId, credB, "other-org/embed-v1", recording);
    expect(set.model.standbyProviderCredentialId).toBe(credB);
    expect(set.model.standbyModelName).toBe("other-org/embed-v1");
    expect(probeCalls).toContainEqual({ credentialId: credA, modelName: "same-model/embed-v1" });
    expect(probeCalls).toContainEqual({ credentialId: credB, modelName: "other-org/embed-v1" });

    const cleared = await setEmbeddingModelStandby(modelId, null);
    expect(cleared.model.standbyProviderCredentialId).toBeNull();
    expect(cleared.model.standbyModelName).toBeNull();
  });

  it("normalizes a standby wire id equal to the active one to NULL", async () => {
    const modelId = await makeEmbeddingModel();
    const set = await setEmbeddingModelStandby(modelId, credB, "same-model/embed-v1", sameWeights);
    expect(set.model.standbyModelName).toBeNull();
  });

  it("DB CHECKs reject orphan or duplicate standby wire ids", async () => {
    // postgres.js wraps constraint errors in a generic "Failed query"
    // message, so assert via the pg error code on the cause instead.
    const constraintOf = async (insert: Promise<unknown>): Promise<string> => {
      try {
        await insert;
        return "(insert unexpectedly succeeded)";
      } catch (err) {
        const cause = (err as Error).cause as { constraint_name?: string } | undefined;
        return cause?.constraint_name ?? (err as Error).message;
      }
    };

    // standby_model_name without a standby credential
    expect(
      await constraintOf(
        db.insert(embeddingModel).values({
          id: randomUUID(),
          name: "orphan-wire-id",
          providerCredentialId: credA,
          modelName: "m",
          standbyModelName: "m2",
          dim: DIM,
          seq: Math.floor(Math.random() * 1_000_000) + 994000,
        }),
      ),
    ).toBe("embedding_model_standby_name_requires_standby");
    // standby_model_name equal to model_name
    expect(
      await constraintOf(
        db.insert(embeddingModel).values({
          id: randomUUID(),
          name: "same-wire-id",
          providerCredentialId: credA,
          standbyProviderCredentialId: credB,
          modelName: "m",
          standbyModelName: "m",
          dim: DIM,
          seq: Math.floor(Math.random() * 1_000_000) + 995000,
        }),
      ),
    ).toBe("embedding_model_standby_name_distinct");
  });
});

describe("swapEmbeddingModelProvider", () => {
  it("exchanges active and standby (re-probed), and swapping back restores", async () => {
    const modelId = await makeEmbeddingModel();
    await setEmbeddingModelStandby(modelId, credB, null, sameWeights);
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

  it("exchanges wire ids alongside credentials, and swapping back restores them", async () => {
    const modelId = await makeEmbeddingModel();
    await setEmbeddingModelStandby(modelId, credB, "other-org/embed-v1", sameWeights);

    const swapped = await swapEmbeddingModelProvider(modelId, sameWeights);
    expect(swapped.model.providerCredentialId).toBe(credB);
    expect(swapped.model.modelName).toBe("other-org/embed-v1");
    expect(swapped.model.standbyProviderCredentialId).toBe(credA);
    expect(swapped.model.standbyModelName).toBe("same-model/embed-v1");

    const back = await swapEmbeddingModelProvider(modelId, sameWeights);
    expect(back.model.modelName).toBe("same-model/embed-v1");
    expect(back.model.standbyModelName).toBe("other-org/embed-v1");
  });

  it("keys the collision pre-empt on the standby wire id when one is set", async () => {
    const modelId = await makeEmbeddingModel();
    await setEmbeddingModelStandby(modelId, credB, "other-org/embed-v1", sameWeights);

    // A row under credB with the ACTIVE wire id no longer collides — the
    // post-swap row will carry the standby's wire id.
    await db.insert(embeddingModel).values({
      id: randomUUID(),
      name: "active-id-under-standby",
      providerCredentialId: credB,
      modelName: "same-model/embed-v1",
      dim: DIM,
      seq: Math.floor(Math.random() * 1_000_000) + 996000,
    });
    const swapped = await swapEmbeddingModelProvider(modelId, sameWeights);
    expect(swapped.model.modelName).toBe("other-org/embed-v1");

    // But a row under the NEW standby (credA) with the wire id the row
    // would take back blocks the return swap.
    await db.insert(embeddingModel).values({
      id: randomUUID(),
      name: "blocks-swap-back",
      providerCredentialId: credA,
      modelName: "same-model/embed-v1",
      dim: DIM,
      seq: Math.floor(Math.random() * 1_000_000) + 997000,
    });
    await expect(swapEmbeddingModelProvider(modelId, sameWeights)).rejects.toThrow(
      /already registers same-model\/embed-v1/,
    );
  });

  it("requires a standby, blocks failing probes, and pre-empts duplicate-row collisions", async () => {
    const modelId = await makeEmbeddingModel();
    await expect(swapEmbeddingModelProvider(modelId, sameWeights)).rejects.toThrow(/no standby/);

    await setEmbeddingModelStandby(modelId, credB, null, sameWeights);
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

  it("stores a variant wire id (audited) and the swap exchanges it", async () => {
    const modelId = await makeTranscriptionModel();

    const set = await setTranscriptionModelStandbyCommand(
      ctx("admin"),
      modelId,
      credB,
      "other-org/whisper-v1",
    );
    expect(set.standbyModelName).toBe("other-org/whisper-v1");

    const [audit] = await db
      .select({ params: auditLog.params })
      .from(auditLog)
      .orderBy(desc(auditLog.seq))
      .limit(1);
    expect(audit!.params).toMatchObject({ standbyModelName: "other-org/whisper-v1" });

    const swapped = await swapTranscriptionModelProviderCommand(ctx("admin"), modelId);
    expect(swapped.modelName).toBe("other-org/whisper-v1");
    expect(swapped.standbyModelName).toBe("same-model/whisper-v1");
  });
});
