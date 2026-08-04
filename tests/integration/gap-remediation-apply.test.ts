/**
 * `applyGapRemediationCommand` — the apply half of the gap-remediation
 * assistant. It composes the existing install / source-update / endpoint-rerank
 * / collection-create commands, so:
 *
 *   1. Each chosen action lands its real change (source installed into the gap's
 *      space, crawl retuned, reranker enabled on the paired endpoint, new space
 *      created).
 *   2. Each composed mutation produces its own audit row, under one
 *      `admin.gap_cluster.remediate` orchestration row.
 *   3. The gap cluster is marked addressed.
 *   4. A read-only actor is denied.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { auditLog, collection, crawlSource, gapCluster, mcpServer } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createRerankModel } from "@/lib/providers/rerank-models";
import { createCrawlSourceForCollection } from "@/lib/sources/crawl-sources";
import { authzFromActor } from "@/lib/auth/authz-context";
import { createCollectionCommand } from "@/lib/commands/collections";
import { applyGapRemediationCommand } from "@/lib/commands/gap-remediation";
import { closeQueueConnections, crawlQueue } from "@/lib/queue/queues";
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
  await crawlQueue().drain(true);
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, collection, embedding_model, rerank_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, collection_source, source_document, chunk, uploaded_file, resource_tag, gap_cluster, audit_log RESTART IDENTITY CASCADE`,
  );
  const schedulers = await crawlQueue().getJobSchedulers();
  for (const s of schedulers) await crawlQueue().removeJobScheduler(s.key);
});

/** Seed a default embedding model + rerank model + gap-bound collection + one crawl source. */
async function seed() {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "gr-cred",
    apiKey: "sk-test-gr-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "gr-model",
    providerCredentialId: cred.id,
    modelName: "fake-embed-1536",
    dim: DIM,
  });
  const rerank = await createRerankModel({
    name: "gr-rerank",
    providerCredentialId: cred.id,
    modelName: "fake-rerank",
  });

  const created = await createCollectionCommand(operator(), { slug: "bygglov", name: "Bygglov" });
  const { source } = await createCrawlSourceForCollection("bygglov", {
    url: "https://exempel.se/bygglov",
    crawlType: "crawl",
    name: "Exempel",
    depth: 0,
    crawlScope: "depth_limited",
  });

  const [gap] = await db
    .insert(gapCluster)
    .values({
      collectionId: created.collection.id,
      embeddingModelKey: model.seq,
      themeLabel: "Bygglov för altan",
      suggestedAction: "Lägg till innehåll om altanbygglov.",
      exampleQueries: ["Behöver jag bygglov för altan?"],
      signalKinds: ["zero_hit"],
      queryCount: 4,
      centroid: [0, 0, 0],
    })
    .returning({ id: gapCluster.id });

  return {
    collectionId: created.collection.id,
    rerankId: rerank.id,
    sourceId: source.id,
    gapId: gap!.id,
  };
}

describe("applyGapRemediationCommand", () => {
  it("applies a mixed action set and marks the gap addressed", async () => {
    const { rerankId, sourceId, gapId } = await seed();

    const result = await applyGapRemediationCommand(operator(), {
      clusterId: gapId,
      markAddressed: true,
      actions: [
        {
          kind: "install_catalog_source",
          entryId: "boverket-pbl-kunskapsbanken",
          reason: "PBL coverage",
          confidence: "high",
        },
        {
          kind: "tune_crawl",
          sourceId,
          set: { depth: 3 },
          reason: "go deeper",
          confidence: "medium",
        },
        {
          kind: "tune_retrieval",
          rerankModelId: rerankId,
          reason: "rank better",
          confidence: "medium",
        },
        {
          kind: "create_space",
          name: "Avfall",
          slug: "avfall",
          audienceDescription: "Svar om avfall.",
          exampleQuestions: [],
          reason: "new domain",
          confidence: "low",
        },
      ],
    });

    expect(result.applied.map((a) => a.kind)).toEqual([
      "install_catalog_source",
      "tune_crawl",
      "tune_retrieval",
      "create_space",
    ]);
    expect(result.status).toBe("addressed");

    // install: a Boverket crawl source now exists in the gap's space.
    const crawls = await db.select().from(crawlSource);
    expect(crawls.some((c) => c.url.includes("boverket"))).toBe(true);

    // tune_crawl: the seeded source's depth was raised.
    const [tuned] = await db.select().from(crawlSource).where(eq(crawlSource.id, sourceId));
    expect(tuned?.depth).toBe(3);

    // tune_retrieval: the paired knowledge endpoint now carries the reranker.
    const [paired] = await db
      .select()
      .from(mcpServer)
      .where(eq(mcpServer.slug, "knowledge-bygglov"));
    expect((paired?.parameterValues as Record<string, unknown>).rerank_model_id).toBe(rerankId);

    // create_space: the new space exists.
    const newSpace = await db.select().from(collection).where(eq(collection.slug, "avfall"));
    expect(newSpace).toHaveLength(1);

    // The gap cluster is addressed and carries the resolution trail.
    const [gap] = await db.select().from(gapCluster).where(eq(gapCluster.id, gapId));
    expect(gap?.status).toBe("addressed");
    expect(gap?.appliedRemediations).toHaveLength(4);
    expect(gap?.appliedRemediations.map((r) => r.kind)).toEqual([
      "install_catalog_source",
      "tune_crawl",
      "tune_retrieval",
      "create_space",
    ]);
    expect(gap?.appliedRemediations.every((r) => typeof r.appliedAt === "string")).toBe(true);

    // One orchestration row + each composed mutation audited.
    const actions = (await db.select({ action: auditLog.action }).from(auditLog)).map(
      (a) => a.action,
    );
    expect(actions).toContain("admin.gap_cluster.remediate");
    expect(actions).toContain("admin.crawl_source.create");
    expect(actions).toContain("admin.crawl_source.update");
    expect(actions).toContain("admin.mcp_server.update");
    expect(actions).toContain("admin.collection.create");
  });

  it("denies a read-only actor", async () => {
    const { gapId } = await seed();
    const viewer = authzFromActor({
      kind: "operator",
      userId: "00000000-0000-0000-0000-000000000002",
      role: "viewer",
    });
    await expect(
      applyGapRemediationCommand(viewer, {
        clusterId: gapId,
        markAddressed: true,
        actions: [
          {
            kind: "install_catalog_source",
            entryId: "boverket-pbl-kunskapsbanken",
            reason: "x",
            confidence: "low",
          },
        ],
      }),
    ).rejects.toThrow();
  });
});
