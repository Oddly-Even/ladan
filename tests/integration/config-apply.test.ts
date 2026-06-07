/**
 * apply() end-to-end against a real DB: idempotency (re-apply ⇒ all no-op), the
 * original "knowledge server over two collections in one call" scenario, the
 * secret no-rotate invariant, document-level removal, and the model default-flip
 * pass.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { authzFromActor } from "@/lib/auth/authz-context";
import { apiKeyHasAccessToMcp } from "@/lib/auth/api-keys";
import { apply, exportSpec, plan } from "@/lib/config-engine";
import { listApiKeysCommand } from "@/lib/commands/api-keys";
import { listMcpServers, resolveMcpServerForRequest } from "@/lib/mcp/mcp-servers";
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
    sql`TRUNCATE mcp_server, api_key, api_key_mcp_server, collection, collection_embedding_model, crawl_source, data_source, source_document, embedding_model, embedding_cache, completion_model, rerank_model, transcription_model, provider_credential RESTART IDENTITY CASCADE`,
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
      apiKeys: [{ name: "ci", scopeKind: "all" as const, apiAccess: true }],
    };

    const first = await apply(admin, spec);
    expect(first.newSecrets.find((s) => s.key === "ci")?.secret.length).toBeGreaterThan(20);

    const before = await secretFingerprints();
    const second = await apply(admin, spec);
    const after = await secretFingerprints();

    expect(second.newSecrets).toEqual([]); // nothing minted on a no-op re-apply
    expect(after).toEqual(before); // token hash + provider ciphertext unchanged
  });

  it("removes absent entries from the active document while preserving anchors", async () => {
    await apply(admin, { version: 1 as const, ...baseModels });

    const result = await apply(admin, { version: 1 as const });
    expect(result.applied).toBe(true);
    expect(result.plan.summary.delete).toBeGreaterThanOrEqual(2);
    expect((await exportSpec(admin)).embeddingModels).toEqual([]);
    // The list is document-driven: a model absent from the active document is no
    // longer surfaced...
    expect(await listEmbeddingModels()).toHaveLength(0);
    // ...but its anchor row is preserved (removal is absence from the document,
    // not a relational delete).
    const anchors = await db.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM embedding_model`,
    );
    expect(anchors[0]!.n).toBe(1);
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
    await apply(admin, {
      version: 1 as const,
      mcpServers: [
        {
          kind: "freeform" as const,
          slug: "authflip",
          name: "AuthFlip",
          auth: { mode: "api_key" as const },
        },
      ],
    });
    const before = (await listMcpServers()).find((s) => s.slug === "authflip");
    expect(before?.authMode).toBe("api_key");

    const res = await apply(admin, {
      version: 1 as const,
      mcpServers: [
        {
          kind: "freeform" as const,
          slug: "authflip",
          name: "AuthFlip",
          auth: { mode: "none" as const },
        },
      ],
    });
    const after = (await listMcpServers()).find((s) => s.slug === "authflip");
    expect(after?.id).toBe(before?.id); // same row — updated, not recreated
    const exported = await exportSpec(admin);
    const configured = exported.mcpServers.find((s) => s.slug === "authflip");
    expect(configured?.auth).toEqual({ mode: "none" });
    const runtime = await resolveMcpServerForRequest("authflip", new Request("http://test"));
    expect(runtime.ok).toBe(true);
    expect(runtime.ok ? runtime.authMode : null).toBe("none");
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
    expect(after?.id).toBe(before?.id); // updated in place, not recreated
    const exported = await exportSpec(admin);
    const kb = exported.mcpServers.find((s) => s.slug === "kb");
    expect(kb?.kind).toBe("template");
    expect(kb?.kind === "template" ? kb.parameterValues.collections : null).toEqual(["a", "b"]);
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
    expect(after?.id).toBe(before?.id); // in place — same row, not recreated
    const exported = await exportSpec(admin);
    const muni = exported.mcpServers.find((s) => s.slug === "muni");
    expect(muni?.kind).toBe("template");
    expect(muni?.kind === "template" ? muni.templateId : null).toBe("open-eplatform");
    expect(muni?.kind === "template" ? muni.parameterValues.collection : null).toBe("es");
    expect(res.plan.summary.update).toBeGreaterThanOrEqual(1);
  });

  it("keeps a server's api-key scope across a template swap (in place)", async () => {
    const base = {
      version: 1 as const,
      ...baseModels,
      collections: [{ slug: "es", name: "ES" }],
    };
    const apiKeys = [
      { name: "k", scopeKind: "restricted" as const, mcpServers: ["muni"], apiAccess: false },
    ];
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
    expect(keyBefore?.mcpServerIds).toEqual([before!.id]);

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
    const exported = await exportSpec(admin);
    const muni = exported.mcpServers.find((s) => s.slug === "muni");
    expect(muni?.kind === "template" ? muni.templateId : null).toBe("open-eplatform");
    const keyAfter = (await listApiKeysCommand(admin)).find((k) => k.name === "k");
    expect(keyAfter?.mcpServerIds).toEqual([after!.id]); // scope survived the swap
    expect(await apiKeyHasAccessToMcp(keyAfter!.id, after!.id)).toBe(true);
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
