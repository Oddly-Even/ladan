/**
 * Collection-scoped tabular-tool authorization. Sibling of the file-workbench
 * `tabular-authorize.ts`, with collection reachability in place of session
 * visibility: a file is in scope when it is COLLECTION-OWNED (`collection_id`
 * set — see the `uploaded_file_ownership_xor` check) and its collection is in
 * the tool's materialized `collectionIds`. That set is already intersected
 * with the grant's collection ceiling by `clampToolDefCollections`, so this
 * module never re-derives grants — and collection-owned rows carry no
 * session/expiry by the ownership XOR, so neither check appears here.
 */
import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { uploadedFile } from "@/lib/db/schema";
import { logger } from "@/lib/logger";
import type { TabularMetadata } from "@/lib/files/tabular/types";
import { normalizeName, tryParseFileRef, type FileRef } from "../session-files/file-ref";

/** LLM-facing authorization/validation failure — the message is safe to return verbatim. */
export class CollectionTableAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CollectionTableAuthError";
  }
}

export type AuthorizedCollectionTable = {
  id: string;
  name: string;
  collectionId: string;
  storageKey: string;
  tabularMetadata: TabularMetadata;
};

/**
 * Resolve a `FileRef` to a tabular, collection-owned `uploaded_file` row
 * within the tool's collection scope. One query on the happy path; on a miss
 * a second narrowed query tells "not tabular" apart from forbidden/missing
 * (which stays opaque on the LLM surface — probe-resistance — while the
 * operator log carries the disambiguation).
 */
export async function loadAuthorizedCollectionTable(
  ref: FileRef,
  collectionIds: string[],
): Promise<AuthorizedCollectionTable> {
  const scopeFilter = and(
    eq(uploadedFile.id, ref.uuid),
    inArray(uploadedFile.collectionId, collectionIds),
    eq(uploadedFile.status, "ready"),
  );
  const [row] = await db
    .select({
      id: uploadedFile.id,
      name: uploadedFile.name,
      collectionId: uploadedFile.collectionId,
      storageKey: uploadedFile.storageKey,
      tabularMetadata: uploadedFile.tabularMetadata,
    })
    .from(uploadedFile)
    .where(and(scopeFilter, isNotNull(uploadedFile.tabularMetadata)))
    .limit(1);
  if (!row) {
    const [maybeNonTabular] = await db
      .select({ id: uploadedFile.id })
      .from(uploadedFile)
      .where(and(scopeFilter, isNull(uploadedFile.tabularMetadata)))
      .limit(1);
    if (maybeNonTabular) {
      throw new CollectionTableAuthError(
        `file ${ref.uuid} is not tabular — the dataset tools only operate on csv/xlsx files; use search/get_document for prose documents`,
      );
    }
    // Diagnostic probe for the operator log: WHY did the lookup miss (wrong
    // collection vs not-ready vs MCP-owned vs truly missing)? The thrown
    // message stays opaque.
    const [diag] = await db
      .select({
        collectionId: uploadedFile.collectionId,
        mcpServerId: uploadedFile.mcpServerId,
        status: uploadedFile.status,
        tabularMetadata: uploadedFile.tabularMetadata,
      })
      .from(uploadedFile)
      .where(eq(uploadedFile.id, ref.uuid))
      .limit(1);
    logger.warn(
      {
        uuid: ref.uuid,
        toolCollectionIds: collectionIds,
        rowExists: !!diag,
        rowCollectionId: diag?.collectionId ?? null,
        rowMcpServerId: diag?.mcpServerId ?? null,
        rowStatus: diag?.status ?? null,
        rowTabular: diag ? diag.tabularMetadata !== null : null,
      },
      "collection table tool: file lookup miss — see fields to disambiguate scope / readiness",
    );
    // An in-scope row that simply isn't ready yet gets an actionable message.
    if (
      diag &&
      diag.collectionId !== null &&
      collectionIds.includes(diag.collectionId) &&
      diag.status !== "ready"
    ) {
      if (diag.status === "failed") {
        throw new CollectionTableAuthError(
          `file ingest failed for ${ref.uuid} — re-upload or check the source.`,
        );
      }
      throw new CollectionTableAuthError(
        `file ${ref.uuid} is still ${diag.status} — poll list_datasets until it appears, then retry.`,
      );
    }
    throw new CollectionTableAuthError(`forbidden or unknown file: ${ref.uuid}`);
  }
  if (normalizeName(ref.name) !== normalizeName(row.name)) {
    logger.warn(
      { uuid: ref.uuid, got: ref.name, expected: row.name },
      "collection table tool: file_id name mismatch (possible LLM hallucination or tampering)",
    );
    throw new CollectionTableAuthError(
      `file_id name mismatch — '${ref.name}' for uuid ${ref.uuid} (expected '${row.name}'); use the file_id verbatim from list_datasets`,
    );
  }
  if (!row.tabularMetadata || !row.collectionId) {
    // Both are invariants of the WHERE — narrow for TS.
    throw new CollectionTableAuthError(`internal: tabular file ${ref.uuid} missing metadata`);
  }
  return {
    id: row.id,
    name: row.name,
    collectionId: row.collectionId,
    storageKey: row.storageKey,
    tabularMetadata: row.tabularMetadata,
  };
}

/**
 * Resolve a dataset reference that may be EITHER the composite `{slug}#{uuid}`
 * (from list_datasets) OR a bare filename. Models routinely echo the human
 * filename they saw (e.g. in `what_i_can_help_with`) instead of calling
 * list_datasets, so accepting it removes a whole class of dead-end errors: a
 * bare name is matched (by normalized form) against the datasets in scope, and
 * a unique hit is loaded by its real id. Ambiguous / unknown names get an
 * actionable error pointing at list_datasets.
 */
export async function resolveAuthorizedCollectionTable(
  fileIdOrName: string,
  collectionIds: string[],
): Promise<AuthorizedCollectionTable> {
  const trimmed = fileIdOrName.trim();
  const composite = tryParseFileRef(trimmed);
  if (composite) return loadAuthorizedCollectionTable(composite, collectionIds);

  const norm = normalizeName(trimmed);
  const matches = (await listCollectionTables(collectionIds)).filter(
    (t) => normalizeName(t.name) === norm,
  );
  if (matches.length === 1) {
    // Re-load via the canonical path so the integrity check + storageKey come
    // from the same query the composite path uses.
    return loadAuthorizedCollectionTable(
      { uuid: matches[0]!.id, name: matches[0]!.name },
      collectionIds,
    );
  }
  if (matches.length === 0) {
    throw new CollectionTableAuthError(
      `no dataset named "${trimmed}" in this knowledge base — call list_datasets to see the available datasets and their file_ids`,
    );
  }
  throw new CollectionTableAuthError(
    `more than one dataset named "${trimmed}" — call list_datasets and pass the exact file_id`,
  );
}

export type CollectionTableListing = {
  id: string;
  name: string;
  collectionId: string;
  tabularMetadata: TabularMetadata;
  createdAt: Date;
};

/** Every ready tabular file across the tool's collections, newest first. */
export async function listCollectionTables(
  collectionIds: string[],
): Promise<CollectionTableListing[]> {
  const rows = await db
    .select({
      id: uploadedFile.id,
      name: uploadedFile.name,
      collectionId: uploadedFile.collectionId,
      tabularMetadata: uploadedFile.tabularMetadata,
      createdAt: uploadedFile.createdAt,
    })
    .from(uploadedFile)
    .where(
      and(
        inArray(uploadedFile.collectionId, collectionIds),
        eq(uploadedFile.status, "ready"),
        isNotNull(uploadedFile.tabularMetadata),
      ),
    )
    .orderBy(uploadedFile.createdAt);
  return rows.flatMap((r) =>
    r.collectionId && r.tabularMetadata
      ? [
          {
            id: r.id,
            name: r.name,
            collectionId: r.collectionId,
            tabularMetadata: r.tabularMetadata,
            createdAt: r.createdAt,
          },
        ]
      : [],
  );
}
