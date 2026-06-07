/**
 * plan() diffs a candidate document against the active config document and
 * reports doc-level creates/updates/deletes plus spec-side validation errors.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { authzFromActor } from "@/lib/auth/authz-context";
import { apply, plan } from "@/lib/config-engine";
import { closeQueueConnections } from "@/lib/queue/queues";
import "@/mcp-templates";

const admin = authzFromActor({ kind: "operator", userId: "u1", role: "admin" });
const DIM = 1536;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE config_version, mcp_server, api_key, api_key_mcp_server, collection, collection_embedding_model, crawl_source, data_source, embedding_model, embedding_cache, completion_model, rerank_model, transcription_model, provider_credential RESTART IDENTITY CASCADE`,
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

  it("pairs entries from the active document as no-op", async () => {
    const spec = {
      version: 1,
      providerCredentials: [
        {
          kind: "openai",
          label: "main",
          baseUrl: null,
          apiKeyRef: { from: "literal", value: "sk-x" },
        },
      ],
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
    };
    await apply(admin, spec);

    const p = await plan(admin, spec);
    expect(p.errors).toEqual([]);
    expect(actionFor(p, "providerCredentials", "openai main")?.action).toBe("no-op");
    expect(actionFor(p, "embeddingModels", "openai main text-embedding-3-small")?.action).toBe(
      "no-op",
    );
    expect(p.summary.create).toBe(0);
  });

  it("reports a changed secret ref placeholder as a document update", async () => {
    await apply(admin, {
      version: 1,
      providerCredentials: [
        { kind: "openai", label: "main", apiKeyRef: { from: "literal", value: "sk-a" } },
      ],
    });

    const p = await plan(admin, {
      version: 1,
      providerCredentials: [
        { kind: "openai", label: "main", apiKeyRef: { from: "env", var: "NEW_KEY" } },
      ],
    });
    expect(p.errors).toEqual([]);
    expect(actionFor(p, "providerCredentials", "openai main")?.action).toBe("update");
  });

  it("reports entries absent from the candidate document as deletes", async () => {
    await apply(admin, {
      version: 1,
      providerCredentials: [
        { kind: "openai", label: "main", apiKeyRef: { from: "literal", value: "sk-x" } },
      ],
    });

    const p = await plan(admin, { version: 1 });
    expect(actionFor(p, "providerCredentials", "openai main")?.action).toBe("delete");
    expect(p.summary.delete).toBe(1);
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
