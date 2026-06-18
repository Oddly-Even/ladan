/**
 * Cross-kind bulk operations for a collection's source catalog — the
 * controller behind the "Indexera om" / "Ta bort" bulk bar. Orchestrates the
 * existing per-kind commands so behaviour + audit stay identical to the
 * single-row paths; the only new logic is partitioning a mixed selection by
 * kind and resolving the "all in space" selector server-side (never trusting
 * a client-shipped id list for a whole-set op).
 */
import type { AuthzContext } from "@/lib/auth/authz-context";
import { listCrawlSourcesForCollection } from "@/lib/sources/crawl-sources";
import { listDataSourcesForCollection } from "@/lib/data-sources/data-sources";
import { listUploadedFilesForCollection } from "@/lib/files/uploaded-files";
import type { SourceKind } from "@/lib/sources/source-catalog-types";
import type { BulkSourceCatalogResult, BulkSourceSelector } from "@/lib/schemas/source-bulk";
import {
  deleteDatasetSourceCommand,
  deletePushSourceCommand,
  deleteSourceStandaloneCommand,
  triggerDatasetPullCommand,
  triggerRunCommand,
} from "./sources";
import { deleteCuratedSourceCommand } from "./curated";
import { bulkDeleteFilesCommand, reingestFileCommand } from "./uploaded-files";

type Partitioned = Record<SourceKind, string[]>;

const emptyPartition = (): Partitioned => ({
  web: [],
  file: [],
  curated: [],
  dataset: [],
  push: [],
});

/** Resolve the selector to concrete per-kind id lists, always scoped to the collection. */
async function resolvePartition(
  collectionSlug: string,
  selector: BulkSourceSelector,
): Promise<Partitioned> {
  if (selector.mode === "explicit") {
    const out = emptyPartition();
    for (const { kind, id } of selector.items) out[kind].push(id);
    return out;
  }
  // "all": re-query every matching id server-side, optionally narrowed to one kind.
  const out = emptyPartition();
  const want = (kind: SourceKind) => !selector.type || selector.type === kind;
  const [web, dataSources, files] = await Promise.all([
    want("web") ? listCrawlSourcesForCollection(collectionSlug) : Promise.resolve([]),
    want("curated") || want("dataset") || want("push")
      ? listDataSourcesForCollection(collectionSlug)
      : Promise.resolve([]),
    want("file")
      ? listUploadedFilesForCollection(collectionSlug, { limit: 500 })
      : Promise.resolve([]),
  ]);
  if (want("web")) out.web = web.map((s) => s.id);
  if (want("file")) out.file = files.map((f) => f.id);
  for (const d of dataSources) {
    if (d.kind === "curated" && want("curated")) out.curated.push(d.id);
    else if (d.kind === "dataset" && want("dataset")) out.dataset.push(d.id);
    else if (d.kind === "push" && want("push")) out.push.push(d.id);
  }
  return out;
}

/**
 * Run a bulk op across a mixed selection. Each sub-command owns its own RBAC +
 * audit (matching the established `bulkDeleteSourceRowsAction` pattern); this
 * gate fails fast if the caller can't update the collection. Failures are
 * tallied, never fatal, so a partial result is the normal outcome for a mixed
 * batch (e.g. a paused web source can't be re-run).
 */
export async function bulkSourceCatalogCommand(
  authz: AuthzContext,
  collectionSlug: string,
  input: { op: "reindex" | "delete"; selector: BulkSourceSelector },
): Promise<BulkSourceCatalogResult> {
  authz.require("update", "Collection");
  const part = await resolvePartition(collectionSlug, input.selector);
  let ok = 0;
  let failed = 0;
  let skipped = 0;

  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      ok += 1;
    } catch {
      failed += 1;
    }
  };

  if (input.op === "delete") {
    // Files batch through one selector-scoped delete; other kinds fan out.
    if (part.file.length > 0) {
      try {
        const { deleted } = await bulkDeleteFilesCommand(authz, collectionSlug, {
          ids: part.file,
        });
        ok += deleted;
        failed += part.file.length - deleted;
      } catch {
        failed += part.file.length;
      }
    }
    for (const id of part.web) await run(() => deleteSourceStandaloneCommand(authz, id));
    for (const id of part.curated) await run(() => deleteCuratedSourceCommand(authz, id));
    for (const id of part.dataset) await run(() => deleteDatasetSourceCommand(authz, id));
    for (const id of part.push) await run(() => deletePushSourceCommand(authz, id));
  } else {
    // reindex: web re-crawl (force), files re-ingest, datasets re-pull. Curated
    // and push have no source to re-fetch from — counted as skipped.
    for (const id of part.web)
      await run(() => triggerRunCommand(authz, collectionSlug, id, { force: true }));
    for (const id of part.file) await run(() => reingestFileCommand(authz, collectionSlug, id));
    for (const id of part.dataset) await run(() => triggerDatasetPullCommand(authz, id));
    skipped += part.curated.length + part.push.length;
  }

  return { ok, failed, skipped };
}
