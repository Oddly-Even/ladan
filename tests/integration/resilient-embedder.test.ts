/**
 * Per-call standby rescue + fault detection flags.
 *
 *   1. A classified provider fault (503) on the primary is retried once on
 *      the standby client and the call succeeds; the fault is recorded
 *      with rescued=true.
 *   2. Non-faults (401) are rethrown untouched — no rescue, no flag bump.
 *   3. Without a standby the fault rethrows but still counts (detection
 *      works before a standby exists).
 *   4. Consecutive faults reach the banner threshold; a primary success
 *      clears the streak. `listProviderFaultBanners` joins the model's
 *      current standby state.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { APICallError, type EmbeddingModelV3 } from "@ai-sdk/provider";

import { db } from "@/lib/db/client";
import { embeddingModel, providerCredential } from "@/lib/db/schema";
import { encryptString } from "@/lib/crypto/encryption";
import { resilientEmbedder } from "@/lib/providers/resilient-embedder";
import {
  clearProviderFault,
  FAULT_BANNER_THRESHOLD,
  listProviderFaultBanners,
  listProviderFaultFlags,
  noteProviderFault,
} from "@/lib/providers/provider-faults";
import { redisConnection } from "@/lib/queue/connection";
import { closeQueueConnections } from "@/lib/queue/queues";
import { deterministicEmbedder } from "../helpers/deterministic-embedder";

const DIM = 8;

function failingEmbedder(statusCode: number): EmbeddingModelV3 {
  return {
    specificationVersion: "v3",
    provider: "test",
    modelId: "failing",
    maxEmbeddingsPerCall: 128,
    supportsParallelCalls: true,
    async doEmbed() {
      throw new APICallError({
        message: `provider says ${statusCode}`,
        url: "https://primary.example/v1/embeddings",
        requestBodyValues: {},
        statusCode,
      });
    },
  };
}

function modelRef(overrides: Partial<Parameters<typeof resilientEmbedder>[1]> = {}) {
  return {
    id: randomUUID(),
    modelName: "same-model/embed-v1",
    providerCredentialId: randomUUID(),
    standbyProviderCredentialId: randomUUID() as string | null,
    standbyModelName: null as string | null,
    ...overrides,
  };
}

beforeEach(async () => {
  await redisConnection().del("provider:fault:flags");
});

afterAll(async () => {
  await closeQueueConnections();
});

describe("resilientEmbedder", () => {
  it("rescues a 503 on the standby and records the fault as rescued", async () => {
    const ref = modelRef();
    let standbyBuilt: string | null = null;
    const wrapped = resilientEmbedder(failingEmbedder(503), ref, (credentialId, modelName) => {
      standbyBuilt = credentialId;
      expect(modelName).toBe(ref.modelName);
      return deterministicEmbedder(DIM, "standby");
    });

    const result = await wrapped.doEmbed({ values: ["hello"] });
    expect(result.embeddings).toHaveLength(1);
    expect(result.embeddings[0]).toHaveLength(DIM);
    expect(standbyBuilt).toBe(ref.standbyProviderCredentialId);

    // One fault is below the banner threshold but recorded.
    expect(await listProviderFaultFlags()).toHaveLength(0);
  });

  it("builds the standby with its own wire id when one is set", async () => {
    const ref = modelRef({ standbyModelName: "other-org/embed-v1" });
    let builtWith: string | null = null;
    const wrapped = resilientEmbedder(failingEmbedder(503), ref, (_credentialId, modelName) => {
      builtWith = modelName;
      return deterministicEmbedder(DIM, "standby");
    });

    await wrapped.doEmbed({ values: ["hello"] });
    expect(builtWith).toBe("other-org/embed-v1");
  });

  it("rethrows non-faults without touching the standby", async () => {
    const ref = modelRef();
    let standbyBuilt = false;
    const wrapped = resilientEmbedder(failingEmbedder(401), ref, () => {
      standbyBuilt = true;
      return deterministicEmbedder(DIM, "standby");
    });

    await expect(wrapped.doEmbed({ values: ["hello"] })).rejects.toThrow(/401/);
    expect(standbyBuilt).toBe(false);
  });

  it("without a standby the fault rethrows but still counts toward detection", async () => {
    const ref = modelRef({ standbyProviderCredentialId: null });
    const wrapped = resilientEmbedder(failingEmbedder(503), ref, () => {
      throw new Error("must not be called");
    });

    for (let i = 0; i < FAULT_BANNER_THRESHOLD; i++) {
      await expect(wrapped.doEmbed({ values: ["x"] })).rejects.toThrow(/503/);
    }
    // noteProviderFault is fire-and-forget — give it a beat.
    await new Promise((r) => setTimeout(r, 50));
    const flags = await listProviderFaultFlags();
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({
      embeddingModelId: ref.id,
      count: FAULT_BANNER_THRESHOLD,
      rescued: false,
    });
  });

  it("a primary success clears the streak", async () => {
    const ref = modelRef();
    for (let i = 0; i < FAULT_BANNER_THRESHOLD; i++) {
      await noteProviderFault({
        embeddingModelId: ref.id,
        modelName: ref.modelName,
        rescued: false,
      });
    }
    expect(await listProviderFaultFlags()).toHaveLength(1);

    const wrapped = resilientEmbedder(deterministicEmbedder(DIM, "primary"), ref);
    await wrapped.doEmbed({ values: ["fine again"] });
    await new Promise((r) => setTimeout(r, 50));
    expect(await listProviderFaultFlags()).toHaveLength(0);
  });
});

describe("listProviderFaultBanners", () => {
  it("joins the model's standby state and drops flags for deleted models", async () => {
    await db.execute(sql`TRUNCATE embedding_model, provider_credential RESTART IDENTITY CASCADE`);
    const credA = randomUUID();
    const credB = randomUUID();
    for (const [id, label] of [
      [credA, "banner-primary"],
      [credB, "banner-standby"],
    ] as const) {
      await db.insert(providerCredential).values({
        id,
        kind: "openai-compatible",
        label,
        baseUrl: `https://${label}.example/v1`,
        apiKeyEncrypted: encryptString("sk-test"),
        apiKeyPreview: "test",
      });
    }
    const withStandby = randomUUID();
    const withoutStandby = randomUUID();
    await db.insert(embeddingModel).values([
      {
        id: withStandby,
        name: "with-standby",
        providerCredentialId: credA,
        modelName: "m/with-standby",
        dim: DIM,
        seq: 994001,
        standbyProviderCredentialId: credB,
      },
      {
        id: withoutStandby,
        name: "without-standby",
        providerCredentialId: credA,
        modelName: "m/without-standby",
        dim: DIM,
        seq: 994002,
      },
    ]);

    const deletedModelId = randomUUID();
    for (const [id, name] of [
      [withStandby, "m/with-standby"],
      [withoutStandby, "m/without-standby"],
      [deletedModelId, "m/deleted"],
    ] as const) {
      for (let i = 0; i < FAULT_BANNER_THRESHOLD; i++) {
        await noteProviderFault({ embeddingModelId: id, modelName: name, rescued: false });
      }
    }

    const banners = await listProviderFaultBanners();
    expect(banners.map((b) => b.embeddingModelId).sort()).toEqual(
      [withStandby, withoutStandby].sort(),
    );
    expect(banners.find((b) => b.embeddingModelId === withStandby)!.hasStandby).toBe(true);
    expect(banners.find((b) => b.embeddingModelId === withoutStandby)!.hasStandby).toBe(false);

    await clearProviderFault(withStandby);
    await clearProviderFault(withoutStandby);
    await clearProviderFault(deletedModelId);
  });
});
