/**
 * The active config document — not the projected relational columns — is the
 * runtime source of truth for model config. Proven two ways: (1) after promote,
 * a deliberately corrupted projected column on the anchor row is ignored and the
 * document value is what the runtime resolver returns; (2) with no active
 * version (pre-seed / a model created directly), the resolver falls back to the
 * row so behavior is unchanged until seeding runs.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { embeddingModel } from "@/lib/db/schema";
import { authzFromActor } from "@/lib/auth/authz-context";
import { apply } from "@/lib/config-engine";
import {
  resolveEmbeddingModelFromRegistry,
  resolveCollectionActiveEmbeddingModel,
} from "@/lib/config-engine/registry-lookups";
import { invalidateActiveConfigRegistry } from "@/lib/config-engine/active-registry";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel, listEmbeddingModels } from "@/lib/providers/embedding-models";
import { closeQueueConnections } from "@/lib/queue/queues";
import "@/mcp-templates";

const admin = authzFromActor({ kind: "operator", userId: "u1", role: "admin" });
const DIM = 8;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE config_version, mcp_server, collection, collection_embedding_model, crawl_source, data_source, source_document, embedding_model, embedding_cache, completion_model, rerank_model, transcription_model, provider_credential RESTART IDENTITY CASCADE`,
  );
  invalidateActiveConfigRegistry();
});

describe("registry is the runtime source of truth for model config", () => {
  it("resolves embedding-model config from the active document, ignoring stale projected columns", async () => {
    await apply(admin, {
      version: 1 as const,
      providerCredentials: [
        {
          kind: "openai" as const,
          label: "main",
          baseUrl: null,
          apiKeyRef: { from: "literal" as const, value: "sk-x" },
        },
      ],
      embeddingModels: [
        {
          provider: { kind: "openai" as const, label: "main" },
          name: "small",
          modelName: "text-embedding-3-small",
          dim: DIM,
          queryPrefix: "query: ",
          passagePrefix: "passage: ",
        },
      ],
    });

    const [row] = await listEmbeddingModels();
    expect(row).toBeDefined();

    // Corrupt the projected columns on the anchor row (NOT modelName/dim — those
    // are the natural key the registry pairs on). A stale projection must not
    // leak into runtime resolution.
    await db
      .update(embeddingModel)
      .set({ queryPrefix: "STALE-Q", passagePrefix: "STALE-P", name: "stale-name" })
      .where(eq(embeddingModel.id, row!.id));
    invalidateActiveConfigRegistry();

    const resolved = await resolveEmbeddingModelFromRegistry(row!.id);
    expect(resolved.queryPrefix).toBe("query: ");
    expect(resolved.passagePrefix).toBe("passage: ");
    expect(resolved.modelName).toBe("text-embedding-3-small");
  });

  it("resolves a collection's active embedding model via the row pin + the document", async () => {
    await apply(admin, {
      version: 1 as const,
      providerCredentials: [
        {
          kind: "openai" as const,
          label: "main",
          baseUrl: null,
          apiKeyRef: { from: "literal" as const, value: "sk-x" },
        },
      ],
      embeddingModels: [
        {
          provider: { kind: "openai" as const, label: "main" },
          name: "small",
          modelName: "text-embedding-3-small",
          dim: DIM,
          queryPrefix: "query: ",
        },
      ],
      collections: [{ slug: "docs", name: "Docs" }],
    });
    invalidateActiveConfigRegistry();

    const rows = await db.execute<{ id: string }>(
      sql`SELECT id::text AS id FROM collection WHERE slug = 'docs' LIMIT 1`,
    );
    const collectionId = rows[0]!.id;
    const resolved = await resolveCollectionActiveEmbeddingModel(collectionId);
    expect(resolved.modelName).toBe("text-embedding-3-small");
    expect(resolved.queryPrefix).toBe("query: ");
  });

  it("falls back to the row when there is no active config version (pre-seed / direct creation)", async () => {
    const cred = await createProviderCredential({
      kind: "openai",
      label: "main",
      baseUrl: null,
      apiKey: "sk-x",
    });
    const model = await createEmbeddingModel({
      name: "small",
      providerCredentialId: cred.id,
      modelName: "text-embedding-3-small",
      dim: DIM,
      queryPrefix: "row-query: ",
    });
    invalidateActiveConfigRegistry();

    const resolved = await resolveEmbeddingModelFromRegistry(model.id);
    expect(resolved.modelName).toBe("text-embedding-3-small");
    expect(resolved.queryPrefix).toBe("row-query: ");
  });
});
