import { and, eq, inArray } from "drizzle-orm";
import { db, type DB } from "@/lib/db/client";
import { resourceTag } from "@/lib/db/schema";

export type ResourceTagRow = typeof resourceTag.$inferSelect;
export type ResourceType = ResourceTagRow["resourceType"];
export type ResourceTagKind = ResourceTagRow["kind"];

type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];
type Executor = DB | Tx;

export const SYSTEM_RESOURCE_TAGS = {
  mcpGenerated: {
    key: "mcp_generated",
    label: "MCP generated",
    kind: "system",
  },
  dedicated: {
    key: "dedicated",
    label: "Dedicated",
    kind: "system",
  },
} as const;

export type SystemResourceTagKey =
  (typeof SYSTEM_RESOURCE_TAGS)[keyof typeof SYSTEM_RESOURCE_TAGS]["key"];

export type ResourceTagInput = {
  resourceType: ResourceType;
  resourceId: string;
  key: string;
  label: string;
  kind?: ResourceTagKind;
};

export type ResourceTagDefinition = Pick<ResourceTagInput, "key" | "label" | "kind">;

export async function addResourceTags(
  tags: ResourceTagInput[],
  executor: Executor = db,
): Promise<void> {
  if (tags.length === 0) return;
  await executor
    .insert(resourceTag)
    .values(tags.map((tag) => ({ ...tag, kind: tag.kind ?? ("user" as const) })))
    .onConflictDoNothing();
}

/**
 * Replace a resource's `kind='user'` tags wholesale: drop the existing user
 * tags for the row, then insert `tags`. System tags (auto-applied provenance)
 * are left untouched. Pass a tx executor to run inside a larger transaction.
 */
export async function replaceResourceTags(
  resourceType: ResourceType,
  resourceId: string,
  tags: ResourceTagDefinition[],
  executor: Executor = db,
): Promise<void> {
  await executor
    .delete(resourceTag)
    .where(
      and(
        eq(resourceTag.resourceType, resourceType),
        eq(resourceTag.resourceId, resourceId),
        eq(resourceTag.kind, "user"),
      ),
    );
  await addResourceTags(
    tags.map((t) => ({ ...t, resourceType, resourceId, kind: t.kind ?? "user" })),
    executor,
  );
}

export async function listResourceTags(
  resourceType: ResourceType,
  resourceIds: string[],
): Promise<ResourceTagRow[]> {
  if (resourceIds.length === 0) return [];
  return db
    .select()
    .from(resourceTag)
    .where(
      and(eq(resourceTag.resourceType, resourceType), inArray(resourceTag.resourceId, resourceIds)),
    );
}

export async function listResourceTagsById(
  resourceType: ResourceType,
  resourceId: string,
): Promise<ResourceTagRow[]> {
  return listResourceTags(resourceType, [resourceId]);
}

/**
 * The distinct resource ids of `resourceType` bearing ANY of the given tag
 * keys. Used by the end-user ABAC layer to turn a subject's bound collection
 * tag keys into a collection-id set. Empty input ⇒ `[]`.
 */
export async function listResourceIdsByTagKeys(
  resourceType: ResourceType,
  tagKeys: string[],
): Promise<string[]> {
  if (tagKeys.length === 0) return [];
  const rows = await db
    .selectDistinct({ id: resourceTag.resourceId })
    .from(resourceTag)
    .where(and(eq(resourceTag.resourceType, resourceType), inArray(resourceTag.key, tagKeys)));
  return rows.map((r) => r.id);
}

/** Distinct collection tag options (key + label) — for the ABAC binding editor. */
export async function listCollectionTagOptions(): Promise<{ key: string; label: string }[]> {
  return db
    .selectDistinct({ key: resourceTag.key, label: resourceTag.label })
    .from(resourceTag)
    .where(eq(resourceTag.resourceType, "collection"))
    .orderBy(resourceTag.label);
}

export function groupTagsByResourceId(tags: ResourceTagRow[]): Map<string, ResourceTagRow[]> {
  const grouped = new Map<string, ResourceTagRow[]>();
  for (const tag of tags) {
    const current = grouped.get(tag.resourceId) ?? [];
    current.push(tag);
    grouped.set(tag.resourceId, current);
  }
  return grouped;
}
