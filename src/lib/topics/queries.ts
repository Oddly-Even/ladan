/**
 * Read side of the space-topic aggregate — the drillable tree on the
 * collection page and the topic altitude in the Flöde lens. Kept separate
 * from `mine.ts` so UI routes never import the worker-side machinery.
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { spaceTopic, topicMineState } from "@/lib/db/schema";

export type TopicDoc = { id: string; title: string | null; dataSourceId: string | null };

export type SpaceTopicNode = {
  id: string;
  labelSv: string;
  labelEn: string;
  docCount: number;
  freshness: Date | null;
  /** Most-central member documents — the topic's representative sample. */
  topDocs: TopicDoc[];
  children: SpaceTopicNode[];
};

const TOP_DOCS_PER_TOPIC = 5;

/** The collection's topic tree (top-level topics with children + top documents). */
export async function loadTopicTree(collectionId: string): Promise<{
  topics: SpaceTopicNode[];
  minedAt: Date | null;
}> {
  const [rows, [state]] = await Promise.all([
    db
      .select()
      .from(spaceTopic)
      .where(eq(spaceTopic.collectionId, collectionId))
      .orderBy(desc(spaceTopic.docCount)),
    db.select().from(topicMineState).where(eq(topicMineState.collectionId, collectionId)),
  ]);
  if (rows.length === 0) return { topics: [], minedAt: state?.minedAt ?? null };

  // Top documents per topic in one window query. Assignments live on leaves,
  // so split parents simply have no direct docs (their children carry them).
  const docRows = await db.execute<{
    space_topic_id: string;
    id: string;
    title: string | null;
    data_source_id: string | null;
  }>(sql`
    SELECT space_topic_id::text, id::text, title, data_source_id::text
    FROM (
      SELECT std.space_topic_id, sd.id, sd.title, sd.data_source_id,
             row_number() OVER (PARTITION BY std.space_topic_id ORDER BY std.distance) AS rn
      FROM space_topic_document std
      JOIN source_document sd ON sd.id = std.source_document_id
      WHERE std.space_topic_id IN (SELECT id FROM space_topic WHERE collection_id = ${collectionId}::uuid)
    ) ranked
    WHERE rn <= ${TOP_DOCS_PER_TOPIC}
  `);
  const docsByTopic = new Map<string, TopicDoc[]>();
  for (const row of docRows) {
    const list = docsByTopic.get(row.space_topic_id) ?? [];
    list.push({ id: row.id, title: row.title, dataSourceId: row.data_source_id });
    docsByTopic.set(row.space_topic_id, list);
  }

  const toNode = (row: (typeof rows)[number]): SpaceTopicNode => ({
    id: row.id,
    labelSv: row.labelSv,
    labelEn: row.labelEn,
    docCount: row.docCount,
    freshness: row.freshness,
    topDocs: docsByTopic.get(row.id) ?? [],
    children: [],
  });
  const nodeById = new Map(rows.map((row) => [row.id, toNode(row)]));
  const roots: SpaceTopicNode[] = [];
  for (const row of rows) {
    const node = nodeById.get(row.id)!;
    if (row.parentTopicId && nodeById.has(row.parentTopicId)) {
      nodeById.get(row.parentTopicId)!.children.push(node);
    } else {
      roots.push(node);
    }
  }
  return { topics: roots, minedAt: state?.minedAt ?? null };
}

export type SpaceTopicSummary = {
  id: string;
  collectionId: string;
  labelSv: string;
  labelEn: string;
  docCount: number;
};

/** Top-level topics for a set of collections — the Flöde lens's topic altitude. */
export async function listTopLevelTopics(collectionIds: string[]): Promise<SpaceTopicSummary[]> {
  if (collectionIds.length === 0) return [];
  return db
    .select({
      id: spaceTopic.id,
      collectionId: spaceTopic.collectionId,
      labelSv: spaceTopic.labelSv,
      labelEn: spaceTopic.labelEn,
      docCount: spaceTopic.docCount,
    })
    .from(spaceTopic)
    .where(and(inArray(spaceTopic.collectionId, collectionIds), eq(spaceTopic.depth, 0)))
    .orderBy(desc(spaceTopic.docCount));
}
