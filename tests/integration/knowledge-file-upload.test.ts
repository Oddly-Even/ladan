/**
 * `knowledge` template opting into file intake via `enable_file_upload` — proves
 * the capability is derive-from-tools, not template-id bound:
 *   - a knowledge server WITH the toggle accepts an upload, stamps the chosen
 *     file embedding model, and ingests; audio is rejected (no transcription
 *     model);
 *   - a knowledge server WITHOUT the toggle rejects uploads (409) even though
 *     it's the same template.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chunk, uploadedFile } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCompletionModel } from "@/lib/providers/completion-models";
import { createCollection } from "@/lib/providers/collections";
import { createMcpServerFromTemplate } from "@/lib/mcp/mcp-servers";
import { performMcpUpload, McpUploadError } from "@/lib/files/mcp-upload";
import { processFileIngest } from "@/lib/files/process-file-ingest";
import { closeQueueConnections } from "@/lib/queue/queues";
import "@/mcp-templates";

import { parseFileRef } from "@/lib/mcp/tools/file-workbench/file-ref";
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

async function knowledgeServer(slug: string, enableFileUpload: boolean) {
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
  const collection = await createCollection({
    slug: `${slug}-col`,
    name: `Collection ${slug}`,
    embeddingModelId: model.id,
  });
  const server = await createMcpServerFromTemplate({
    slug,
    name: `Knowledge ${slug}`,
    templateId: "knowledge",
    parameterValues: {
      collections: [collection.slug],
      ...(enableFileUpload
        ? {
            enable_file_upload: true,
            file_embedding_model_id: model.id,
            file_completion_model_id: chatModel.id,
          }
        : {}),
    },
    auth: { mode: "none" },
  });
  return { server, model };
}

describe("knowledge template — enable_file_upload", () => {
  it("accepts + ingests a text upload, stamping the chosen file embedding model", async () => {
    const { server, model } = await knowledgeServer("kb-files", true);
    const file = new File(["Knowledge upload fixture.\n"], "notes.txt", { type: "text/plain" });

    const result = await performMcpUpload(server.slug, "session-kb", file);
    expect(result.status).toBe("queued");

    const uuid = parseFileRef(result.file_id).uuid;
    const [row] = await db.select().from(uploadedFile).where(eq(uploadedFile.id, uuid));
    expect(row?.mcpServerId).toBe(server.id);
    expect(row?.embeddingModelId).toBe(model.id);

    await processFileIngest(uuid, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
    });
    const chunks = await db.select().from(chunk).where(eq(chunk.uploadedFileId, uuid));
    expect(chunks.length).toBeGreaterThan(0);
  });

  it("rejects an audio upload (no transcription model)", async () => {
    const { server } = await knowledgeServer("kb-noaudio", true);
    const audio = new File([new Uint8Array([0, 1, 2, 3])], "clip.mp3", { type: "audio/mpeg" });
    await expect(performMcpUpload(server.slug, "session-kb", audio)).rejects.toMatchObject({
      status: 415,
    });
  });

  it("rejects uploads when the toggle is off (same template, derived capability)", async () => {
    const { server } = await knowledgeServer("kb-nofiles", false);
    const file = new File(["x"], "x.txt", { type: "text/plain" });
    await expect(performMcpUpload(server.slug, "session-kb", file)).rejects.toBeInstanceOf(
      McpUploadError,
    );
    await expect(performMcpUpload(server.slug, "session-kb", file)).rejects.toMatchObject({
      status: 409,
    });
  });
});
