/**
 * Image-rehosting on file ingest — integration coverage for the markdown path
 * (DOCX/PDF share the same sink + persistence, exercised here via markdown
 * because its bytes are trivial to synthesize). Verifies the full chain:
 *
 *   ingest md w/ a data-URI image
 *     → the image is uploaded to S3 + recorded as a `file_asset`
 *     → `extracted_markdown` references a signed `/api/assets/{id}` URL (no base64)
 *     → the embedder receives the alt text WITHOUT the signed URL
 *     → deleting the file removes the asset row AND its S3 object
 *
 * Uses the REAL image sink (S3 is available in the integration env) and a
 * recording wrapper around the deterministic embedder — DI, not module mocks,
 * per the repo's vitest `isolate:false` posture.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { EmbeddingModelV3 } from "@ai-sdk/provider";
import { db } from "@/lib/db/client";
import {
  embeddingModel,
  fileAsset,
  mcpServer,
  providerCredential,
  uploadedFile,
} from "@/lib/db/schema";
import { encryptString } from "@/lib/crypto/encryption";
import { createMcpUploadedFile, deleteUploadedFile } from "@/lib/files/uploaded-files";
import { processFileIngest } from "@/lib/files/process-file-ingest";
import { s3Storage } from "@/lib/files/storage";
import { deterministicEmbedder } from "../helpers/deterministic-embedder";

const DIM = 1536;
const SESSION_ID = "sess-img-1";
const PNG_1PX_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

let credentialId: string;
let embeddingModelId: string;
let serverId: string;

/** Wrap the deterministic embedder so we can assert what text was embedded. */
function recordingEmbedder(captured: string[]): EmbeddingModelV3 {
  const inner = deterministicEmbedder(DIM, "provider");
  return {
    ...inner,
    async doEmbed(opts) {
      captured.push(...opts.values);
      return inner.doEmbed(opts);
    },
  };
}

beforeAll(async () => {
  credentialId = randomUUID();
  await db.insert(providerCredential).values({
    id: credentialId,
    kind: "openai-compatible",
    label: "test-img",
    baseUrl: "https://api.example.test/v1",
    apiKeyEncrypted: encryptString("sk-test"),
    apiKeyPreview: "test",
  });
  embeddingModelId = randomUUID();
  await db.insert(embeddingModel).values({
    id: embeddingModelId,
    name: "test-embed-img",
    providerCredentialId: credentialId,
    modelName: "text-embedding-3-small",
    dim: DIM,
    seq: 992001,
  });
  serverId = randomUUID();
  await db.insert(mcpServer).values({
    id: serverId,
    slug: `img-${serverId.slice(0, 8)}`,
    name: "img-test",
    templateId: "file-workbench",
    parameterValues: { embedding_model_id: embeddingModelId },
  });
});

afterAll(async () => {
  await db.delete(uploadedFile).where(eq(uploadedFile.mcpServerId, serverId));
  await db.delete(mcpServer).where(eq(mcpServer.id, serverId));
  await db.delete(embeddingModel).where(eq(embeddingModel.id, embeddingModelId));
  await db.delete(providerCredential).where(eq(providerCredential.id, credentialId));
});

describe("file image rehosting", () => {
  it("rehosts an embedded image, rewrites the markdown, and keeps the URL out of embeddings", async () => {
    const fileId = randomUUID();
    const md = `# How to reset\n\nFollow these steps.\n\n![the reset button](data:image/png;base64,${PNG_1PX_B64})\n\nDone.`;
    await createMcpUploadedFile({
      id: fileId,
      mcpServerId: serverId,
      mcpSessionId: SESSION_ID,
      name: "howto.md",
      mimeType: "text/markdown",
      sizeBytes: md.length,
      embeddingModelId,
      storageKey: `mcp/${serverId}/${SESSION_ID}/${fileId}/howto.md`,
      contentHash: Buffer.from("md-hash"),
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });

    const embedded: string[] = [];
    await processFileIngest(fileId, {
      rawBytesOverride: Buffer.from(md, "utf8"),
      embeddingModelFactory: async () => recordingEmbedder(embedded),
    });

    const [row] = await db.select().from(uploadedFile).where(eq(uploadedFile.id, fileId)).limit(1);
    expect(row?.status).toBe("ready");
    // The data URI is gone; a signed asset URL took its place.
    expect(row?.extractedMarkdown).not.toContain("data:image");
    expect(row?.extractedMarkdown).toMatch(
      /!\[the reset button\]\(\S*\/api\/assets\/[0-9a-f-]+(\.\w+)?\?sig=/,
    );

    // The asset was recorded + stored in S3.
    const assets = await db.select().from(fileAsset).where(eq(fileAsset.uploadedFileId, fileId));
    expect(assets).toHaveLength(1);
    expect(assets[0]!.mimeType).toBe("image/png");
    await expect(s3Storage().get(assets[0]!.storageKey)).resolves.toBeDefined();

    // The embedder saw the alt text but NOT the signed URL.
    const withAlt = embedded.find((t) => t.includes("the reset button"));
    expect(withAlt).toBeTruthy();
    expect(embedded.some((t) => t.includes("/api/assets/"))).toBe(false);

    // Deleting the file removes the asset row (cascade) and its S3 object.
    const assetKey = assets[0]!.storageKey;
    await deleteUploadedFile(fileId);
    const after = await db.select().from(fileAsset).where(eq(fileAsset.uploadedFileId, fileId));
    expect(after).toHaveLength(0);
    await expect(s3Storage().get(assetKey)).rejects.toThrow();
  });
});
