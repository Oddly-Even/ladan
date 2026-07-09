/**
 * Space-topic mining — the aggregate middle altitude between "list of spaces"
 * and "N thousand documents".
 *
 * Runs periodically on the eval worker (like gap mining) and per collection
 * after content changes (debounced enqueue from the reconcile fan-out). Each
 * pass, per collection:
 *   1. Skips when the ready-document signature (count + max updated_at) is
 *      unchanged since the last mine (`topic_mine_state`).
 *   2. Averages Tier-2 chunk vectors per document (SQL, in the collection's
 *      active embedding space) and fits spherical k-means on a bounded sample.
 *   3. Assigns EVERY document to its nearest centroid in SQL (`<=>` against a
 *      VALUES list of centroids) — vectors never leave Postgres in bulk.
 *   4. Splits oversized clusters one level down (depth 1).
 *   5. Labels all topics (sv + en) in ONE helper-model call from the most
 *      central documents' titles; falls back to a title when no helper model
 *      is configured.
 *   6. Replaces the collection's `space_topic` rows + assignments atomically.
 *
 * Only chunks bound to a `source_document` participate — file chunks that hang
 * directly off `uploaded_file` (no document row) have nothing to drill to.
 * Clustering + labeling are injectable so tests run without a provider.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/lib/db/client";
import {
  collection,
  embeddingModel,
  sourceDocument,
  spaceTopic,
  spaceTopicDocument,
  topicMineState,
} from "@/lib/db/schema";
import {
  PAGE_TYPES,
  derivedTableName,
  filterExistingTables,
} from "@/lib/db/chunk-embedding-tables";
import { loadDefaultHelperCompletionModel } from "@/lib/providers/completion-models";
import { runHelperObject } from "@/lib/ai-helpers/helper-completion";
import { assertFeatureCapAllows, CostCapExceededError } from "@/lib/usage/cost-caps";
import { assertFeatureEnabled, FeatureDisabledError } from "@/lib/usage/feature-settings";
import { logger } from "@/lib/logger";
import { sphericalKMeans, stableSeed } from "./kmeans";

const log = logger.child({ component: "topic-mine" });

/** Below this many clustered documents a space gets no topics (the list suffices). */
const MIN_DOCS = 8;
/** Max documents fetched to JS for centroid fitting; the rest assign in SQL. */
const SAMPLE_CAP = 3000;
/** Top clusters above this size split one level down. */
const SPLIT_THRESHOLD = 80;
/** Most-central member titles handed to the labeler per topic. */
const LABEL_SAMPLES = 8;

export type TopicLabel = { labelSv: string; labelEn: string };

export type TopicMineDeps = {
  /** Label clusters from sample titles. Injected deterministically in tests. */
  labelTopics?: (
    clusters: { key: string; samples: string[] }[],
    collectionId: string,
  ) => Promise<Map<string, TopicLabel>>;
  minDocs?: number;
  sampleCap?: number;
  splitThreshold?: number;
};

type DocAssignment = { docId: string; dist: number; updatedAt: Date | null };
type ClusteredDoc = DocAssignment & { cluster: number };

type MinedTopic = {
  key: string;
  parentKey: string | null;
  depth: 0 | 1;
  centroid: number[];
  /** Leaf topics own their members; a split parent's members live on its children. */
  members: DocAssignment[];
  docCount: number;
  freshness: Date | null;
  samples: string[];
};

/** Mine every collection. The daily tick — per-collection failures don't stop the pass. */
export async function mineTopics(deps: TopicMineDeps = {}): Promise<{
  collections: number;
  mined: number;
}> {
  if (!(await topicMiningEnabled())) return { collections: 0, mined: 0 };
  const rows = await db.select({ id: collection.id }).from(collection);
  let mined = 0;
  for (const row of rows) {
    try {
      const result = await mineTopicsForCollection(row.id, deps);
      if (result.status === "mined") mined += 1;
    } catch (err) {
      log.warn(
        { collectionId: row.id, err: err instanceof Error ? err.message : String(err) },
        "topic mining failed for collection",
      );
    }
  }
  return { collections: rows.length, mined };
}

/** True when the insights feature (which topic mining rides) is on and under cap. */
async function topicMiningEnabled(): Promise<boolean> {
  try {
    await assertFeatureEnabled("insights");
    await assertFeatureCapAllows("insights");
    return true;
  } catch (err) {
    if (err instanceof FeatureDisabledError || err instanceof CostCapExceededError) {
      log.info({ reason: err.name }, "topic mining skipped (disabled or cost cap reached)");
      return false;
    }
    throw err;
  }
}

export async function mineTopicsForCollection(
  collectionId: string,
  deps: TopicMineDeps = {},
): Promise<{ status: "mined" | "skipped" | "empty"; topics: number; docs: number }> {
  if (!(await topicMiningEnabled())) return { status: "skipped", topics: 0, docs: 0 };
  const minDocs = deps.minDocs ?? MIN_DOCS;
  const sampleCap = deps.sampleCap ?? SAMPLE_CAP;
  const splitThreshold = deps.splitThreshold ?? SPLIT_THRESHOLD;

  const [target] = await db
    .select({ modelKey: embeddingModel.seq, dim: embeddingModel.dim })
    .from(collection)
    .innerJoin(embeddingModel, eq(embeddingModel.id, collection.embeddingModelId))
    .where(eq(collection.id, collectionId));
  if (!target) return { status: "empty", topics: 0, docs: 0 };

  // Signature gate: unchanged ready-document set ⇒ nothing to recompute.
  const [signature] = await db
    .select({
      docCount: sql<number>`count(*)::int`,
      lastDocAt: sql<Date | null>`max(${sourceDocument.updatedAt})`,
    })
    .from(sourceDocument)
    .where(and(eq(sourceDocument.collectionId, collectionId), eq(sourceDocument.status, "ready")));
  const docCount = signature?.docCount ?? 0;
  const lastDocAt = toDate(signature?.lastDocAt);
  const [state] = await db
    .select()
    .from(topicMineState)
    .where(eq(topicMineState.collectionId, collectionId));
  if (
    state &&
    state.docCount === docCount &&
    (state.lastDocAt?.getTime() ?? null) === (lastDocAt?.getTime() ?? null)
  ) {
    return { status: "skipped", topics: 0, docs: docCount };
  }

  if (docCount < minDocs) {
    await replaceTopics(collectionId, [], { docCount, lastDocAt });
    return { status: "empty", topics: 0, docs: docCount };
  }

  // Which ce_* tables actually exist for this collection's active model.
  const candidates = PAGE_TYPES.map((type) =>
    derivedTableName({ collectionId, modelKey: Number(target.modelKey), dim: target.dim, type }),
  );
  const existing = await filterExistingTables(candidates);
  const tables = candidates.filter((name) => existing.has(name));
  if (tables.length === 0) {
    await replaceTopics(collectionId, [], { docCount, lastDocAt });
    return { status: "empty", topics: 0, docs: docCount };
  }

  const docVecCte = docVectorCte(tables, collectionId);

  // Bounded, deterministic sample for centroid fitting.
  const sampleRows = await db.execute<{ doc_id: string; vec: string; total: number }>(sql`
    ${docVecCte}
    SELECT doc_id::text AS doc_id, vec::text AS vec, count(*) over ()::int AS total
    FROM doc_vec
    ORDER BY md5(doc_id::text)
    LIMIT ${sampleCap}
  `);
  const totalDocs = sampleRows[0]?.total ?? 0;
  if (totalDocs < minDocs) {
    await replaceTopics(collectionId, [], { docCount, lastDocAt });
    return { status: "empty", topics: 0, docs: totalDocs };
  }
  const sampleVectors = sampleRows.map((r) => parseVector(r.vec));

  // Fit top-level centroids, then assign EVERY document in SQL.
  const topK = clamp(Math.round(Math.sqrt(totalDocs / 6)), 2, 16);
  const seed = stableSeed(collectionId);
  const top = sphericalKMeans(sampleVectors, topK, { seed });
  const topAssignments = await assignInSql(docVecCte, top.centroids);

  const topics: MinedTopic[] = [];
  const byTop = groupByCluster(topAssignments, top.centroids.length);
  for (let i = 0; i < top.centroids.length; i += 1) {
    const members = byTop[i] ?? [];
    if (members.length === 0) continue;
    const key = `t${i}`;
    const parent: MinedTopic = {
      key,
      parentKey: null,
      depth: 0,
      centroid: top.centroids[i]!,
      members,
      docCount: members.length,
      freshness: maxDate(members),
      samples: [],
    };
    topics.push(parent);

    if (members.length > splitThreshold) {
      // Split one level down: fit on the cluster's own (bounded) member sample,
      // assign only its members in SQL, and move membership to the children.
      const memberIds = members.map((m) => m.docId);
      const subSampleIds = memberIds
        .slice()
        .sort()
        .filter((_, idx, arr) => idx % Math.max(1, Math.ceil(arr.length / sampleCap)) === 0);
      const subVecRows = await db.execute<{ doc_id: string; vec: string }>(sql`
        ${docVecCte}
        SELECT doc_id::text AS doc_id, vec::text AS vec
        FROM doc_vec
        WHERE doc_id = ANY(${subSampleIds}::uuid[])
      `);
      const childK = clamp(Math.round(members.length / 60), 2, 8);
      const sub = sphericalKMeans(
        subVecRows.map((r) => parseVector(r.vec)),
        childK,
        { seed: seed ^ (i + 1) },
      );
      if (sub.centroids.length > 1) {
        const subAssignments = await assignInSql(docVecCte, sub.centroids, memberIds);
        const byChild = groupByCluster(subAssignments, sub.centroids.length);
        let created = 0;
        for (let cIdx = 0; cIdx < sub.centroids.length; cIdx += 1) {
          const childMembers = byChild[cIdx] ?? [];
          if (childMembers.length === 0) continue;
          topics.push({
            key: `${key}.${cIdx}`,
            parentKey: key,
            depth: 1,
            centroid: sub.centroids[cIdx]!,
            members: childMembers,
            docCount: childMembers.length,
            freshness: maxDate(childMembers),
            samples: [],
          });
          created += 1;
        }
        if (created > 1) parent.members = []; // members now live on the children
      }
    }
  }

  // Label samples: most-central member titles per topic (parents included).
  await fillSamples(topics, byTop);
  const labeler = deps.labelTopics ?? defaultLabelTopics;
  let labels = new Map<string, TopicLabel>();
  try {
    labels = await labeler(
      topics.map((topic) => ({ key: topic.key, samples: topic.samples })),
      collectionId,
    );
  } catch (err) {
    log.warn(
      { collectionId, err: err instanceof Error ? err.message : String(err) },
      "topic labeling failed; using fallback labels",
    );
  }

  await replaceTopics(
    collectionId,
    topics.map((topic, idx) => ({
      ...topic,
      label: labels.get(topic.key) ?? fallbackLabel(topic, idx),
      embeddingModelKey: Number(target.modelKey),
    })),
    { docCount, lastDocAt },
  );
  return { status: "mined", topics: topics.length, docs: totalDocs };
}

// --- SQL builders --------------------------------------------------------------

/**
 * CTE producing one row per ready document: the mean of its Tier-2 chunk
 * vectors. UNION ALL across the collection's existing `ce_*` tables (a
 * document's chunks live in exactly one, per its page type).
 */
function docVectorCte(tables: string[], collectionId: string) {
  const union = sql.join(
    tables.map((name) => sql`SELECT chunk_id, embedding FROM ${sql.raw(`"${name}"`)}`),
    sql` UNION ALL `,
  );
  return sql`
    WITH doc_vec AS (
      SELECT sd.id AS doc_id, AVG(t.embedding) AS vec, max(sd.updated_at) AS updated_at
      FROM (${union}) t
      JOIN chunk c ON c.id = t.chunk_id
      JOIN source_document sd ON sd.id = c.source_document_id
      WHERE sd.collection_id = ${collectionId}::uuid AND sd.status = 'ready'
      GROUP BY sd.id
    )
  `;
}

/** Nearest-centroid assignment fully in SQL — bulk vectors never reach JS. */
async function assignInSql(
  docVecCte: ReturnType<typeof docVectorCte>,
  centroids: number[][],
  onlyDocIds?: string[],
): Promise<ClusteredDoc[]> {
  const values = sql.join(
    centroids.map(
      (centroid, idx) => sql`(${sql.raw(String(idx))}, ${vectorLiteral(centroid)}::vector)`,
    ),
    sql`, `,
  );
  const scope = onlyDocIds ? sql`WHERE dv.doc_id = ANY(${onlyDocIds}::uuid[])` : sql``;
  const rows = await db.execute<{
    doc_id: string;
    idx: number;
    dist: number;
    updated_at: string | Date | null;
  }>(sql`
    ${docVecCte}
    SELECT dv.doc_id::text AS doc_id, ct.idx, ct.dist::float8 AS dist, dv.updated_at
    FROM doc_vec dv
    CROSS JOIN LATERAL (
      SELECT c.idx, dv.vec <=> c.cv AS dist
      FROM (VALUES ${values}) AS c(idx, cv)
      ORDER BY dv.vec <=> c.cv
      LIMIT 1
    ) ct
    ${scope}
  `);
  return rows.map((r) => ({
    docId: r.doc_id,
    dist: r.dist,
    updatedAt: toDate(r.updated_at),
    cluster: r.idx,
  }));
}

// --- helpers -------------------------------------------------------------------

function groupByCluster(assignments: ClusteredDoc[], k: number): Record<number, DocAssignment[]> {
  const grouped: Record<number, DocAssignment[]> = {};
  for (let i = 0; i < k; i += 1) grouped[i] = [];
  for (const a of assignments) (grouped[a.cluster] ??= []).push(a);
  return grouped;
}

/** Fetch the most-central members' titles per topic in one query. */
async function fillSamples(
  topics: MinedTopic[],
  byTop: Record<number, DocAssignment[]>,
): Promise<void> {
  const sampleIdsByTopic = new Map<string, string[]>();
  for (const topic of topics) {
    // A split parent samples from its ORIGINAL membership (kept in byTop).
    const pool =
      topic.members.length > 0 ? topic.members : (byTop[Number(topic.key.slice(1))] ?? []);
    const ids = pool
      .slice()
      .sort((a, b) => a.dist - b.dist)
      .slice(0, LABEL_SAMPLES)
      .map((m) => m.docId);
    sampleIdsByTopic.set(topic.key, ids);
  }
  const allIds = [...new Set([...sampleIdsByTopic.values()].flat())];
  if (allIds.length === 0) return;
  const rows = await db
    .select({ id: sourceDocument.id, title: sourceDocument.title })
    .from(sourceDocument)
    .where(inArray(sourceDocument.id, allIds));
  const titleById = new Map(rows.map((r) => [r.id, r.title]));
  for (const topic of topics) {
    topic.samples = (sampleIdsByTopic.get(topic.key) ?? [])
      .map((id) => titleById.get(id)?.trim())
      .filter((title): title is string => Boolean(title));
  }
}

function fallbackLabel(topic: MinedTopic, idx: number): TopicLabel {
  const sample = topic.samples[0]?.slice(0, 60);
  return {
    labelSv: sample ?? `Ämne ${idx + 1}`,
    labelEn: sample ?? `Topic ${idx + 1}`,
  };
}

const TopicLabelSchema = z.object({
  topics: z.array(z.object({ key: z.string(), labelSv: z.string(), labelEn: z.string() })),
});

/** One helper-model call labels every cluster of the space, in both UI languages. */
async function defaultLabelTopics(
  clusters: { key: string; samples: string[] }[],
  collectionId: string,
): Promise<Map<string, TopicLabel>> {
  const labeled = clusters.filter((c) => c.samples.length > 0);
  if (labeled.length === 0) return new Map();
  const helper = await loadDefaultHelperCompletionModel();
  if (!helper) return new Map(); // caller falls back to sample titles
  const { object } = await runHelperObject({
    helperModelId: helper.id,
    schema: TopicLabelSchema,
    system:
      "You label topic clusters of documents in a knowledge base. For each cluster you get sample " +
      "document titles. Return, per cluster key, `labelSv` (Swedish) and `labelEn` (English): a " +
      "short (2-6 word) noun-phrase topic label naming what the documents cover. Be concrete; " +
      "never invent specifics the titles don't support. Keep proper nouns as-is in both languages.",
    prompt: labeled
      .map((c) => `Cluster ${c.key}:\n${c.samples.map((s) => `- ${s}`).join("\n")}`)
      .join("\n\n"),
    attribution: { phase: "topic-label", collectionId },
    featureKey: "insights",
    maxOutputTokens: 400 + labeled.length * 60,
  });
  return new Map(object.topics.map((t) => [t.key, { labelSv: t.labelSv, labelEn: t.labelEn }]));
}

type PersistTopic = MinedTopic & { label: TopicLabel; embeddingModelKey: number };

/** Atomically replace the collection's topics + assignments and stamp the signature. */
async function replaceTopics(
  collectionId: string,
  topics: PersistTopic[],
  signature: { docCount: number; lastDocAt: Date | null },
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(spaceTopic).where(eq(spaceTopic.collectionId, collectionId));
    const idByKey = new Map<string, string>();
    for (const topic of topics.filter((t) => t.depth === 0)) {
      const [row] = await tx
        .insert(spaceTopic)
        .values({
          collectionId,
          parentTopicId: null,
          depth: 0,
          labelSv: topic.label.labelSv,
          labelEn: topic.label.labelEn,
          docCount: topic.docCount,
          freshness: topic.freshness,
          embeddingModelKey: topic.embeddingModelKey,
          centroid: topic.centroid,
        })
        .returning({ id: spaceTopic.id });
      idByKey.set(topic.key, row!.id);
    }
    for (const topic of topics.filter((t) => t.depth === 1)) {
      const [row] = await tx
        .insert(spaceTopic)
        .values({
          collectionId,
          parentTopicId: idByKey.get(topic.parentKey!) ?? null,
          depth: 1,
          labelSv: topic.label.labelSv,
          labelEn: topic.label.labelEn,
          docCount: topic.docCount,
          freshness: topic.freshness,
          embeddingModelKey: topic.embeddingModelKey,
          centroid: topic.centroid,
        })
        .returning({ id: spaceTopic.id });
      idByKey.set(topic.key, row!.id);
    }
    // Assignments live on leaves (a split parent's members moved to children).
    const assignmentRows = topics
      .filter((t) => t.members.length > 0)
      .flatMap((topic) =>
        topic.members.map((m) => ({
          spaceTopicId: idByKey.get(topic.key)!,
          sourceDocumentId: m.docId,
          distance: m.dist,
        })),
      );
    for (let i = 0; i < assignmentRows.length; i += 2000) {
      await tx.insert(spaceTopicDocument).values(assignmentRows.slice(i, i + 2000));
    }
    await tx
      .insert(topicMineState)
      .values({
        collectionId,
        docCount: signature.docCount,
        lastDocAt: signature.lastDocAt,
        minedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: topicMineState.collectionId,
        set: {
          docCount: signature.docCount,
          lastDocAt: signature.lastDocAt,
          minedAt: new Date(),
        },
      });
  });
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function maxDate(members: DocAssignment[]): Date | null {
  let max: Date | null = null;
  for (const m of members) {
    if (m.updatedAt && (!max || m.updatedAt > max)) max = m.updatedAt;
  }
  return max;
}

/** postgres.js returns `vector` as its text form (`[1,2,3]` — valid JSON). */
function parseVector(text: string): number[] {
  return JSON.parse(text) as number[];
}

/** Raw-path timestamps arrive as strings; normalize at the boundary. */
function toDate(value: string | Date | null | undefined): Date | null {
  if (value == null) return null;
  return value instanceof Date ? value : new Date(value);
}

function vectorLiteral(vector: number[]): string {
  return `[${vector.join(",")}]`;
}
