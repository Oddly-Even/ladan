/**
 * Model deletion — unused models can be removed; in-use models can't.
 *
 *   1. `deleteEmbeddingModel` removes a row when nothing references it.
 *   2. `deleteEmbeddingModel` reports `in_use` for a model referenced by a
 *      collection, an uploaded file, or an mcp_server_tool config (JSONB
 *      key `embeddingModelId`).
 *   3. `deleteCompletionModel` removes a row when no tool references it.
 *   4. `deleteCompletionModel` reports `in_use` for a model referenced by
 *      an mcp_server_tool config (JSONB key `completionModelId`).
 *   5. Both return `not_found` for unknown ids.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import {
  completionModel,
  embeddingModel,
  mcpServer,
  mcpServerTool,
  uploadedFile,
} from "@/lib/db/schema";
import {
  createProviderCredential,
  deleteProviderCredential,
  getProviderCredentialUsage,
} from "@/lib/providers/credentials";
import {
  createEmbeddingModel,
  deleteEmbeddingModel,
  getEmbeddingModelUsage,
  listEmbeddingModelUsage,
} from "@/lib/providers/embedding-models";
import {
  createCompletionModel,
  deleteCompletionModel,
  getCompletionModelUsage,
  listCompletionModelUsage,
} from "@/lib/providers/completion-models";
import { createCollection } from "@/lib/providers/collections";
import { closeQueueConnections } from "@/lib/queue/queues";

const DIM = 1536;
const UNKNOWN_ID = "00000000-0000-0000-0000-000000000000";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE uploaded_file, mcp_server, collection, embedding_model, completion_model, provider_credential RESTART IDENTITY CASCADE`,
  );
});

async function makeCredential() {
  return createProviderCredential({
    kind: "openai",
    label: "Test cred",
    apiKey: "sk-test-XXXX",
  });
}

async function insertMcpServer(slug: string) {
  const [row] = await db
    .insert(mcpServer)
    .values({
      slug,
      name: slug,
      // tests don't exercise auth — placeholder hash/preview.
      mcpTokenHash: "test-hash",
      mcpTokenPreview: "abcd",
    })
    .returning();
  if (!row) throw new Error("mcp_server insert returned no row");
  return row;
}

describe("deleteEmbeddingModel", () => {
  it("removes a model when nothing references it", async () => {
    const cred = await makeCredential();
    const m = await createEmbeddingModel({
      name: "Solo",
      providerCredentialId: cred.id,
      modelName: "text-embedding-3-small",
      dim: DIM,
    });

    const result = await deleteEmbeddingModel(m.id);
    expect(result).toEqual({ deleted: true });

    const [reloaded] = await db
      .select()
      .from(embeddingModel)
      .where(eq(embeddingModel.id, m.id))
      .limit(1);
    expect(reloaded).toBeUndefined();
  });

  it("reports in_use when a collection references the model", async () => {
    const cred = await makeCredential();
    const m = await createEmbeddingModel({
      name: "Pinned",
      providerCredentialId: cred.id,
      modelName: "text-embedding-3-small",
      dim: DIM,
    });
    await createCollection({ slug: "c1", name: "C1", embeddingModelId: m.id });

    const result = await deleteEmbeddingModel(m.id);
    expect(result.deleted).toBe(false);
    if (!result.deleted && result.reason === "in_use") {
      expect(result.usage.collectionCount).toBe(1);
      expect(result.usage.uploadedFileCount).toBe(0);
      expect(result.usage.toolCount).toBe(0);
    } else {
      throw new Error("expected in_use result");
    }
  });

  it("reports in_use when an uploaded file references the model", async () => {
    const cred = await makeCredential();
    const m = await createEmbeddingModel({
      name: "FileTarget",
      providerCredentialId: cred.id,
      modelName: "text-embedding-3-small",
      dim: DIM,
    });
    const col = await createCollection({
      slug: "c2",
      name: "C2",
      embeddingModelId: m.id,
    });
    await db.insert(uploadedFile).values({
      collectionId: col.id,
      mcpServerId: null,
      mcpSessionId: null,
      name: "doc.txt",
      mimeType: "text/plain",
      sizeBytes: 10,
      status: "ready",
      embeddingModelId: m.id,
      storageKey: "test/doc.txt",
    });

    const result = await deleteEmbeddingModel(m.id);
    expect(result.deleted).toBe(false);
    if (!result.deleted && result.reason === "in_use") {
      expect(result.usage.collectionCount).toBe(1);
      expect(result.usage.uploadedFileCount).toBe(1);
    } else {
      throw new Error("expected in_use result");
    }
  });

  it("reports in_use when an mcp_server_tool config pins the model", async () => {
    const cred = await makeCredential();
    const m = await createEmbeddingModel({
      name: "ToolTarget",
      providerCredentialId: cred.id,
      modelName: "text-embedding-3-small",
      dim: DIM,
    });
    const server = await insertMcpServer("mcp-1");
    await db.insert(mcpServerTool).values({
      mcpServerId: server.id,
      toolKind: "file_workbench_qa",
      toolName: "qa",
      config: {
        pinnedCollectionIds: [],
        embeddingModelId: m.id,
        completionModelId: UNKNOWN_ID,
      },
    });

    const result = await deleteEmbeddingModel(m.id);
    expect(result.deleted).toBe(false);
    if (!result.deleted && result.reason === "in_use") {
      expect(result.usage.toolCount).toBe(1);
    } else {
      throw new Error("expected in_use result");
    }
  });

  it("returns not_found for an unknown id", async () => {
    const result = await deleteEmbeddingModel(UNKNOWN_ID);
    expect(result).toEqual({ deleted: false, reason: "not_found" });
  });
});

describe("deleteCompletionModel", () => {
  it("removes a model when no tool references it", async () => {
    const cred = await makeCredential();
    const m = await createCompletionModel({
      name: "Solo",
      providerCredentialId: cred.id,
      modelName: "gpt-4o-mini",
    });

    const result = await deleteCompletionModel(m.id);
    expect(result).toEqual({ deleted: true });

    const [reloaded] = await db
      .select()
      .from(completionModel)
      .where(eq(completionModel.id, m.id))
      .limit(1);
    expect(reloaded).toBeUndefined();
  });

  it("reports in_use when an mcp_server_tool config pins the model", async () => {
    const cred = await makeCredential();
    const m = await createCompletionModel({
      name: "Pinned",
      providerCredentialId: cred.id,
      modelName: "gpt-4o-mini",
    });
    const server = await insertMcpServer("mcp-2");
    await db.insert(mcpServerTool).values({
      mcpServerId: server.id,
      toolKind: "file_workbench_summarize",
      toolName: "summarize",
      config: { completionModelId: m.id },
    });

    const result = await deleteCompletionModel(m.id);
    expect(result.deleted).toBe(false);
    if (!result.deleted && result.reason === "in_use") {
      expect(result.usage.toolCount).toBe(1);
    } else {
      throw new Error("expected in_use result");
    }
  });

  it("returns not_found for an unknown id", async () => {
    const result = await deleteCompletionModel(UNKNOWN_ID);
    expect(result).toEqual({ deleted: false, reason: "not_found" });
  });
});

describe("deleteProviderCredential", () => {
  it("removes a provider when no models are registered", async () => {
    const cred = await makeCredential();

    const result = await deleteProviderCredential(cred.id);
    expect(result).toEqual({ deleted: true });
  });

  it("reports in_use when models reference the provider", async () => {
    const cred = await makeCredential();
    await createEmbeddingModel({
      name: "E",
      providerCredentialId: cred.id,
      modelName: "text-embedding-3-small",
      dim: DIM,
    });
    await createCompletionModel({
      name: "C",
      providerCredentialId: cred.id,
      modelName: "gpt-4o-mini",
    });

    const result = await deleteProviderCredential(cred.id);
    expect(result.deleted).toBe(false);
    if (!result.deleted && result.reason === "in_use") {
      expect(result.usage.embeddingModelCount).toBe(1);
      expect(result.usage.completionModelCount).toBe(1);
    } else {
      throw new Error("expected in_use result");
    }
  });

  it("returns not_found for an unknown id", async () => {
    const result = await deleteProviderCredential(UNKNOWN_ID);
    expect(result).toEqual({ deleted: false, reason: "not_found" });
  });
});

describe("usage helpers", () => {
  it("getEmbeddingModelUsage / listEmbeddingModelUsage agree on counts", async () => {
    const cred = await makeCredential();
    const m = await createEmbeddingModel({
      name: "M",
      providerCredentialId: cred.id,
      modelName: "text-embedding-3-small",
      dim: DIM,
    });
    await createCollection({ slug: "u1", name: "U1", embeddingModelId: m.id });

    const single = await getEmbeddingModelUsage(m.id);
    const bulk = await listEmbeddingModelUsage();
    expect(single.collectionCount).toBe(1);
    expect(bulk.get(m.id)?.collectionCount).toBe(1);
  });

  it("getProviderCredentialUsage tallies registered embedding + chat models", async () => {
    const cred = await makeCredential();
    await createEmbeddingModel({
      name: "E",
      providerCredentialId: cred.id,
      modelName: "text-embedding-3-small",
      dim: DIM,
    });
    await createCompletionModel({
      name: "C",
      providerCredentialId: cred.id,
      modelName: "gpt-4o-mini",
    });

    const usage = await getProviderCredentialUsage(cred.id);
    expect(usage.embeddingModelCount).toBe(1);
    expect(usage.completionModelCount).toBe(1);
  });

  it("getCompletionModelUsage / listCompletionModelUsage agree on counts", async () => {
    const cred = await makeCredential();
    const m = await createCompletionModel({
      name: "M",
      providerCredentialId: cred.id,
      modelName: "gpt-4o-mini",
    });
    const server = await insertMcpServer("mcp-3");
    await db.insert(mcpServerTool).values({
      mcpServerId: server.id,
      toolKind: "file_workbench_summarize",
      toolName: "summarize",
      config: { completionModelId: m.id },
    });

    const single = await getCompletionModelUsage(m.id);
    const bulk = await listCompletionModelUsage();
    expect(single.toolCount).toBe(1);
    expect(bulk.get(m.id)?.toolCount).toBe(1);
  });
});
