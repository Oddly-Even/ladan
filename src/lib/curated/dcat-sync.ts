/**
 * Record DCAT change events for curated documents so an endpoint's
 * `/dcat/{slug}/feed` stays live as curated docs are written/deleted. The
 * catalog (`/dcat/{slug}/catalog`) is a live snapshot and needs no recording;
 * this only feeds the event-sourced changelog. Best-effort (the underlying
 * writer swallows errors), so a changelog failure never fails an edit.
 *
 * A rename also emits a tombstone at the document's OLD path. `dcat_change` is
 * keyed per entity id, so the tombstone uses a deterministic, path-derived
 * synthetic id (not a real document id) — the feed keys members by the
 * path-derived dataset IRI, so the synthetic row renders the old IRI's
 * `as:Delete` while the document's real-id row moves to the new path.
 */
import { createHash } from "node:crypto";
import { recordDcatDocumentChanges, type DcatOp } from "@/lib/dcat/changelog";

export type CuratedDcatMeta = {
  collectionId: string;
  dataSourceId: string;
  sourceSlug: string;
};

export async function recordCuratedDcatChanges(
  op: DcatOp,
  meta: CuratedDcatMeta,
  docs: { id: string; conceptId: string }[],
): Promise<void> {
  if (docs.length === 0) return;
  await recordDcatDocumentChanges(
    op,
    docs.map((d) => ({
      id: d.id,
      collectionId: meta.collectionId,
      dataSourceId: meta.dataSourceId,
      externalId: d.conceptId,
      kind: "curated",
      sourceSlug: meta.sourceSlug,
    })),
  );
}

/** Deterministic uuid keyed on the source + concept id (a path-keyed tombstone,
 *  not a real document id). Stable so re-renaming through the same path doesn't
 *  accumulate distinct tombstone rows. */
function tombstoneEntityId(sourceSlug: string, conceptId: string): string {
  const h = createHash("sha256").update(`curated:${sourceSlug}:${conceptId}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/** Tombstone the renamed document's OLD DCAT path (its dataset IRI changes). */
export async function recordCuratedRenameTombstone(
  meta: CuratedDcatMeta,
  oldConceptId: string,
): Promise<void> {
  await recordDcatDocumentChanges("delete", [
    {
      id: tombstoneEntityId(meta.sourceSlug, oldConceptId),
      collectionId: meta.collectionId,
      dataSourceId: meta.dataSourceId,
      externalId: oldConceptId,
      kind: "curated",
      sourceSlug: meta.sourceSlug,
    },
  ]);
}
