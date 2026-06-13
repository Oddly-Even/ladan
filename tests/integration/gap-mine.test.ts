/**
 * Knowledge-gap mining (Phase C of the gap-analytics track).
 *
 *   1. Low-quality `query_signal` rows (zero hits / errors) cluster per topic in
 *      the collection's space; high-quality rows are ignored.
 *   2. The cursor (`gap_mine_state.last_seq`) advances so a second pass with no
 *      new signals is a no-op.
 *   3. Retention prunes `query_signal` rows past the window.
 *
 * The embedder + labeler are injected so the test needs no provider: queries are
 * mapped to topic-unit vectors (same topic → cosine 1, different → 0).
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { featureSetting, gapCluster, gapMineState, querySignal } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { mineGaps, type GapMineDeps } from "@/lib/analytics/gap-mine";
import { invalidateFeatureSettingCache } from "@/lib/usage/feature-settings";
import { closeQueueConnections } from "@/lib/queue/queues";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE query_signal, gap_cluster, gap_mine_state, collection, embedding_model, embedding_cache, provider_credential, feature_setting RESTART IDENTITY CASCADE`,
  );
  invalidateFeatureSettingCache();
});

/** Topic-unit embedder: same topic → identical vector (cosine 1), else orthogonal. */
const topicVec = (t: string): number[] => {
  if (t.includes("bygglov")) return [1, 0, 0, 0];
  if (t.includes("öppettider")) return [0, 1, 0, 0];
  return [0, 0, 1, 0];
};
const deps: GapMineDeps = {
  embedTexts: async (_id, texts) => texts.map(topicVec),
  labelCluster: async (queries) => ({
    themeLabel: queries[0]!.slice(0, 40),
    suggestedAction: "Add a page covering this topic.",
  }),
};

async function collectionFixture() {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "gm-cred",
    apiKey: "sk-test-gm-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "gm-model",
    providerCredentialId: cred.id,
    modelName: "fake-embed",
    dim: 1536,
  });
  return createCollection({ slug: "gm-col", name: "GM", embeddingModelId: model.id });
}

type Signal = {
  query: string;
  collectionId: string;
  hitCount?: number;
  topScore?: number | null;
  result?: "ok" | "error";
  ts?: Date;
};
async function seed(s: Signal) {
  await db.insert(querySignal).values({
    toolKind: "search_knowledge",
    toolName: "search_knowledge",
    queryText: s.query,
    collectionId: s.collectionId,
    hitCount: s.hitCount ?? 0,
    topScore: s.topScore ?? null,
    result: s.result ?? "ok",
    ...(s.ts ? { ts: s.ts } : {}),
  });
}

describe("mineGaps", () => {
  it("clusters low-quality queries per topic and labels them; ignores good queries", async () => {
    const c = await collectionFixture();
    // Two zero-hit topics + one healthy query that must not be mined.
    await seed({ query: "bygglov ansökan", collectionId: c.id });
    await seed({ query: "bygglov kostnad", collectionId: c.id });
    await seed({ query: "bygglov handläggningstid", collectionId: c.id });
    await seed({ query: "öppettider stadshuset", collectionId: c.id });
    await seed({ query: "öppettider biblioteket", collectionId: c.id });
    await seed({ query: "sophämtning schema", collectionId: c.id, hitCount: 6, topScore: 0.9 });

    const result = await mineGaps(deps);
    expect(result.processed).toBe(5); // the healthy row is excluded

    const clusters = await db.select().from(gapCluster);
    expect(clusters).toHaveLength(2);
    const byCount = [...clusters].sort((a, b) => b.queryCount - a.queryCount);
    expect(byCount[0]!.queryCount).toBe(3); // bygglov
    expect(byCount[1]!.queryCount).toBe(2); // öppettider
    expect(clusters.every((cl) => cl.status === "open")).toBe(true);
    expect(clusters.every((cl) => cl.collectionId === c.id)).toBe(true);
    // The healthy query never became an example.
    const allExamples = clusters.flatMap((c) => c.exampleQueries as string[]);
    expect(allExamples).not.toContain("sophämtning schema");
    expect(allExamples.some((q) => q.includes("bygglov"))).toBe(true);
  });

  it("advances the cursor so a second pass with no new signals is a no-op", async () => {
    const c = await collectionFixture();
    await seed({ query: "bygglov ansökan", collectionId: c.id });
    await seed({ query: "bygglov kostnad", collectionId: c.id });

    await mineGaps(deps);
    const [cursor] = await db.select().from(gapMineState);
    expect(cursor?.lastSeq).toBeGreaterThan(0n);

    const second = await mineGaps(deps);
    expect(second.processed).toBe(0);
    expect(second.clustersTouched).toBe(0);
    // Still exactly one cluster — the second pass added nothing.
    expect(await db.select().from(gapCluster)).toHaveLength(1);
  });

  it("no-ops the whole pass when the insights feature is disabled", async () => {
    const c = await collectionFixture();
    await seed({ query: "bygglov ansökan", collectionId: c.id });
    await seed({ query: "bygglov kostnad", collectionId: c.id });

    await db.insert(featureSetting).values({ feature: "insights", enabled: false });
    invalidateFeatureSettingCache();

    const result = await mineGaps(deps);
    expect(result).toEqual({ processed: 0, clustersTouched: 0, pruned: 0 });
    // Nothing mined, cursor not advanced (signals untouched for when it's re-enabled).
    expect(await db.select().from(gapCluster)).toHaveLength(0);
    expect(await db.select().from(gapMineState)).toHaveLength(0);
  });

  it("prunes query_signal rows past the retention window", async () => {
    const c = await collectionFixture();
    await seed({ query: "bygglov ansökan", collectionId: c.id });
    // 200 days old → outside the default 90-day window.
    await seed({
      query: "öppettider gammalt",
      collectionId: c.id,
      ts: new Date(Date.now() - 200 * 86_400_000),
    });

    const result = await mineGaps(deps);
    expect(result.pruned).toBe(1);

    const remaining = await db
      .select({ q: querySignal.queryText })
      .from(querySignal)
      .where(eq(querySignal.collectionId, c.id));
    expect(remaining.map((r) => r.q)).toEqual(["bygglov ansökan"]);
  });
});
