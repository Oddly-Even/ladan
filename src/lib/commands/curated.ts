/**
 * Curated knowledge-space commands — shared controller for the web actions and
 * the management MCP tools. A curated source is a hand-authored OKF bundle in a
 * collection; its docs flow through the same embedding/reconcile path as push.
 * See docs/curated-knowledge.md.
 */
import type { AuthzContext } from "@/lib/auth/authz-context";
import { withAudit } from "@/lib/audit/audited";
import { assertSourceTypeEnabled } from "@/lib/instance-settings/source-types";
import type {
  CuratedDocDelete,
  CuratedDocRename,
  CuratedDocUpsert,
  CuratedSourceCreate,
} from "@/lib/schemas/data-source";
import {
  createCuratedDataSourceForCollection,
  deleteCuratedDataSource,
  listAllDataSources,
  loadDataSource,
  type DataSourceOverviewItem,
} from "@/lib/data-sources/data-sources";
import {
  deleteCuratedDoc,
  getCuratedDoc,
  loadCuratedDocs,
  reconcileCuratedDocRelations,
  renameCuratedDoc,
  upsertCuratedDoc,
  type CuratedDocRow,
} from "@/lib/data-sources/documents";
import { extractOkfLinks, rewriteOkfLinks } from "@/lib/curated/links";
import { exportCuratedBundle, importCuratedBundle } from "@/lib/curated/okf";
import {
  recordCuratedDcatChanges,
  recordCuratedRenameTombstone,
  type CuratedDcatMeta,
} from "@/lib/curated/dcat-sync";
import { enqueuePushDrain } from "@/lib/queue/file-ingest-queue";
import { requireWritableCollectionSlug } from "./sources";
import { actorFields } from "./audit";

/** Resolve the DCAT-recording metadata for a curated source (404 otherwise). */
async function loadCuratedMeta(id: string): Promise<CuratedDcatMeta> {
  const source = await loadDataSource(id);
  if (!source || source.kind !== "curated") throw new Error("Curated source not found");
  return { collectionId: source.collectionId, dataSourceId: source.id, sourceSlug: source.slug };
}

export async function createCuratedSourceCommand(
  authz: AuthzContext,
  collectionSlug: string,
  input: CuratedSourceCreate,
) {
  await requireWritableCollectionSlug(authz, collectionSlug);
  await assertSourceTypeEnabled("curated");
  return withAudit(
    {
      action: "admin.data_source.create",
      ...actorFields(authz),
      targetType: "data_source",
      resolveTargetId: (s) => s.id,
      params: { collectionSlug, ...input },
    },
    () => createCuratedDataSourceForCollection(collectionSlug, input),
  );
}

export async function deleteCuratedSourceCommand(authz: AuthzContext, id: string) {
  authz.require("update", "Source");
  return withAudit(
    {
      action: "admin.data_source.delete",
      ...actorFields(authz),
      targetType: "data_source",
      targetId: id,
      params: { id, kind: "curated" },
    },
    async () => {
      const result = await deleteCuratedDataSource(id);
      if (!result) throw new Error("Curated source not found");
      return result;
    },
  );
}

/** All curated sources across collections. */
export function listCuratedSourcesCommand(authz: AuthzContext): Promise<DataSourceOverviewItem[]> {
  authz.require("read", "Source");
  return listAllDataSources().then((all) => all.filter((s) => s.kind === "curated"));
}

export async function loadCuratedSourceCommand(authz: AuthzContext, id: string) {
  authz.require("read", "Source");
  const source = await loadDataSource(id);
  if (!source || source.kind !== "curated") return null;
  return source;
}

export type CuratedDocListItem = Pick<
  CuratedDocRow,
  "conceptId" | "title" | "status" | "updatedAt"
> & {
  /** Frontmatter `type` (for type suggestions); "" when unset. */
  type: string;
  /** Frontmatter `tags` (for label suggestions). */
  tags: string[];
};

/** Doc list for the editor tree (no body) — concept id, title, status, type, tags. */
export async function listCuratedDocsCommand(
  authz: AuthzContext,
  id: string,
): Promise<CuratedDocListItem[]> {
  authz.require("read", "Source");
  const source = await loadDataSource(id);
  if (!source || source.kind !== "curated") return [];
  const docs = await loadCuratedDocs(id);
  return docs.map(({ conceptId, title, status, updatedAt, frontmatter }) => ({
    conceptId,
    title,
    status,
    updatedAt,
    type: typeof frontmatter.type === "string" ? frontmatter.type : "",
    tags: Array.isArray(frontmatter.tags)
      ? frontmatter.tags.filter((x): x is string => typeof x === "string")
      : [],
  }));
}

/**
 * One curated doc plus its broken-link warnings, recomputed from the doc's own
 * markdown against the current corpus (never stored in OKF frontmatter). A
 * "broken" link is one that resolves to a concept id with no doc, or that can't
 * be resolved at all (root-escape / invalid).
 */
export async function getCuratedDocCommand(authz: AuthzContext, id: string, conceptId: string) {
  authz.require("read", "Source");
  const source = await loadDataSource(id);
  if (!source || source.kind !== "curated") return null;
  const doc = await getCuratedDoc(id, conceptId);
  if (!doc) return null;
  const all = await loadCuratedDocs(id);
  const existing = new Set(all.map((d) => d.conceptId));
  const { resolved, unresolvable } = extractOkfLinks(doc.body, conceptId);
  const brokenLinks = [...resolved.filter((c) => !existing.has(c)), ...unresolvable];
  return { doc, brokenLinks };
}

export async function importCuratedBundleCommand(
  authz: AuthzContext,
  id: string,
  zipBytes: Uint8Array,
) {
  authz.require("update", "Source");
  return withAudit(
    {
      action: "data_source.curated.import",
      ...actorFields(authz),
      targetType: "data_source",
      targetId: id,
      params: { id, bytes: zipBytes.byteLength },
    },
    async () => {
      const meta = await loadCuratedMeta(id);
      const result = await importCuratedBundle(id, zipBytes);
      await recordCuratedDcatChanges("update", meta, result.upserted);
      await recordCuratedDcatChanges("delete", meta, result.deleted);
      return { upserted: result.upserted.length, deleted: result.deleted.length };
    },
  );
}

/** Export the curated source as an OKF bundle zip. Read-only. */
export async function exportCuratedBundleCommand(
  authz: AuthzContext,
  id: string,
): Promise<{ filename: string; bytes: Uint8Array }> {
  authz.require("read", "Source");
  const source = await loadDataSource(id);
  if (!source || source.kind !== "curated") throw new Error("Curated source not found");
  const bytes = await exportCuratedBundle(id);
  return { filename: `${source.slug}-okf.zip`, bytes };
}

async function upsertOneCuratedDoc(
  dataSourceId: string,
  input: CuratedDocUpsert,
): Promise<{ id: string; needsDrain: boolean }> {
  const outcome = await upsertCuratedDoc(dataSourceId, input);
  const { resolved } = extractOkfLinks(input.body, input.conceptId);
  await reconcileCuratedDocRelations(dataSourceId, outcome.id, resolved);
  return { id: outcome.id, needsDrain: outcome.needsDrain };
}

export async function upsertCuratedDocCommand(
  authz: AuthzContext,
  id: string,
  input: CuratedDocUpsert,
) {
  authz.require("update", "Source");
  return withAudit(
    {
      action: "data_source.document.upsert",
      ...actorFields(authz),
      targetType: "source_document",
      // Concept id + type only — the body is user content, not an audit param.
      params: { dataSourceId: id, conceptId: input.conceptId, type: input.frontmatter.type },
    },
    async () => {
      const meta = await loadCuratedMeta(id); // 404 if not a curated source
      const existed = (await getCuratedDoc(id, input.conceptId)) !== null;
      const { id: docId, needsDrain } = await upsertOneCuratedDoc(id, input);
      await recordCuratedDcatChanges(existed ? "update" : "create", meta, [
        { id: docId, conceptId: input.conceptId },
      ]);
      if (needsDrain) await enqueuePushDrain(id);
      return { conceptId: input.conceptId };
    },
  );
}

export async function deleteCuratedDocCommand(
  authz: AuthzContext,
  id: string,
  input: CuratedDocDelete,
) {
  authz.require("update", "Source");
  return withAudit(
    {
      action: "data_source.document.delete",
      ...actorFields(authz),
      targetType: "source_document",
      params: { dataSourceId: id, conceptId: input.conceptId },
    },
    async () => {
      const meta = await loadCuratedMeta(id);
      const doc = await getCuratedDoc(id, input.conceptId); // capture id for the tombstone
      const result = await deleteCuratedDoc(id, input.conceptId);
      if (result.kind === "not-found") throw new Error("Curated document not found");
      if (doc) {
        await recordCuratedDcatChanges("delete", meta, [
          { id: doc.id, conceptId: input.conceptId },
        ]);
      }
      return result;
    },
  );
}

/**
 * Rename (move) a curated doc and rewrite inbound links in sibling docs so the
 * bundle stays internally consistent. Backlinks (incoming relations) survive the
 * rename automatically — they reference the doc id, which the move preserves.
 */
export async function renameCuratedDocCommand(
  authz: AuthzContext,
  id: string,
  input: CuratedDocRename,
) {
  authz.require("update", "Source");
  return withAudit(
    {
      action: "data_source.document.rename",
      ...actorFields(authz),
      targetType: "source_document",
      params: { dataSourceId: id, from: input.oldConceptId, to: input.newConceptId },
    },
    async () => {
      const meta = await loadCuratedMeta(id);
      const result = await renameCuratedDoc(id, input.oldConceptId, input.newConceptId);
      if (result.kind === "not-found") throw new Error("Curated document not found");
      if (result.kind === "collision") {
        throw new Error("A curated document with that concept id already exists");
      }

      let needsDrain = result.reembed;
      const changed: { id: string; conceptId: string }[] = [
        { id: result.docId, conceptId: input.newConceptId },
      ];
      const docs = await loadCuratedDocs(id);
      for (const doc of docs) {
        if (doc.conceptId === input.newConceptId) continue; // the renamed doc itself
        const rewrite = rewriteOkfLinks(
          doc.body,
          doc.conceptId,
          input.oldConceptId,
          input.newConceptId,
        );
        if (!rewrite.changed) continue;
        const out = await upsertOneCuratedDoc(id, {
          conceptId: doc.conceptId,
          frontmatter: doc.frontmatter as CuratedDocUpsert["frontmatter"],
          body: rewrite.markdown,
        });
        if (out.needsDrain) needsDrain = true;
        changed.push({ id: out.id, conceptId: doc.conceptId });
      }

      // The renamed doc's relative links now resolve from its new directory.
      const renamed = await getCuratedDoc(id, input.newConceptId);
      if (renamed) {
        const { resolved } = extractOkfLinks(renamed.body, input.newConceptId);
        await reconcileCuratedDocRelations(id, result.docId, resolved);
      }

      // Feed: tombstone the old path, then record the renamed doc + rewritten
      // siblings at their (new) paths as updates.
      await recordCuratedRenameTombstone(meta, input.oldConceptId);
      await recordCuratedDcatChanges("update", meta, changed);

      if (needsDrain) await enqueuePushDrain(id);
      return { renamed: true };
    },
  );
}
