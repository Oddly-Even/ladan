/**
 * plan() diff engine against a real DB: create detection on an empty DB, no-op
 * pairing for already-present rows (incl. models, which key on the resolved
 * provider natural key), prune scoping, and spec-side validation errors.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { authzFromActor } from "@/lib/auth/authz-context";
import { plan } from "@/lib/config-engine/plan";
import { closeQueueConnections } from "@/lib/queue/queues";
import "@/mcp-templates";

const admin = authzFromActor({ kind: "operator", userId: "u1", role: "admin" });
const DIM = 1536;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, api_key, api_key_collection, collection, collection_embedding_model, crawl_source, data_source, embedding_model, embedding_cache, completion_model, rerank_model, transcription_model, provider_credential RESTART IDENTITY CASCADE`,
  );
});

const actionFor = (p: Awaited<ReturnType<typeof plan>>, type: string, key: string) =>
  p.actions.find((a) => a.type === type && a.key === key);

describe("plan()", () => {
  it("reports every resource as create on an empty DB", async () => {
    const p = await plan(admin, {
      version: 1,
      providerCredentials: [
        { kind: "openai", label: "main", apiKeyRef: { from: "env", var: "X" } },
      ],
      embeddingModels: [
        {
          provider: { kind: "openai", label: "main" },
          name: "small",
          modelName: "text-embedding-3-small",
          dim: DIM,
        },
      ],
    });
    expect(p.errors).toEqual([]);
    expect(actionFor(p, "providerCredentials", "openai main")?.action).toBe("create");
    expect(actionFor(p, "embeddingModels", "openai main text-embedding-3-small")?.action).toBe(
      "create",
    );
    expect(p.summary.create).toBe(2);
    expect(p.summary.delete).toBe(0);
  });

  it("pairs already-present rows as no-op (incl. provider-keyed models)", async () => {
    const cred = await createProviderCredential({ kind: "openai", label: "main", apiKey: "sk-x" });
    await createEmbeddingModel({
      name: "small",
      providerCredentialId: cred.id,
      modelName: "text-embedding-3-small",
      dim: DIM,
    });

    const p = await plan(admin, {
      version: 1,
      providerCredentials: [{ kind: "openai", label: "main", baseUrl: null }],
      embeddingModels: [
        {
          provider: { kind: "openai", label: "main" },
          name: "small",
          modelName: "text-embedding-3-small",
          dim: DIM,
          chunkSize: 512,
          chunkOverlap: 64,
          passagePrefix: "",
          queryPrefix: "",
        },
      ],
    });
    expect(p.errors).toEqual([]);
    expect(actionFor(p, "providerCredentials", "openai main")?.action).toBe("no-op");
    expect(actionFor(p, "embeddingModels", "openai main text-embedding-3-small")?.action).toBe(
      "no-op",
    );
    expect(p.summary.create).toBe(0);
  });

  it("plans a changed api-key value as an in-place rotation update", async () => {
    await createProviderCredential({ kind: "openai", label: "main", apiKey: "sk-aaaa" });

    process.env.NEW_KEY = "sk-bbbb";
    try {
      const p = await plan(admin, {
        version: 1,
        providerCredentials: [
          { kind: "openai", label: "main", apiKeyRef: { from: "env", var: "NEW_KEY" } },
        ],
      });
      expect(p.errors).toEqual([]);
      const action = actionFor(p, "providerCredentials", "openai main");
      expect(action?.action).toBe("update");
      expect(action?.changedFields).toContain("apiKey");
    } finally {
      delete process.env.NEW_KEY;
    }
  });

  it("treats a renamed ref holding the same key as a no-op", async () => {
    await createProviderCredential({ kind: "openai", label: "main", apiKey: "sk-aaaa" });

    process.env.RENAMED_KEY = "sk-aaaa";
    try {
      const p = await plan(admin, {
        version: 1,
        providerCredentials: [
          { kind: "openai", label: "main", apiKeyRef: { from: "env", var: "RENAMED_KEY" } },
        ],
      });
      expect(p.errors).toEqual([]);
      expect(actionFor(p, "providerCredentials", "openai main")?.action).toBe("no-op");
    } finally {
      delete process.env.RENAMED_KEY;
    }
  });

  it("prunes rows absent from the spec only for managed.prune types", async () => {
    await createProviderCredential({ kind: "openai", label: "main", apiKey: "sk-x" });

    const additive = await plan(admin, { version: 1 });
    expect(additive.summary.delete).toBe(0);

    const pruning = await plan(admin, {
      version: 1,
      managed: { prune: ["providerCredentials"] },
    });
    expect(actionFor(pruning, "providerCredentials", "openai main")?.action).toBe("delete");
    expect(actionFor(pruning, "providerCredentials", "openai main")?.prune).toBe(true);
  });

  it("flags duplicate spec keys as errors", async () => {
    const p = await plan(admin, {
      version: 1,
      providerCredentials: [
        { kind: "openai", label: "dup", apiKeyRef: { from: "env", var: "A" } },
        { kind: "openai", label: "dup", apiKeyRef: { from: "env", var: "B" } },
      ],
    });
    expect(p.errors.some((e) => e.includes("duplicate"))).toBe(true);
  });
});
