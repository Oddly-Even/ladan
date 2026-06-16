/**
 * Writer for `dcat_change` — the event source behind `/dcat/{slug}/feed`.
 *
 * Called from the content write paths (crawl persist, uploads, deletes,
 * prunes). Always best-effort: a changelog failure must never fail ingest,
 * so every entry point catches and logs instead of throwing.
 *
 * Only entities that appear on the files surface are recorded: documents of
 * the browse kinds with http(s) external ids (the `fsPathOf` mapping), and
 * collection-owned uploaded files. Push/manual-upload documents are not part
 * of the v1 files surface and are deliberately not logged.
 */
import { and, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { dataSource, dcatChange, sourceDocument, uploadedFile } from "@/lib/db/schema";
import { logger } from "@/lib/logger";
import { curatedDcatPath, fsPathOf, type BrowseDocKind } from "@/lib/sources/page-tree";

export type DcatOp = "create" | "update" | "delete";

const BROWSE_KIND_LIST = ["web_page", "e_service", "feed_entry", "file", "curated"] as const;
const BROWSE_KINDS: ReadonlySet<string> = new Set(BROWSE_KIND_LIST);

/**
 * Collection-relative virtual path of a document, or null = not on the files
 * surface. Curated docs need the source slug to form their
 * `curated/<source-slug>/<concept>.md` path; without it they are skipped.
 */
export function dcatDocumentPath(
  externalId: string,
  kind: string,
  sourceSlug?: string | null,
): string[] | null {
  if (!BROWSE_KINDS.has(kind)) return null;
  if (kind === "curated") return sourceSlug ? curatedDcatPath(sourceSlug, externalId) : null;
  return fsPathOf({ externalId, kind: kind as BrowseDocKind });
}

/** Collection-relative virtual path of an uploaded file. */
export function dcatFilePath(name: string): string[] {
  return ["files", name];
}

type ChangeRowInput = {
  entityKind: "document" | "file";
  entityId: string;
  collectionId: string;
  dataSourceId: string | null;
  op: DcatOp;
  path: string[];
  payloadHash: string | null;
};

async function upsertChanges(rows: ChangeRowInput[]): Promise<void> {
  if (rows.length === 0) return;
  await db
    .insert(dcatChange)
    .values(rows)
    .onConflictDoUpdate({
      target: [dcatChange.entityKind, dcatChange.entityId],
      set: {
        // Re-mint the activity id so every event gets a fresh activity IRI.
        id: sql`nextval('dcat_change_id_seq')`,
        op: sql`excluded.op`,
        collectionId: sql`excluded.collection_id`,
        dataSourceId: sql`excluded.data_source_id`,
        path: sql`excluded.path`,
        payloadHash: sql`excluded.payload_hash`,
        at: sql`now()`,
      },
    });
  // A replaced upload is a new row id at the same path — the old row's delete
  // tombstone would shadow-render the same dataset IRI forever. A newer event
  // at a path supersedes any other entity's tombstone there.
  for (const row of rows) {
    if (row.op === "delete") continue;
    await db
      .delete(dcatChange)
      .where(
        and(
          eq(dcatChange.collectionId, row.collectionId),
          eq(dcatChange.op, "delete"),
          ne(dcatChange.entityId, row.entityId),
          eq(dcatChange.path, row.path),
        ),
      );
  }
}

export type DocumentChangeInput = {
  id: string;
  collectionId: string;
  dataSourceId: string | null;
  externalId: string;
  kind: string;
  /** Required for `curated` docs (part of their path); ignored for other kinds. */
  sourceSlug?: string | null;
  /** Hex content hash; null/undefined for deletes. */
  contentHashHex?: string | null;
};

export async function recordDcatDocumentChanges(
  op: DcatOp,
  docs: DocumentChangeInput[],
): Promise<void> {
  try {
    const rows: ChangeRowInput[] = [];
    for (const doc of docs) {
      const path = dcatDocumentPath(doc.externalId, doc.kind, doc.sourceSlug);
      if (!path) continue;
      rows.push({
        entityKind: "document",
        entityId: doc.id,
        collectionId: doc.collectionId,
        dataSourceId: doc.dataSourceId,
        op,
        path,
        payloadHash: op === "delete" ? null : (doc.contentHashHex ?? null),
      });
    }
    await upsertChanges(rows);
  } catch (err) {
    logger.warn({ err, op, count: docs.length }, "dcat changelog write failed (ignored)");
  }
}

export type FileChangeInput = {
  id: string;
  collectionId: string;
  dataSourceId: string | null;
  name: string;
  contentHashHex?: string | null;
};

export async function recordDcatFileChanges(op: DcatOp, files: FileChangeInput[]): Promise<void> {
  try {
    await upsertChanges(
      files.map((f) => ({
        entityKind: "file" as const,
        entityId: f.id,
        collectionId: f.collectionId,
        dataSourceId: f.dataSourceId,
        op,
        path: dcatFilePath(f.name),
        payloadHash: op === "delete" ? null : (f.contentHashHex ?? null),
      })),
    );
  } catch (err) {
    logger.warn({ err, op, count: files.length }, "dcat changelog write failed (ignored)");
  }
}

/**
 * Backfill: insert `create` events for every current files-surface entity of
 * the given collections. Run when DCAT is enabled on an endpoint so the feed
 * is complete from day one. Existing rows keep their event (no re-mint).
 */
export async function seedDcatChangelogForCollections(collectionIds: string[]): Promise<number> {
  if (collectionIds.length === 0) return 0;
  let seeded = 0;

  const docs = await db
    .select({
      id: sourceDocument.id,
      collectionId: sourceDocument.collectionId,
      dataSourceId: sourceDocument.dataSourceId,
      externalId: sourceDocument.externalId,
      kind: sourceDocument.kind,
      sourceSlug: dataSource.slug,
      contentHash: sql<string>`encode(${sourceDocument.contentHash}, 'hex')`,
    })
    .from(sourceDocument)
    .leftJoin(dataSource, eq(dataSource.id, sourceDocument.dataSourceId))
    .where(
      and(
        inArray(sourceDocument.collectionId, collectionIds),
        eq(sourceDocument.status, "ready"),
        inArray(sourceDocument.kind, [...BROWSE_KIND_LIST]),
      ),
    );
  const docRows: ChangeRowInput[] = [];
  for (const doc of docs) {
    const path = dcatDocumentPath(doc.externalId, doc.kind, doc.sourceSlug);
    if (!path) continue;
    docRows.push({
      entityKind: "document",
      entityId: doc.id,
      collectionId: doc.collectionId,
      dataSourceId: doc.dataSourceId,
      op: "create",
      path,
      payloadHash: doc.contentHash,
    });
  }

  const files = await db
    .select({
      id: uploadedFile.id,
      collectionId: uploadedFile.collectionId,
      dataSourceId: uploadedFile.dataSourceId,
      name: uploadedFile.name,
      contentHash: sql<string>`encode(${uploadedFile.contentHash}, 'hex')`,
    })
    .from(uploadedFile)
    .where(
      and(
        inArray(uploadedFile.collectionId, collectionIds),
        isNotNull(uploadedFile.collectionId),
        eq(uploadedFile.status, "ready"),
      ),
    );
  const fileRows: ChangeRowInput[] = files.map((f) => ({
    entityKind: "file" as const,
    entityId: f.id,
    collectionId: f.collectionId!,
    dataSourceId: f.dataSourceId,
    op: "create" as const,
    path: dcatFilePath(f.name),
    payloadHash: f.contentHash,
  }));

  for (const rows of [docRows, fileRows]) {
    if (rows.length === 0) continue;
    const inserted = await db.insert(dcatChange).values(rows).onConflictDoNothing().returning({
      id: dcatChange.id,
    });
    seeded += inserted.length;
  }
  return seeded;
}
