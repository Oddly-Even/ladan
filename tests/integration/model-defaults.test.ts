/**
 * Default-model behavior:
 *
 *   1. First model created (per type) auto-becomes default.
 *   2. `setEmbeddingModelDefault` / `setCompletionModelDefault` swap
 *      transactionally — the partial unique index never sees two defaults.
 *   3. Setting default on an unknown id returns null.
 *   4. `createCollectionWithPairedMcp` falls back to the default embedding
 *      model when `embeddingModelId` is omitted; raises a clear error if no
 *      default is configured.
 *   5. `provisionMcpFromTemplate` (`file-workbench`) fills missing model
 *      params from the deployment defaults.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { completionModel, embeddingModel } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import {
  createEmbeddingModel,
  loadDefaultEmbeddingModel,
  setEmbeddingModelDefault,
} from "@/lib/providers/embedding-models";
import {
  createCompletionModel,
  loadDefaultCompletionModel,
  loadDefaultHelperCompletionModel,
  setCompletionModelDefault,
  setCompletionModelHelperDefault,
} from "@/lib/providers/completion-models";
import {
  createRerankModel,
  loadDefaultRerankModel,
  setRerankModelDefault,
} from "@/lib/providers/rerank-models";
import {
  createTranscriptionModel,
  loadDefaultTranscriptionModel,
} from "@/lib/providers/transcription-models";
import { createCollection } from "@/lib/providers/collections";
import { provisionMcpFromTemplate } from "@/lib/mcp/provisioning";
import { closeQueueConnections } from "@/lib/queue/queues";
// Side-effect: register the bundled templates.
import "@/mcp-templates";
import { seedCollectionWithEndpoint as createCollectionWithPairedMcp } from "../helpers/seed-collection";

const DIM = 1536;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, collection, embedding_model, embedding_cache, completion_model, rerank_model, transcription_model, provider_credential RESTART IDENTITY CASCADE`,
  );
});

async function makeCredential(label = "Test cred") {
  return createProviderCredential({
    kind: "openai",
    label,
    apiKey: "sk-test-XXXX",
  });
}

describe("auto-default-when-empty", () => {
  it("flags the first embedding model as default; subsequent models stay non-default", async () => {
    const cred = await makeCredential();
    const first = await createEmbeddingModel({
      name: "First",
      providerCredentialId: cred.id,
      modelName: "text-embedding-3-small",
      dim: DIM,
    });
    expect(first.isDefault).toBe(true);

    const second = await createEmbeddingModel({
      name: "Second",
      providerCredentialId: cred.id,
      // Different wire model so the (provider, modelName) unique index is
      // happy. Dim stays under pgvector's 2000-dim HNSW limit.
      modelName: "text-embedding-other",
      dim: 1024,
    });
    expect(second.isDefault).toBe(false);
  });

  it("flags the first completion model as default; subsequent ones stay non-default", async () => {
    const cred = await makeCredential();
    const first = await createCompletionModel({
      name: "First",
      providerCredentialId: cred.id,
      modelName: "gpt-4o-mini",
    });
    expect(first.isDefault).toBe(true);

    const second = await createCompletionModel({
      name: "Second",
      providerCredentialId: cred.id,
      modelName: "gpt-4o",
    });
    expect(second.isDefault).toBe(false);
    expect(first.isHelperDefault).toBe(true);
    expect(second.isHelperDefault).toBe(false);
  });
});

describe("setEmbeddingModelDefault", () => {
  it("swaps the default transactionally; partial unique index holds", async () => {
    const cred = await makeCredential();
    const a = await createEmbeddingModel({
      name: "A",
      providerCredentialId: cred.id,
      modelName: "a",
      dim: DIM,
    });
    const b = await createEmbeddingModel({
      name: "B",
      providerCredentialId: cred.id,
      modelName: "b",
      dim: DIM,
    });
    expect(a.isDefault).toBe(true);
    expect(b.isDefault).toBe(false);

    const updated = await setEmbeddingModelDefault(b.id);
    expect(updated?.id).toBe(b.id);
    expect(updated?.isDefault).toBe(true);

    const aReloaded = await db
      .select()
      .from(embeddingModel)
      .where(eq(embeddingModel.id, a.id))
      .limit(1);
    expect(aReloaded[0]?.isDefault).toBe(false);

    // Invariant: exactly one row marked default.
    const allDefaults = await db
      .select()
      .from(embeddingModel)
      .where(eq(embeddingModel.isDefault, true));
    expect(allDefaults.length).toBe(1);
    expect(allDefaults[0]?.id).toBe(b.id);
  });

  it("returns null for an unknown id", async () => {
    const result = await setEmbeddingModelDefault("00000000-0000-0000-0000-000000000000");
    expect(result).toBeNull();
  });
});

describe("setCompletionModelDefault", () => {
  it("swaps the default transactionally", async () => {
    const cred = await makeCredential();
    const a = await createCompletionModel({
      name: "A",
      providerCredentialId: cred.id,
      modelName: "a",
    });
    const b = await createCompletionModel({
      name: "B",
      providerCredentialId: cred.id,
      modelName: "b",
    });
    const updated = await setCompletionModelDefault(b.id);
    expect(updated?.isDefault).toBe(true);

    const all = await db.select().from(completionModel).where(eq(completionModel.isDefault, true));
    expect(all.length).toBe(1);
    expect(all[0]?.id).toBe(b.id);

    const aReloaded = await db
      .select()
      .from(completionModel)
      .where(eq(completionModel.id, a.id))
      .limit(1);
    expect(aReloaded[0]?.isDefault).toBe(false);
  });
});

describe("setCompletionModelHelperDefault", () => {
  it("swaps the helper default independently from the template default", async () => {
    const cred = await makeCredential();
    const a = await createCompletionModel({
      name: "A",
      providerCredentialId: cred.id,
      modelName: "a",
    });
    const b = await createCompletionModel({
      name: "B",
      providerCredentialId: cred.id,
      modelName: "b",
    });
    const updated = await setCompletionModelHelperDefault(b.id);
    expect(updated?.isHelperDefault).toBe(true);

    const helperDefaults = await db
      .select()
      .from(completionModel)
      .where(eq(completionModel.isHelperDefault, true));
    expect(helperDefaults.length).toBe(1);
    expect(helperDefaults[0]?.id).toBe(b.id);

    const regularDefaults = await db
      .select()
      .from(completionModel)
      .where(eq(completionModel.isDefault, true));
    expect(regularDefaults[0]?.id).toBe(a.id);
  });
});

describe("loadDefault helpers", () => {
  it("returns null when no default is configured", async () => {
    expect(await loadDefaultEmbeddingModel()).toBeNull();
    expect(await loadDefaultCompletionModel()).toBeNull();
    expect(await loadDefaultHelperCompletionModel()).toBeNull();
  });

  it("returns the default row when one exists", async () => {
    const cred = await makeCredential();
    const m = await createEmbeddingModel({
      name: "Only",
      providerCredentialId: cred.id,
      modelName: "only",
      dim: DIM,
    });
    const loaded = await loadDefaultEmbeddingModel();
    expect(loaded?.id).toBe(m.id);

    const chat = await createCompletionModel({
      name: "Only chat",
      providerCredentialId: cred.id,
      modelName: "only-chat",
    });
    const helper = await loadDefaultHelperCompletionModel();
    expect(helper?.id).toBe(chat.id);
  });
});

describe("createCollectionWithPairedMcp default-model fallback", () => {
  it("uses the default embedding model when embeddingModelId is omitted", async () => {
    const cred = await makeCredential();
    const m = await createEmbeddingModel({
      name: "Default",
      providerCredentialId: cred.id,
      modelName: "default",
      dim: DIM,
    });

    const result = await createCollectionWithPairedMcp({
      slug: "implicit-model",
      name: "Implicit",
    });
    expect(result.collection.embeddingModelId).toBe(m.id);
    // The paired endpoint is the collection's own knowledge server.
    expect(result.mcpServer.templateId).toBe("knowledge");
    expect(result.mcpServer.parameterValues.collections).toEqual(["implicit-model"]);
  });

  it("raises a clear error when no embeddingModelId AND no default configured", async () => {
    await expect(
      createCollectionWithPairedMcp({ slug: "no-default", name: "No default" }),
    ).rejects.toThrow(/no default embedding model configured/i);
  });
});

describe("provisionMcpFromTemplate default-model fallback", () => {
  it("fills missing file-workbench model params from deployment defaults", async () => {
    const cred = await makeCredential();
    const embedding = await createEmbeddingModel({
      name: "Default emb",
      providerCredentialId: cred.id,
      modelName: "emb",
      dim: DIM,
    });
    const completion = await createCompletionModel({
      name: "Default chat",
      providerCredentialId: cred.id,
      modelName: "chat",
    });

    const created = await provisionMcpFromTemplate({
      slug: "fw-implicit",
      name: "FW implicit",
      templateId: "file-workbench",
      parameterValues: {}, // both model ids omitted on purpose
    });

    expect(created.slug).toBe("fw-implicit");
    const params = created.parameterValues as Record<string, unknown>;
    expect(params.embedding_model_id).toBe(embedding.id);
    expect(params.completion_model_id).toBe(completion.id);
  });

  it("fills the transcription model for audio-transcription from the deployment default", async () => {
    const cred = await makeCredential();
    const embedding = await createEmbeddingModel({
      name: "Default emb",
      providerCredentialId: cred.id,
      modelName: "emb",
      dim: DIM,
    });
    const completion = await createCompletionModel({
      name: "Default chat",
      providerCredentialId: cred.id,
      modelName: "chat",
    });
    const transcription = await createTranscriptionModel({
      name: "Default whisper",
      providerCredentialId: cred.id,
      modelName: "whisper-1",
    });

    const created = await provisionMcpFromTemplate({
      slug: "audio-implicit",
      name: "Audio implicit",
      templateId: "audio-transcription",
      parameterValues: {}, // all three model ids omitted on purpose
    });

    const params = created.parameterValues as Record<string, unknown>;
    expect(params.embedding_model_id).toBe(embedding.id);
    expect(params.completion_model_id).toBe(completion.id);
    expect(params.transcription_model_id).toBe(transcription.id);
  });

  it("does NOT auto-fill the optional rerank model even when a default exists", async () => {
    const cred = await makeCredential();
    await createEmbeddingModel({
      name: "Default emb",
      providerCredentialId: cred.id,
      modelName: "emb",
      dim: DIM,
    });
    const rerank = await createRerankModel({
      name: "Default rerank",
      providerCredentialId: cred.id,
      modelName: "rerank-1",
    });
    expect(rerank.isDefault).toBe(true);
    const col = await createCollection({ slug: "kn-col", name: "KB" });

    // A bare knowledge server pins one collection but leaves every rerank
    // param blank. Rerank is opt-in ("blank = plain dense ranking"), so the
    // default must NOT be back-filled.
    const created = await provisionMcpFromTemplate({
      slug: "kn-no-rerank",
      name: "Knowledge no rerank",
      templateId: "knowledge",
      parameterValues: { collections: [col.slug] },
    });

    const params = created.parameterValues as Record<string, unknown>;
    expect(params.rerank_model_id).toBeUndefined();
    expect(params.deep_retrieve_rerank_model_id).toBeUndefined();
    expect(params.overview_rerank_model_id).toBeUndefined();
  });

  it("skips defaulting a model hidden behind an off toggle, fills it when on", async () => {
    const cred = await makeCredential();
    await createEmbeddingModel({
      name: "Default emb",
      providerCredentialId: cred.id,
      modelName: "emb",
      dim: DIM,
    });
    const completion = await createCompletionModel({
      name: "Default chat",
      providerCredentialId: cred.id,
      modelName: "chat",
    });
    const col = await createCollection({ slug: "kn-dr-col", name: "KB" });

    // deep_retrieve OFF → judge_model_id (dependsOn enable_deep_retrieve) is
    // not in play, so it must stay unfilled.
    const off = await provisionMcpFromTemplate({
      slug: "kn-dr-off",
      name: "DR off",
      templateId: "knowledge",
      parameterValues: { collections: [col.slug], enable_deep_retrieve: false },
    });
    expect((off.parameterValues as Record<string, unknown>).judge_model_id).toBeUndefined();

    // deep_retrieve ON, judge omitted → filled from the completion default.
    const on = await provisionMcpFromTemplate({
      slug: "kn-dr-on",
      name: "DR on",
      templateId: "knowledge",
      parameterValues: { collections: [col.slug], enable_deep_retrieve: true },
    });
    expect((on.parameterValues as Record<string, unknown>).judge_model_id).toBe(completion.id);
  });
});

describe("default rerank/transcription loaders", () => {
  it("loadDefaultRerankModel / loadDefaultTranscriptionModel return null then the default", async () => {
    expect(await loadDefaultRerankModel()).toBeNull();
    expect(await loadDefaultTranscriptionModel()).toBeNull();

    const cred = await makeCredential();
    const rerank = await createRerankModel({
      name: "Only rerank",
      providerCredentialId: cred.id,
      modelName: "rerank-1",
    });
    const transcription = await createTranscriptionModel({
      name: "Only whisper",
      providerCredentialId: cred.id,
      modelName: "whisper-1",
    });

    expect((await loadDefaultRerankModel())?.id).toBe(rerank.id);
    expect((await loadDefaultTranscriptionModel())?.id).toBe(transcription.id);
  });

  it("setRerankModelDefault swaps the default transactionally", async () => {
    const cred = await makeCredential();
    const a = await createRerankModel({
      name: "A",
      providerCredentialId: cred.id,
      modelName: "a",
    });
    const b = await createRerankModel({
      name: "B",
      providerCredentialId: cred.id,
      modelName: "b",
    });
    expect(a.isDefault).toBe(true);
    expect(b.isDefault).toBe(false);

    const updated = await setRerankModelDefault(b.id);
    expect(updated?.isDefault).toBe(true);
    expect((await loadDefaultRerankModel())?.id).toBe(b.id);
  });
});
