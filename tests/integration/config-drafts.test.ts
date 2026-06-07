/**
 * The versioned-document workflow end-to-end against a real DB: a draft may be
 * saved while plan-invalid (and surfaces how it's invalid), only a valid draft
 * promotes, promotion converges the tables and leaves exactly one active
 * version, and a completion endpoint round-trips through export → plan as no-op.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { collection, configVersion, embeddingModel } from "@/lib/db/schema";
import { authzFromActor } from "@/lib/auth/authz-context";
import { exportSpec, plan, InvalidPlanError } from "@/lib/config-engine";
import { invalidateActiveConfigRegistry } from "@/lib/config-engine/active-registry";
import { getActive } from "@/lib/config-engine/versions/store";
import type { LadanConfigSpec } from "@/lib/config-engine/spec";
import { updateMcpServerInSpec } from "@/lib/config-engine/transforms";
import { writeBackCollectionModel } from "@/lib/migrate/config-writeback";
import { listMcpServers } from "@/lib/mcp/mcp-servers";
import {
  configDriftCommand,
  createDraftCommand,
  getOrCreateWorkingDraftCommand,
  getWorkingDraftCommand,
  initActiveConfigCommand,
  promoteDraftCommand,
  stageWorkingDraftCommand,
  updateDraftCommand,
  validateDraftCommand,
} from "@/lib/commands/config-versions";
import { listCompletionEndpoints } from "@/lib/completion-endpoints/store";
import { closeQueueConnections } from "@/lib/queue/queues";
import "@/mcp-templates";

const admin = authzFromActor({ kind: "operator", userId: "u1", role: "admin" });
const DIM = 1536;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE config_version, completion_endpoint, completion_endpoint_server, mcp_server, api_key, api_key_mcp_server, collection, collection_embedding_model, crawl_source, data_source, source_document, embedding_model, embedding_cache, completion_model, rerank_model, transcription_model, provider_credential RESTART IDENTITY CASCADE`,
  );
});

const validSpec = (): LadanConfigSpec =>
  ({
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
      },
    ],
    completionModels: [
      { provider: { kind: "openai", label: "main" }, name: "chat", modelName: "gpt-4o-mini" },
    ],
    collections: [{ slug: "docs", name: "Docs" }],
    mcpServers: [
      {
        kind: "template",
        slug: "kb",
        name: "KB",
        templateId: "knowledge",
        parameterValues: { collections: ["docs"] },
      },
    ],
    completionEndpoints: [
      {
        slug: "support",
        name: "Support",
        completionModel: { provider: { kind: "openai", label: "main" }, modelName: "gpt-4o-mini" },
        servers: ["kb"],
      },
    ],
  }) as unknown as LadanConfigSpec;

async function activeCount(): Promise<number> {
  const rows = await db
    .select()
    .from(configVersion)
    .where(sql`status = 'active'`);
  return rows.length;
}

describe("config drafts + promote", () => {
  it("saves a plan-invalid draft and reports how it is invalid", async () => {
    const draft = await createDraftCommand(admin, { label: "wip" });
    const badSpec = {
      version: 1,
      collections: [
        {
          slug: "bogus",
          name: "Bogus",
          embeddingModel: { provider: { kind: "openai", label: "missing" }, modelName: "nope" },
        },
      ],
    } as unknown as LadanConfigSpec;

    const { validation } = await updateDraftCommand(admin, draft.id, badSpec);
    expect(validation.ok).toBe(false);
    expect(validation.issues.some((i) => i.kind === "reference")).toBe(true);

    // The draft persists despite being invalid (resolve iteratively).
    const validate = await validateDraftCommand(admin, draft.id);
    expect(validate.issues.some((i) => i.severity === "error")).toBe(true);
  });

  it("reports structural issues with field paths and missing secret refs", async () => {
    const draft = await createDraftCommand(admin, {});
    // Missing required `dim` on the embedding model = structural error with path;
    // provider has no apiKeyRef = secret warning on the create.
    const { validation } = await updateDraftCommand(admin, draft.id, {
      version: 1,
      providerCredentials: [{ kind: "openai", label: "main" }],
      embeddingModels: [{ provider: { kind: "openai", label: "main" }, name: "e", modelName: "m" }],
    });
    expect(validation.ok).toBe(false);
    expect(validation.issues.some((i) => i.kind === "structural" && i.path.includes("dim"))).toBe(
      true,
    );
  });

  it("warns about a missing secret ref on a draft, blocks it at promote", async () => {
    const draft = await createDraftCommand(admin, {});
    const { validation } = await updateDraftCommand(admin, draft.id, {
      version: 1,
      providerCredentials: [{ kind: "openai", label: "main" }],
    } as unknown as LadanConfigSpec);
    expect(validation.issues.some((i) => i.kind === "secret" && i.severity === "warning")).toBe(
      true,
    );
    await expect(promoteDraftCommand(admin, draft.id)).rejects.toBeInstanceOf(InvalidPlanError);
    expect(await activeCount()).toBe(0);
  });

  it("refuses to promote an invalid draft (invalid can't go active)", async () => {
    const draft = await createDraftCommand(admin, {});
    await updateDraftCommand(admin, draft.id, {
      version: 1,
      apiKeys: [{ name: "k", scopeKind: "restricted", mcpServers: ["ghost"], apiAccess: true }],
    } as unknown as LadanConfigSpec);

    await expect(promoteDraftCommand(admin, draft.id)).rejects.toBeInstanceOf(InvalidPlanError);
    expect(await activeCount()).toBe(0);
  });

  it("promotes a valid draft: converges tables, exactly one active version", async () => {
    const draft = await createDraftCommand(admin, { label: "v1" });
    const { validation } = await updateDraftCommand(admin, draft.id, validSpec());
    expect(validation.ok).toBe(true);

    const { version, result } = await promoteDraftCommand(admin, draft.id);
    expect(result.applied).toBe(true);
    expect(version.status).toBe("active");
    expect(await activeCount()).toBe(1);

    // Tables converged: the completion endpoint exists with its attached server.
    const endpoints = await listCompletionEndpoints();
    expect(endpoints.map((e) => e.slug)).toContain("support");
    expect(endpoints.find((e) => e.slug === "support")!.serverIds).toHaveLength(1);
  });

  it("keeps exactly one active across successive promotes (prior superseded)", async () => {
    const first = await createDraftCommand(admin, { label: "first" });
    await updateDraftCommand(admin, first.id, validSpec());
    await promoteDraftCommand(admin, first.id);

    const second = await createDraftCommand(admin, { forkFromActive: true, label: "second" });
    await promoteDraftCommand(admin, second.id);

    expect(await activeCount()).toBe(1);
    const [firstRow] = await db
      .select()
      .from(configVersion)
      .where(sql`id = ${first.id}`);
    expect(firstRow!.status).toBe("superseded");
  });

  it("config health is clean after promote, and detects a missing runtime anchor", async () => {
    const draft = await createDraftCommand(admin, { label: "v1" });
    await updateDraftCommand(admin, draft.id, validSpec());
    await promoteDraftCommand(admin, draft.id);

    const clean = await configDriftCommand(admin);
    expect(clean.hasActive).toBe(true);
    expect(clean.drifted).toBe(false);

    // Cosmetic anchor drift is not authoritative anymore; missing anchors are.
    await db.delete(collection).where(eq(collection.slug, "docs"));
    invalidateActiveConfigRegistry();

    const drifted = await configDriftCommand(admin);
    expect(drifted.drifted).toBe(true);
    expect(drifted.issues.some((i) => i.kind === "anchor")).toBe(true);
  });

  it("migration cutover writes the new model back into the active document", async () => {
    const draft = await createDraftCommand(admin, {});
    await updateDraftCommand(admin, draft.id, {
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
        { provider: { kind: "openai", label: "main" }, name: "a", modelName: "model-a", dim: DIM },
        { provider: { kind: "openai", label: "main" }, name: "b", modelName: "model-b", dim: DIM },
      ],
      collections: [
        {
          slug: "docs",
          name: "Docs",
          embeddingModel: { provider: { kind: "openai", label: "main" }, modelName: "model-a" },
        },
      ],
    } as unknown as LadanConfigSpec);
    await promoteDraftCommand(admin, draft.id);

    const [coll] = await db.select().from(collection).where(eq(collection.slug, "docs"));
    const models = await db.select().from(embeddingModel);
    const modelB = models.find((m) => m.modelName === "model-b")!;

    // Simulate the cutover's effect on the live table (the real cutover flips
    // collection.embeddingModelId before write-back runs). The active document is
    // still the runtime source of truth until write-back supersedes it.
    await db
      .update(collection)
      .set({ embeddingModelId: modelB.id })
      .where(eq(collection.id, coll!.id));
    expect((await configDriftCommand(admin)).drifted).toBe(false);

    await writeBackCollectionModel(coll!.id, modelB.id);

    const active = await getActive();
    const spec = active!.spec as LadanConfigSpec;
    const docs = spec.collections.find((c) => c.slug === "docs")!;
    expect(docs.embeddingModel).not.toBe("default");
    expect((docs.embeddingModel as { modelName: string }).modelName).toBe("model-b");
    expect(await activeCount()).toBe(1);
    // Write-back updates the active document to the sanctioned cutover model.
    expect((await configDriftCommand(admin)).drifted).toBe(false);
  });

  it("mcp server description round-trips through the document", async () => {
    const draft = await createDraftCommand(admin, {});
    await updateDraftCommand(admin, draft.id, {
      version: 1,
      providerCredentials: [
        { kind: "openai", label: "main", apiKeyRef: { from: "literal", value: "sk-x" } },
      ],
      embeddingModels: [
        { provider: { kind: "openai", label: "main" }, name: "s", modelName: "m", dim: DIM },
      ],
      collections: [{ slug: "docs", name: "Docs" }],
      mcpServers: [
        {
          kind: "template",
          slug: "kb",
          name: "KB",
          description: "Docs knowledge base",
          templateId: "knowledge",
          parameterValues: { collections: ["docs"] },
        },
      ],
    } as unknown as LadanConfigSpec);
    await promoteDraftCommand(admin, draft.id);

    const exported = await exportSpec(admin);
    const kb = exported.mcpServers.find((s) => s.slug === "kb") as { description?: string };
    expect(kb.description).toBe("Docs knowledge base");
    // And re-planning the exported spec is a no-op (description doesn't churn).
    expect((await plan(admin, exported)).summary.update).toBe(0);
  });

  it("staging an mcp-server edit updates the working draft, not live (until promote)", async () => {
    const seed = await createDraftCommand(admin, {});
    await updateDraftCommand(admin, seed.id, validSpec());
    await promoteDraftCommand(admin, seed.id);

    const { validation } = await stageWorkingDraftCommand(admin, (spec) =>
      updateMcpServerInSpec(spec, "kb", { name: "KB renamed" }),
    );
    expect(validation.ok).toBe(true);

    // Live is unchanged (not promoted); the working draft holds the rename.
    const live = await listMcpServers();
    expect(live.find((s) => s.slug === "kb")!.name).toBe("KB");
    const draft = await getWorkingDraftCommand(admin);
    const draftSpec = draft!.spec as LadanConfigSpec;
    expect(draftSpec.mcpServers.find((s) => s.slug === "kb")!.name).toBe("KB renamed");

    // Promoting changes the active document; the anchor row is only a stable id.
    await promoteDraftCommand(admin, draft!.id);
    const active = await exportSpec(admin);
    expect(active.mcpServers.find((s) => s.slug === "kb")!.name).toBe("KB renamed");
  });

  it("getOrCreateWorkingDraft returns a single shared draft", async () => {
    const a = await getOrCreateWorkingDraftCommand(admin);
    expect(a.status).toBe("draft");
    const b = await getOrCreateWorkingDraftCommand(admin);
    expect(b.id).toBe(a.id); // same working draft, not a second one
  });

  it("seeds the initial active version from live state, idempotently", async () => {
    const first = await initActiveConfigCommand(admin);
    expect(first.status).toBe("active");
    expect(await activeCount()).toBe(1);
    // Second call is a no-op (returns the same active row).
    const second = await initActiveConfigCommand(admin);
    expect(second.id).toBe(first.id);
    expect(await activeCount()).toBe(1);
  });

  it("round-trips a completion endpoint through export → plan as no-op", async () => {
    const draft = await createDraftCommand(admin, {});
    await updateDraftCommand(admin, draft.id, validSpec());
    await promoteDraftCommand(admin, draft.id);

    const exported = await exportSpec(admin);
    expect(exported.completionEndpoints.map((e) => e.slug)).toContain("support");

    const p = await plan(admin, exported);
    expect(p.errors).toEqual([]);
    expect(p.summary.create).toBe(0);
    expect(p.summary.update).toBe(0);
    expect(p.summary.delete).toBe(0);
  });
});
