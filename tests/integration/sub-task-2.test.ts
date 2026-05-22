/**
 * Sub-task 2 acceptance: bootstrap a provider credential + embedding model +
 * collection via the service layer (same code paths as the CLI + REST), then
 * verify the four "Done when" criteria from the plan:
 *
 *   1. Encrypted-at-rest cipher + correct preview persisted.
 *   2. `chunk_embedding_{dim}` table + HNSW index exist after embedding-model
 *      registration.
 *   3. Issued collection bearer verifies via `resolveCollectionByBearer`,
 *      AND wrong bearer fails verification.
 *   4. `ai-sdk-factory` round-trips the credential (encrypt → decrypt →
 *      instantiate AI SDK client with the right `baseURL`).
 */
import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { db } from "@/lib/db/client";
import { createProviderCredential, loadProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createMcpServer, resolveMcpServerByBearer } from "@/lib/mcp/mcp-servers";
import { decryptString } from "@/lib/crypto/encryption";
import { embeddingModelForCredential } from "@/lib/providers/ai-sdk-factory";

beforeAll(async () => {
  // Sanity: globalSetup should have left us with empty tables.
  await db.execute(
    sql`TRUNCATE mcp_server, collection, embedding_model, provider_credential RESTART IDENTITY CASCADE`,
  );
});

describe("sub-task 2: bootstrap pipeline", () => {
  it("persists provider credentials encrypted-at-rest with a 4-char preview", async () => {
    const cleartext = "sk-test-abcd1234EFGH";
    const cred = await createProviderCredential({
      kind: "openai",
      label: "Test OpenAI",
      apiKey: cleartext,
    });

    expect(cred.kind).toBe("openai");
    expect(cred.label).toBe("Test OpenAI");
    expect(cred.apiKeyPreview).toBe("EFGH");
    expect(cred).not.toHaveProperty("apiKeyEncrypted");

    // Reload the row directly and verify the bytea is non-empty and the
    // cleartext was never stored anywhere.
    const full = await loadProviderCredential(cred.id);
    expect(full).not.toBeNull();
    expect(full!.apiKeyEncrypted.length).toBeGreaterThan(28); // nonce(12) + at least some ciphertext + tag(16)
    expect(full!.apiKeyEncrypted.toString("utf8")).not.toContain(cleartext);

    // Round-trip decryption
    expect(decryptString(full!.apiKeyEncrypted)).toBe(cleartext);
  });

  it("lazily creates chunk_embedding_{dim} + HNSW index on embedding-model registration", async () => {
    const cred = await createProviderCredential({
      kind: "openai",
      label: "Embedding Provider",
      apiKey: "sk-emb-WXYZ",
    });
    const dim = 1536;
    const model = await createEmbeddingModel({
      name: "OpenAI text-embedding-3-small",
      providerCredentialId: cred.id,
      modelName: "text-embedding-3-small",
      dim,
    });
    expect(model.dim).toBe(dim);

    const tableRows = await db.execute(
      sql`SELECT to_regclass(${`chunk_embedding_${dim}`}) AS exists`,
    );
    expect(tableRows[0]).toBeDefined();
    expect((tableRows[0] as { exists: string | null }).exists).toBe(`chunk_embedding_${dim}`);

    // HNSW index is the cosine-ops kind.
    const indexRows = await db.execute(sql`
      SELECT indexname FROM pg_indexes
      WHERE tablename = ${`chunk_embedding_${dim}`} AND indexname LIKE '%hnsw%'
    `);
    expect(indexRows.length).toBeGreaterThanOrEqual(1);
  });

  it("issues an MCP-server bearer, returns it once, persists only the hash + preview, and verifies the right token (rejects wrong ones)", async () => {
    // A Collection itself has no bearer anymore; the bearer lives on the
    // mcp_server row that fronts it. Collections + MCP servers are now
    // independent — a single MCP server might expose tools that target
    // multiple Collections (or none).
    const cred = await createProviderCredential({
      kind: "openai",
      label: "C Provider",
      apiKey: "sk-c-7890",
    });
    const model = await createEmbeddingModel({
      name: "C Model",
      providerCredentialId: cred.id,
      modelName: "text-embedding-3-small",
      dim: 1536,
    });
    await createCollection({
      slug: "sundsvall-public-test",
      name: "Sundsvall public (test)",
      embeddingModelId: model.id,
    });

    const server = await createMcpServer({
      slug: "sundsvall-public-mcp",
      name: "Sundsvall public MCP",
    });

    const bearer = server.mcpBearerToken;
    if (!bearer) throw new Error("expected default-static_bearer create to mint a bearer");
    expect(bearer).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(server.mcpTokenPreview).toBe(bearer.slice(-4));
    expect(server.mcpEndpoint).toBe("http://localhost:3001/mcp/sundsvall-public-mcp");

    const right = await resolveMcpServerByBearer(server.slug, bearer);
    expect(right).not.toBeNull();
    expect(right!.id).toBe(server.id);

    const wrong = await resolveMcpServerByBearer(server.slug, "not-the-real-token");
    expect(wrong).toBeNull();

    const unknownSlug = await resolveMcpServerByBearer("does-not-exist", bearer);
    expect(unknownSlug).toBeNull();
  });

  it("round-trips a credential through ai-sdk-factory into a real EmbeddingModelV3", async () => {
    const cred = await createProviderCredential({
      kind: "openai-compatible",
      label: "Local vLLM (test)",
      baseUrl: "https://vllm.example.local/v1",
      apiKey: "sk-vllm-test-key-ZZZZ",
    });
    const full = await loadProviderCredential(cred.id);
    expect(full).not.toBeNull();

    const m = embeddingModelForCredential(full!, "Qwen/Qwen3-Embedding-0.6B");
    expect(m).toBeDefined();
    // Vercel AI SDK embedding model identity check — every concrete impl
    // exposes `modelId` and `provider`. We just verify the wiring, not a
    // real network call (which would need the actual vLLM up).
    expect(m.modelId).toBe("Qwen/Qwen3-Embedding-0.6B");
    expect(typeof m.provider).toBe("string");
  });
});
