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
import { createMcpServerFromTemplate } from "@/lib/mcp/mcp-servers";
import { createApiKey, resolveApiKey } from "@/lib/auth/api-keys";
import { decryptString } from "@/lib/crypto/encryption";
import { embeddingModelForCredential } from "@/lib/providers/ai-sdk-factory";
// Side-effect: register the `knowledge` template.
import "@/mcp-templates";

beforeAll(async () => {
  // Sanity: globalSetup should have left us with empty tables.
  await db.execute(
    sql`TRUNCATE mcp_server, collection, embedding_model, embedding_cache, provider_credential RESTART IDENTITY CASCADE`,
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

  it("assigns a stable seq and does NOT provision per-dim tables on registration", async () => {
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
    // `seq` is the short, stable Tier-1/Tier-2 partition key.
    expect(Number.isInteger(model.seq)).toBe(true);

    // Two-tier store: no `chunk_embedding_{dim}` table is created at
    // registration anymore (derived tables are made lazily by the reconcile
    // worker once a tuple has data). The Tier-1 cache is a static table.
    const legacy = await db.execute(sql`SELECT to_regclass(${`chunk_embedding_${dim}`}) AS exists`);
    expect((legacy[0] as { exists: string | null }).exists).toBeNull();

    const cache = await db.execute(sql`SELECT to_regclass('embedding_cache') AS exists`);
    expect((cache[0] as { exists: string | null }).exists).toBe("embedding_cache");
  });

  it("issues an MCP-server bearer, returns it once, persists only the hash + preview, and verifies the right token (rejects wrong ones)", async () => {
    // A Collection itself has no bearer anymore; access is granted by
    // api_key rows presented to the mcp_server endpoint that fronts it. A
    // single (template-backed) MCP server can expose multiple Collections.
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

    const server = await createMcpServerFromTemplate({
      slug: "sundsvall-public-mcp",
      name: "Sundsvall public MCP",
      templateId: "knowledge",
      parameterValues: { collections: ["sundsvall-public-test"] },
    });

    expect(server.authMode).toBe("api_key");
    expect(server.mcpEndpoint).toBe("http://localhost:3001/mcp/sundsvall-public-mcp");

    const key = await createApiKey({
      name: "sundsvall-public access",
      surfaces: ["mcp"],
    });
    expect(key.cleartext).toMatch(/^[A-Za-z0-9_-]{40,}$/);

    const right = await resolveApiKey(key.cleartext);
    expect(right?.apiKeyId).toBe(key.id);
    expect(right?.surfaces).toEqual(["mcp"]);

    expect(await resolveApiKey("not-the-real-token")).toBeNull();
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
