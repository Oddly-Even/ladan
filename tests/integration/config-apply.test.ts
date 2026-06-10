/**
 * apply() end-to-end against a real DB: idempotency (re-apply ⇒ all no-op), the
 * original "knowledge server over two collections in one call" scenario, the
 * secret no-rotate invariant, the prune confirmation gate, and the model
 * default-flip pass.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { authzFromActor } from "@/lib/auth/authz-context";
import { apply, plan, PruneNotConfirmedError } from "@/lib/config-engine";
import { listApiKeysCommand } from "@/lib/commands/api-keys";
import { listMcpServers } from "@/lib/mcp/mcp-servers";
import { listEmbeddingModels } from "@/lib/providers/embedding-models";
import { closeQueueConnections } from "@/lib/queue/queues";
import "@/mcp-templates";

const admin = authzFromActor({ kind: "operator", userId: "u1", role: "admin" });
const DIM = 1536;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, api_key, api_key_collection, collection, collection_embedding_model, crawl_source, data_source, source_document, embedding_model, embedding_cache, completion_model, rerank_model, transcription_model, provider_credential RESTART IDENTITY CASCADE`,
  );
});

const baseModels = {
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
    },
  ],
};

describe("apply()", () => {
  it("is idempotent: a re-applied spec plans to all no-op", async () => {
    const spec = {
      version: 1 as const,
      ...baseModels,
      collections: [{ slug: "docs", name: "Docs" }],
      mcpServers: [
        {
          kind: "template" as const,
          slug: "kb",
          name: "KB",
          templateId: "knowledge",
          parameterValues: { collections: ["docs"] },
        },
      ],
    };

    const first = await apply(admin, spec);
    expect(first.applied).toBe(true);

    const replan = await plan(admin, spec);
    expect(replan.errors).toEqual([]);
    expect(replan.summary.create).toBe(0);
    expect(replan.summary.update).toBe(0);
    expect(replan.summary.delete).toBe(0);
  });

  it("provisions a knowledge server over two collections in one apply (original case)", async () => {
    const spec = {
      version: 1 as const,
      ...baseModels,
      collections: [
        { slug: "hudiksvall", name: "Hudiksvall" },
        { slug: "nordanstig", name: "Nordanstig" },
      ],
      mcpServers: [
        {
          kind: "template" as const,
          slug: "ks",
          name: "Knowledge",
          templateId: "knowledge",
          parameterValues: { collections: ["hudiksvall", "nordanstig"] },
        },
      ],
    };

    await apply(admin, spec);

    const servers = await listMcpServers();
    const ks = servers.find((s) => s.slug === "ks");
    expect(ks?.templateId).toBe("knowledge");
    expect(ks?.parameterValues?.collections).toEqual(["hudiksvall", "nordanstig"]);
  });

  it("never rotates secrets on re-apply, and surfaces new api-key tokens once", async () => {
    const spec = {
      version: 1 as const,
      ...baseModels,
      apiKeys: [{ name: "ci" }],
    };

    const first = await apply(admin, spec);
    expect(first.newSecrets.find((s) => s.key === "ci")?.secret.length).toBeGreaterThan(20);

    const before = await secretFingerprints();
    const second = await apply(admin, spec);
    const after = await secretFingerprints();

    expect(second.newSecrets).toEqual([]); // nothing minted on a no-op re-apply
    expect(after).toEqual(before); // token hash + provider ciphertext unchanged
  });

  it("requires prune confirmation before destroying absent rows", async () => {
    await apply(admin, { version: 1 as const, ...baseModels });

    const emptyWithPrune = {
      version: 1 as const,
      managed: { prune: ["providerCredentials", "embeddingModels"] as const },
    };

    await expect(apply(admin, emptyWithPrune)).rejects.toBeInstanceOf(PruneNotConfirmedError);

    const result = await apply(admin, emptyWithPrune, { allowPrune: true });
    expect(result.applied).toBe(true);
    expect(await listEmbeddingModels()).toHaveLength(0);
  });

  it("applies the model default-flip pass", async () => {
    await apply(admin, {
      version: 1 as const,
      providerCredentials: baseModels.providerCredentials,
      embeddingModels: [
        {
          provider: { kind: "openai" as const, label: "main" },
          name: "a",
          modelName: "m-a",
          dim: DIM,
        },
        {
          provider: { kind: "openai" as const, label: "main" },
          name: "b",
          modelName: "m-b",
          dim: DIM,
          default: true,
        },
      ],
    });

    const models = await listEmbeddingModels();
    expect(models.find((m) => m.modelName === "m-b")?.isDefault).toBe(true);
    expect(models.find((m) => m.modelName === "m-a")?.isDefault).toBe(false);
  });

  it("changes a server's auth mode in place (no delete + recreate)", async () => {
    const base = {
      version: 1 as const,
      ...baseModels,
      collections: [{ slug: "docs", name: "Docs" }],
    };
    await apply(admin, {
      ...base,
      mcpServers: [
        {
          kind: "template" as const,
          slug: "authflip",
          name: "AuthFlip",
          templateId: "knowledge",
          parameterValues: { collections: ["docs"] },
          auth: { mode: "api_key" as const },
        },
      ],
    });
    const before = (await listMcpServers()).find((s) => s.slug === "authflip");
    expect(before?.authMode).toBe("api_key");

    const res = await apply(admin, {
      ...base,
      mcpServers: [
        {
          kind: "template" as const,
          slug: "authflip",
          name: "AuthFlip",
          templateId: "knowledge",
          parameterValues: { collections: ["docs"] },
          auth: { mode: "none" as const },
        },
      ],
    });
    const after = (await listMcpServers()).find((s) => s.slug === "authflip");
    expect(after?.authMode).toBe("none");
    expect(after?.id).toBe(before?.id); // same row — updated, not recreated
    expect(res.plan.summary.update).toBeGreaterThanOrEqual(1);
  });

  it("updates a template server's parameterValues in place (connect more collections)", async () => {
    const base = {
      version: 1 as const,
      ...baseModels,
      collections: [
        { slug: "a", name: "A" },
        { slug: "b", name: "B" },
      ],
    };
    await apply(admin, {
      ...base,
      mcpServers: [
        {
          kind: "template" as const,
          slug: "kb",
          name: "KB",
          templateId: "knowledge",
          parameterValues: { collections: ["a"] },
        },
      ],
    });
    const before = (await listMcpServers()).find((s) => s.slug === "kb");
    expect(before?.parameterValues?.collections).toEqual(["a"]);

    const withBoth = {
      ...base,
      mcpServers: [
        {
          kind: "template" as const,
          slug: "kb",
          name: "KB",
          templateId: "knowledge",
          parameterValues: { collections: ["a", "b"] },
        },
      ],
    };
    const res = await apply(admin, withBoth);
    const after = (await listMcpServers()).find((s) => s.slug === "kb");
    expect(after?.parameterValues?.collections).toEqual(["a", "b"]);
    expect(after?.id).toBe(before?.id); // updated in place, not recreated
    expect(res.plan.summary.update).toBeGreaterThanOrEqual(1);

    const replan = await plan(admin, withBoth); // idempotent
    expect(replan.summary.update).toBe(0);
  });

  it("swaps a server's template in place (knowledge → open-eplatform)", async () => {
    const base = {
      version: 1 as const,
      ...baseModels,
      collections: [{ slug: "es", name: "ES" }],
    };
    await apply(admin, {
      ...base,
      mcpServers: [
        {
          kind: "template" as const,
          slug: "muni",
          name: "Muni",
          templateId: "knowledge",
          parameterValues: { collections: ["es"] },
        },
      ],
    });
    const before = (await listMcpServers()).find((s) => s.slug === "muni");
    expect(before?.templateId).toBe("knowledge");

    const res = await apply(admin, {
      ...base,
      mcpServers: [
        {
          kind: "template" as const,
          slug: "muni",
          name: "Muni",
          templateId: "open-eplatform",
          parameterValues: { collection: "es", municipalityName: "Muni" },
        },
      ],
    });
    const after = (await listMcpServers()).find((s) => s.slug === "muni");
    expect(after?.templateId).toBe("open-eplatform"); // swapped, not silently ignored
    expect(after?.parameterValues?.collection).toBe("es");
    expect(after?.id).toBe(before?.id); // in place — same row, not recreated
    expect(res.plan.summary.update).toBeGreaterThanOrEqual(1);
  });

  it("keeps an api-key's collection ceiling across a server template swap (in place)", async () => {
    const base = {
      version: 1 as const,
      ...baseModels,
      collections: [{ slug: "es", name: "ES" }],
    };
    const apiKeys = [{ name: "k", surfaces: ["mcp" as const], collections: ["es"] }];
    await apply(admin, {
      ...base,
      mcpServers: [
        {
          kind: "template" as const,
          slug: "muni",
          name: "Muni",
          templateId: "knowledge",
          parameterValues: { collections: ["es"] },
          auth: { mode: "none" as const },
        },
      ],
      apiKeys,
    });
    const before = (await listMcpServers()).find((s) => s.slug === "muni");
    const keyBefore = (await listApiKeysCommand(admin)).find((k) => k.name === "k");
    expect(keyBefore?.surfaces).toEqual(["mcp"]);
    expect(keyBefore?.collectionIds).toHaveLength(1);

    await apply(admin, {
      ...base,
      mcpServers: [
        {
          kind: "template" as const,
          slug: "muni",
          name: "Muni",
          templateId: "open-eplatform",
          parameterValues: { collection: "es", municipalityName: "M" },
          auth: { mode: "none" as const },
        },
      ],
      apiKeys,
    });
    const after = (await listMcpServers()).find((s) => s.slug === "muni");
    expect(after?.id).toBe(before?.id); // not recreated
    expect(after?.templateId).toBe("open-eplatform");
    const keyAfter = (await listApiKeysCommand(admin)).find((k) => k.name === "k");
    expect(keyAfter?.id).toBe(keyBefore?.id); // same grant — not re-minted
    expect(keyAfter?.collectionIds).toEqual(keyBefore?.collectionIds); // ceiling survived the swap
  });

  it("runOnCreate enqueues a crawl on create, but not on re-apply", async () => {
    const spec = {
      version: 1 as const,
      ...baseModels,
      collections: [{ slug: "rc", name: "RC" }],
      crawlSources: [
        {
          url: "https://run-on-create.example",
          crawlType: "crawl" as const,
          collections: ["rc"],
          runOnCreate: true,
        },
      ],
    };

    await apply(admin, spec);
    expect(await runCount()).toBe(1);

    // Re-apply: the source already exists → no create → no new run.
    await apply(admin, spec);
    expect(await runCount()).toBe(1);
  });
});

async function runCount(): Promise<number> {
  const rows = (await db.execute(
    sql`SELECT count(*)::int AS c FROM crawl_run`,
  )) as unknown as Array<{ c: number }>;
  return rows[0]?.c ?? 0;
}

/** Token hash + provider ciphertext, to prove apply never rotates them. */
async function secretFingerprints(): Promise<{ tokenHashes: string[]; providerCiphers: string[] }> {
  const keys = await db.execute(sql`SELECT token_hash FROM api_key ORDER BY token_hash`);
  const creds = await db.execute(
    sql`SELECT encode(api_key_encrypted, 'hex') AS c FROM provider_credential ORDER BY c`,
  );
  return {
    tokenHashes: (keys as unknown as Array<{ token_hash: string }>).map((r) => r.token_hash),
    providerCiphers: (creds as unknown as Array<{ c: string }>).map((r) => r.c),
  };
}
