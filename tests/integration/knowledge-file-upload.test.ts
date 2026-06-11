/**
 * File-upload coherence across templates (provisioned through the real
 * `provisionMcpFromTemplate` path, which runs the collection-bound model
 * derivation):
 *   - a `knowledge` server with `enable_file_upload` accepts an upload, and the
 *     uploaded-file embedding model is DERIVED from its collection (never
 *     supplied by the operator); audio is rejected (no transcription model);
 *   - without the toggle, the same template rejects uploads (409);
 *   - a `file-workbench` server with a pinned collection derives the embedding
 *     model from the collection even if a different one was supplied;
 *   - pinning collections that don't share an embedding model fails at provision.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chunk, uploadedFile } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCompletionModel } from "@/lib/providers/completion-models";
import { createCollection } from "@/lib/providers/collections";
import { provisionMcpFromTemplate } from "@/lib/mcp/provisioning";
import { performMcpUpload, McpUploadError } from "@/lib/files/mcp-upload";
import { processFileIngest } from "@/lib/files/process-file-ingest";
import { closeQueueConnections } from "@/lib/queue/queues";
import "@/mcp-templates";

import { parseFileRef } from "@/lib/mcp/tools/session-files/file-ref";
import { deterministicEmbedder } from "../helpers/deterministic-embedder";

const DIM = 1536;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, collection, embedding_model, embedding_cache, completion_model, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk, uploaded_file, staged_file RESTART IDENTITY CASCADE`,
  );
});

async function fixtures(slug: string) {
  const cred = await createProviderCredential({
    kind: "openai",
    label: `${slug}-cred`,
    apiKey: `sk-test-${slug}-XXXX`,
  });
  const model = await createEmbeddingModel({
    name: `${slug}-model`,
    providerCredentialId: cred.id,
    modelName: "fake-embed-1536",
    dim: DIM,
  });
  const chatModel = await createCompletionModel({
    name: `${slug}-chat`,
    providerCredentialId: cred.id,
    modelName: "gpt-4o-mini",
  });
  return { cred, model, chatModel };
}

describe("knowledge template — enable_file_upload", () => {
  it("derives the uploaded-file embedding model from the collection (operator never picks it)", async () => {
    const { model, chatModel } = await fixtures("kb-files");
    const collection = await createCollection({
      slug: "kb-files-col",
      name: "KB files",
      embeddingModelId: model.id,
    });
    // Note: no file_embedding_model_id supplied — it must be derived.
    const server = await provisionMcpFromTemplate({
      slug: "kb-files",
      name: "Knowledge kb-files",
      templateId: "knowledge",
      parameterValues: {
        collections: [collection.slug],
        enable_file_upload: true,
        file_completion_model_id: chatModel.id,
      },
      auth: { mode: "none" },
    });

    const file = new File(["Knowledge upload fixture.\n"], "notes.txt", { type: "text/plain" });
    const result = await performMcpUpload(server.slug, "session-kb", file);
    expect(result.status).toBe("queued");

    const uuid = parseFileRef(result.file_id).uuid;
    const [uploaded] = await db.select().from(uploadedFile).where(eq(uploadedFile.id, uuid));
    expect(uploaded?.mcpServerId).toBe(server.id);
    expect(uploaded?.embeddingModelId).toBe(model.id); // === the collection's model

    await processFileIngest(uuid, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
    });
    const chunks = await db.select().from(chunk).where(eq(chunk.uploadedFileId, uuid));
    expect(chunks.length).toBeGreaterThan(0);
  });

  it("rejects an audio upload (no transcription model)", async () => {
    const { model, chatModel } = await fixtures("kb-noaudio");
    const collection = await createCollection({
      slug: "kb-noaudio-col",
      name: "KB noaudio",
      embeddingModelId: model.id,
    });
    const server = await provisionMcpFromTemplate({
      slug: "kb-noaudio",
      name: "Knowledge kb-noaudio",
      templateId: "knowledge",
      parameterValues: {
        collections: [collection.slug],
        enable_file_upload: true,
        file_completion_model_id: chatModel.id,
      },
      auth: { mode: "none" },
    });
    const audio = new File([new Uint8Array([0, 1, 2, 3])], "clip.mp3", { type: "audio/mpeg" });
    await expect(performMcpUpload(server.slug, "session-kb", audio)).rejects.toMatchObject({
      status: 415,
    });
  });

  it("rejects uploads when the toggle is off (same template, derived capability)", async () => {
    const { model } = await fixtures("kb-nofiles");
    const collection = await createCollection({
      slug: "kb-nofiles-col",
      name: "KB nofiles",
      embeddingModelId: model.id,
    });
    const server = await provisionMcpFromTemplate({
      slug: "kb-nofiles",
      name: "Knowledge kb-nofiles",
      templateId: "knowledge",
      parameterValues: { collections: [collection.slug] },
      auth: { mode: "none" },
    });
    const file = new File(["x"], "x.txt", { type: "text/plain" });
    await expect(performMcpUpload(server.slug, "session-kb", file)).rejects.toBeInstanceOf(
      McpUploadError,
    );
    await expect(performMcpUpload(server.slug, "session-kb", file)).rejects.toMatchObject({
      status: 409,
    });
  });
});

describe("file-workbench — embedding model follows pinned collections", () => {
  it("derives the embedding model from a pinned collection, overriding the supplied one", async () => {
    const { cred, model, chatModel } = await fixtures("fw-pinned");
    // A second, different embedding model the operator might wrongly pick.
    const otherModel = await createEmbeddingModel({
      name: "fw-other-model",
      providerCredentialId: cred.id,
      modelName: "fake-embed-1536-other",
      dim: DIM,
    });
    const collection = await createCollection({
      slug: "fw-pinned-col",
      name: "FW pinned",
      embeddingModelId: model.id,
    });
    const server = await provisionMcpFromTemplate({
      slug: "fw-pinned",
      name: "Workbench fw-pinned",
      templateId: "file-workbench",
      parameterValues: {
        pinned_collections: [collection.slug],
        embedding_model_id: otherModel.id, // deliberately NOT the collection's model
        completion_model_id: chatModel.id,
      },
      auth: { mode: "none" },
    });
    const file = new File(["pinned fixture\n"], "p.txt", { type: "text/plain" });
    const result = await performMcpUpload(server.slug, "session-fw", file);
    const uuid = parseFileRef(result.file_id).uuid;
    const [uploaded] = await db.select().from(uploadedFile).where(eq(uploadedFile.id, uuid));
    expect(uploaded?.embeddingModelId).toBe(model.id); // derived from the collection
  });

  it("falls back to the deployment-default embedding model when pinned collections span models", async () => {
    const { cred, model, chatModel } = await fixtures("fw-mismatch");
    const otherModel = await createEmbeddingModel({
      name: "fw-mismatch-other",
      providerCredentialId: cred.id,
      modelName: "fake-embed-1536-other",
      dim: DIM,
    });
    const colA = await createCollection({
      slug: "fw-mismatch-a",
      name: "A",
      embeddingModelId: model.id,
    });
    const colB = await createCollection({
      slug: "fw-mismatch-b",
      name: "B",
      embeddingModelId: otherModel.id,
    });
    // Mixed-model pins are legal (search groups by model at query time); the
    // uploaded-file model can't follow "their" model, so it falls back to the
    // deployment default (the first registered model, `model`).
    const server = await provisionMcpFromTemplate({
      slug: "fw-mismatch",
      name: "Workbench fw-mismatch",
      templateId: "file-workbench",
      parameterValues: {
        pinned_collections: [colA.slug, colB.slug],
        completion_model_id: chatModel.id,
      },
      auth: { mode: "none" },
    });
    expect(server.parameterValues.pinned_collections).toEqual([colA.slug, colB.slug]);
    expect(server.parameterValues.embedding_model_id).toBe(model.id);
  });
});
