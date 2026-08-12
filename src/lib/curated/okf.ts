/**
 * OKF bundle export/import. A bundle is a zip of `.md` files (one per concept,
 * frontmatter + body) plus a reserved root `index.md` carrying `okf_version`.
 * `source_document.metadata` is the canonical frontmatter — export writes it
 * verbatim, mapping columns back only for the recommended keys when the stored
 * frontmatter lacks them. Import is two-pass (upsert all, then reconcile links)
 * so a doc can link to one that appears later in the bundle.
 *
 * Source: Open Knowledge Format v0.1.
 */
import JSZip from "jszip";
import matter from "gray-matter";

import { CuratedDocUpsertSchema, type CuratedDocUpsert } from "@/lib/schemas/data-source";
import { enqueuePushDrain } from "@/lib/queue/file-ingest-queue";
import { extractOkfLinks } from "@/lib/curated/links";
import {
  loadCuratedDocs,
  reconcileCuratedDocRelations,
  resolveCuratedCtx,
  sweepCuratedDocs,
  sweepCuratedDocsWithin,
  upsertCuratedDoc,
  type CuratedDocRow,
} from "@/lib/data-sources/documents";
import {
  bundlePathForConceptId,
  conceptIdFromBundlePath,
  isReservedBundleFile,
} from "./concept-id";

export const OKF_VERSION = "0.1";

/**
 * Canonical frontmatter for export: the stored OKF frontmatter, with the
 * recommended keys filled from columns ONLY when absent (so a hand-set `title`
 * or `resource` always wins), and a guaranteed non-empty `type`.
 */
function exportFrontmatter(doc: CuratedDocRow): Record<string, unknown> {
  const fm: Record<string, unknown> = { ...doc.frontmatter };
  if (typeof fm.type !== "string" || fm.type.length === 0) fm.type = "document";
  if (fm.title === undefined && doc.title) fm.title = doc.title;
  if (fm.resource === undefined && doc.uri) fm.resource = doc.uri;
  if (fm.timestamp === undefined && doc.modifiedAt) fm.timestamp = doc.modifiedAt.toISOString();
  return fm;
}

/** Serialize one doc to its `<conceptId>.md` file content (frontmatter + body). */
export function serializeOkfDoc(doc: CuratedDocRow): string {
  return matter.stringify(`${doc.body}\n`, exportFrontmatter(doc));
}

/** The reserved root `index.md`: a directory listing carrying `okf_version`. */
export function buildRootIndex(docs: Pick<CuratedDocRow, "conceptId" | "title">[]): string {
  const listing = docs
    .map((d) => `- [${d.title ?? d.conceptId}](/${bundlePathForConceptId(d.conceptId)})`)
    .join("\n");
  return matter.stringify(`# Knowledge bundle\n\n${listing}\n`, { okf_version: OKF_VERSION });
}

export async function exportCuratedBundle(dataSourceId: string): Promise<Uint8Array> {
  const docs = await loadCuratedDocs(dataSourceId);
  const zip = new JSZip();
  for (const doc of docs) {
    zip.file(bundlePathForConceptId(doc.conceptId), serializeOkfDoc(doc));
  }
  zip.file("index.md", buildRootIndex(docs));
  return zip.generateAsync({ type: "uint8array" });
}

export type ParsedOkfFile =
  | { ok: true; doc: CuratedDocUpsert }
  | { ok: false; path: string; error: string };

/** Parse one bundle file to a validated `CuratedDocUpsert` (pure, no DB). */
export function parseOkfFile(path: string, raw: string): ParsedOkfFile {
  let conceptId: string;
  try {
    conceptId = conceptIdFromBundlePath(path);
  } catch (e) {
    return { ok: false, path, error: e instanceof Error ? e.message : "invalid path" };
  }
  let parsed;
  try {
    parsed = matter(raw);
  } catch (e) {
    return { ok: false, path, error: e instanceof Error ? e.message : "unparseable frontmatter" };
  }
  const result = CuratedDocUpsertSchema.safeParse({
    conceptId,
    frontmatter: parsed.data,
    body: parsed.content.replace(/^\n+/, "").replace(/\s+$/, ""),
  });
  if (!result.success) {
    return { ok: false, path, error: result.error.issues.map((i) => i.message).join("; ") };
  }
  return { ok: true, doc: result.data };
}

export type ImportCuratedBundleResult = {
  upserted: { id: string; conceptId: string }[];
  deleted: { id: string; conceptId: string }[];
};

/**
 * Import an OKF bundle zip into a curated source. Reserved files
 * (`index.md`/`log.md`) are skipped. Every non-reserved `.md` MUST parse with a
 * non-empty `type`; otherwise the whole import is rejected before any write
 * (OKF conformance + atomicity). Two-pass: upsert all docs, then reconcile links
 * across the full concept set, then sweep docs absent from the bundle. One drain
 * is enqueued if anything changed; the sweep owns deletion-only reconcile.
 * Returns the affected docs (ids + concept ids) so the caller can record DCAT
 * change events.
 */
export async function importCuratedBundle(
  dataSourceId: string,
  zipBytes: Uint8Array,
  options?: {
    /**
     * Restrict the sweep to these concept ids. A bundle apply passes the ids it
     * OWNS, so documents the operator added to the same curated source are
     * membership, not divergence, and survive. Omit for the full-replace import
     * the operator's own "import bundle" action performs.
     */
    sweepScope?: string[];
  },
): Promise<ImportCuratedBundleResult> {
  const zip = await JSZip.loadAsync(zipBytes);
  const files = Object.values(zip.files).filter(
    (f) => !f.dir && /\.md$/i.test(f.name) && !isReservedBundleFile(f.name),
  );

  const docs: CuratedDocUpsert[] = [];
  const errors: string[] = [];
  for (const file of files) {
    const raw = await file.async("string");
    const parsed = parseOkfFile(file.name, raw);
    if (parsed.ok) docs.push(parsed.doc);
    else errors.push(`${parsed.path}: ${parsed.error}`);
  }
  if (errors.length > 0) {
    throw new Error(
      `Bundle import rejected (${errors.length} invalid file(s)):\n${errors.join("\n")}`,
    );
  }

  const ctx = await resolveCuratedCtx(dataSourceId);

  // Pass 1 — upsert all docs so the full concept set exists.
  const ids = new Map<string, string>();
  let needsDrain = false;
  for (const doc of docs) {
    const outcome = await upsertCuratedDoc(dataSourceId, doc, ctx);
    ids.set(doc.conceptId, outcome.id);
    if (outcome.needsDrain) needsDrain = true;
  }

  // Pass 2 — reconcile internal links now that every target may exist.
  for (const doc of docs) {
    const docId = ids.get(doc.conceptId)!;
    const { resolved } = extractOkfLinks(doc.body, doc.conceptId);
    await reconcileCuratedDocRelations(dataSourceId, docId, resolved);
  }

  // Sweep docs no longer in the bundle (owns its own reconcile on deletion).
  const swept = options?.sweepScope
    ? await sweepCuratedDocsWithin(dataSourceId, options.sweepScope, [...ids.keys()])
    : await sweepCuratedDocs(dataSourceId, [...ids.keys()]);
  if (needsDrain) await enqueuePushDrain(dataSourceId);

  return {
    upserted: docs.map((d) => ({ id: ids.get(d.conceptId)!, conceptId: d.conceptId })),
    deleted: swept.docs,
  };
}
