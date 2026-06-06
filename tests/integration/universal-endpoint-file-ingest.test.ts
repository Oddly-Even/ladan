/**
 * Universal endpoints service the file-ingest tool they advertise.
 *
 * `universalToolDefs` exposes the file workbench (incl. `ingest_urls`) over a
 * universal endpoint's embedding-model collections, but the upload pipeline used
 * to hard-reject every template-less server with "does not accept file uploads".
 * `resolveIntakeConfig` now reads the intake config off the same universal tool
 * defs the MCP surface advertises, so a universal endpoint accepts an upload,
 * embeds it with its own model, and the file is readable by the same
 * endpoint+session — the chat-with-uploaded-file flow Eneo pairs against.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chunk, mcpServer, uploadedFile } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { performMcpUpload } from "@/lib/files/mcp-upload";
import { processFileIngest } from "@/lib/files/process-file-ingest";
import { listMcpFilesForSession } from "@/lib/files/uploaded-files";
import { parseFileRef } from "@/lib/mcp/tools/file-workbench/file-ref";
import { closeQueueConnections } from "@/lib/queue/queues";
import "@/mcp-templates";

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

async function universalEndpoint() {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "uni-cred",
    apiKey: "sk-test-uni-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "uni-model",
    providerCredentialId: cred.id,
    modelName: "fake-embed-1536",
    dim: DIM,
  });
  // A collection on the model — universal exposes retrieval over it (the file
  // workbench is emitted regardless, but this mirrors the real Eneo pairing).
  await createCollection({ slug: "uni-col", name: "Universal", embeddingModelId: model.id });

  const id = randomUUID();
  const slug = `universal-${randomUUID().slice(0, 8)}`;
  await db.insert(mcpServer).values({
    id,
    slug,
    name: "Universal endpoint",
    kind: "universal",
    embeddingModelId: model.id,
  });
  return { serverId: id, slug, embeddingModelId: model.id };
}

describe("universal endpoint — file ingest", () => {
  it("accepts an upload, stamps the endpoint+session scope, and embeds with the endpoint's model", async () => {
    const { serverId, slug, embeddingModelId } = await universalEndpoint();

    const file = new File(["Universal upload fixture.\n"], "notes.txt", { type: "text/plain" });
    const result = await performMcpUpload(slug, "session-uni", file);
    expect(result.status).toBe("queued");

    const uuid = parseFileRef(result.file_id).uuid;
    const [uploaded] = await db.select().from(uploadedFile).where(eq(uploadedFile.id, uuid));
    expect(uploaded?.mcpServerId).toBe(serverId);
    expect(uploaded?.mcpSessionId).toBe("session-uni");
    expect(uploaded?.expiresAt).toBeTruthy(); // session-scoped → has a TTL
    expect(uploaded?.embeddingModelId).toBe(embeddingModelId);

    await processFileIngest(uuid, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
    });
    const chunks = await db.select().from(chunk).where(eq(chunk.uploadedFileId, uuid));
    expect(chunks.length).toBeGreaterThan(0);

    // Read co-location: the same endpoint+session can see the file.
    const visible = await listMcpFilesForSession(serverId, "session-uni");
    expect(visible.map((f) => parseFileRef(f.file_id).uuid)).toContain(uuid);

    // A different session on the same endpoint cannot.
    const other = await listMcpFilesForSession(serverId, "session-other");
    expect(other.map((f) => parseFileRef(f.file_id).uuid)).not.toContain(uuid);
  });
});
