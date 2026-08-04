/**
 * `applySpaceSetupCommand` — the one-click apply half of the space-setup
 * assistant. It composes the existing collection-create + catalog-install
 * commands, so:
 *
 *   1. The proposed space is created with its audience metadata + paired
 *      knowledge endpoint, and every chosen source lands IN that space.
 *   2. Each composed mutation produces its own audit row.
 *   3. A read-only actor is denied.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { auditLog, collection, crawlSource, dataSource, mcpServer } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { authzFromActor } from "@/lib/auth/authz-context";
import { applySpaceSetupCommand } from "@/lib/commands/space-setup";
import { closeQueueConnections, crawlQueue } from "@/lib/queue/queues";
import { fileIngestQueue } from "@/lib/queue/file-ingest-queue";
// Side-effect: register templates (collection create pairs a knowledge endpoint).
import "@/mcp-templates";

const DIM = 1536;

const operator = () =>
  authzFromActor({
    kind: "operator",
    userId: "00000000-0000-0000-0000-000000000001",
    role: "admin",
  });

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, collection, embedding_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, collection_source, source_document, chunk, uploaded_file, resource_tag, audit_log RESTART IDENTITY CASCADE`,
  );
  const schedulers = await crawlQueue().getJobSchedulers();
  for (const s of schedulers) {
    await crawlQueue().removeJobScheduler(s.key);
  }
});

async function defaultModel() {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "ss-cred",
    apiKey: "sk-test-ss-XXXX",
  });
  return createEmbeddingModel({
    name: "ss-model",
    providerCredentialId: cred.id,
    modelName: "fake-embed-1536",
    dim: DIM,
  });
}

describe("applySpaceSetupCommand", () => {
  it("creates the space with audience metadata and installs every source into it", async () => {
    await defaultModel();

    const result = await applySpaceSetupCommand(operator(), {
      newSpace: {
        slug: "sundsvall-bygglov",
        name: "Sundsvall Bygglov",
        audienceDescription: "Svar på frågor om bygglov för Sundsvalls invånare.",
        exampleQuestions: ["Hur söker jag bygglov?", "Vilka handlingar behövs?"],
      },
      catalogEntryIds: ["boverket-pbl-kunskapsbanken"],
      eservice: { url: "https://e-tjanster.sundsvall.se", name: "Sundsvalls kommun" },
      datasets: [
        {
          entryId: "kolada-kpi",
          name: "Kolada KPIs",
          municipalityCodes: ["2281"],
          kpiGroupIds: ["G1"],
        },
      ],
      runNow: false,
    });

    expect(result.slug).toBe("sundsvall-bygglov");
    expect(result.installed).toHaveLength(3);
    expect(result.installed.every((i) => i.collectionSlug === "sundsvall-bygglov")).toBe(true);
    expect(result.installed.every((i) => i.minted === false)).toBe(true);

    const [col] = await db
      .select()
      .from(collection)
      .where(eq(collection.slug, "sundsvall-bygglov"));
    expect(col?.name).toBe("Sundsvall Bygglov");
    expect(col?.audienceDescription).toBe("Svar på frågor om bygglov för Sundsvalls invånare.");
    expect(col?.exampleQuestions).toEqual(["Hur söker jag bygglov?", "Vilka handlingar behövs?"]);

    // Paired knowledge endpoint exists.
    const [paired] = await db
      .select()
      .from(mcpServer)
      .where(eq(mcpServer.slug, "knowledge-sundsvall-bygglov"));
    expect(paired).toBeTruthy();

    // Two crawl sources (Boverket crawl + Sundsvall e-service) + one dataset.
    const crawls = await db.select().from(crawlSource);
    expect(crawls.map((c) => c.crawlType).sort()).toEqual(["crawl", "open_eplatform"]);
    // Every source has a backing data_source row; the dataset is the one of kind=dataset.
    const datasets = await db.select().from(dataSource).where(eq(dataSource.kind, "dataset"));
    expect(datasets).toHaveLength(1);
    expect(datasets[0]!.config).toMatchObject({ provider: "kolada", catalogEntryId: "kolada-kpi" });

    // Each composed mutation audited.
    const actions = (await db.select({ action: auditLog.action }).from(auditLog)).map(
      (a) => a.action,
    );
    expect(actions).toContain("admin.collection.create");
    expect(actions).toContain("admin.crawl_source.create");
    expect(actions).toContain("admin.data_source.create");

    // The dataset install always enqueues a first pull — clean it up.
    await (await fileIngestQueue().getJob(`dataset-pull-${datasets[0]!.id}`))?.remove();
  });

  it("creates a space with no sources when none are chosen", async () => {
    await defaultModel();
    const result = await applySpaceSetupCommand(operator(), {
      newSpace: { slug: "empty-space", name: "Empty space" },
      catalogEntryIds: [],
      eservice: null,
      datasets: [],
      runNow: false,
    });
    expect(result.installed).toHaveLength(0);
    const cols = await db.select().from(collection).where(eq(collection.slug, "empty-space"));
    expect(cols).toHaveLength(1);
  });

  it("reuses an existing space: installs sources into it without creating a new collection", async () => {
    await defaultModel();
    // Create the space to reuse.
    await applySpaceSetupCommand(operator(), {
      newSpace: { slug: "existing-space", name: "Existing space" },
      catalogEntryIds: [],
      eservice: null,
      datasets: [],
      runNow: false,
    });
    const before = await db.select({ id: collection.id }).from(collection);
    expect(before).toHaveLength(1);

    // Reuse it — install a source, no new collection.
    const result = await applySpaceSetupCommand(operator(), {
      reuseSlug: "existing-space",
      catalogEntryIds: ["boverket-pbl-kunskapsbanken"],
      eservice: null,
      datasets: [],
      runNow: false,
    });

    expect(result.slug).toBe("existing-space");
    // The result carries the existing space's paired endpoint, so the Reach/Test
    // phase retrieves from exactly this collection.
    expect(result.mcpServerSlug).toBe("knowledge-existing-space");
    expect(result.installed).toHaveLength(1);
    expect(result.installed[0]!.collectionSlug).toBe("existing-space");

    const after = await db.select({ id: collection.id }).from(collection);
    expect(after).toHaveLength(1);
    expect(after[0]!.id).toBe(before[0]!.id);
  });

  it("rejects when neither or both of reuseSlug/newSpace is given", async () => {
    await defaultModel();
    await expect(
      applySpaceSetupCommand(operator(), {
        catalogEntryIds: [],
        eservice: null,
        datasets: [],
        runNow: false,
      }),
    ).rejects.toThrow();
    await expect(
      applySpaceSetupCommand(operator(), {
        newSpace: { slug: "both", name: "Both" },
        reuseSlug: "existing-space",
        catalogEntryIds: [],
        eservice: null,
        datasets: [],
        runNow: false,
      }),
    ).rejects.toThrow();
  });

  it("denies a read-only actor", async () => {
    await defaultModel();
    const viewer = authzFromActor({
      kind: "operator",
      userId: "00000000-0000-0000-0000-000000000002",
      role: "viewer",
    });
    await expect(
      applySpaceSetupCommand(viewer, {
        newSpace: { slug: "denied", name: "Denied" },
        catalogEntryIds: [],
        eservice: null,
        datasets: [],
        runNow: false,
      }),
    ).rejects.toThrow();
  });
});
