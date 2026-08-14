/**
 * Per-kind resource handlers: how one bundle resource LANDS as ordinary Ladan
 * rows, and how its current local state is READ BACK for drift detection. Both
 * halves live together on purpose — the pair must stay consistent, and the
 * canonical they meet in (`./fingerprint`) is shared with the publisher's build.
 *
 * Two rules hold across every kind:
 *
 *  - **Offerings vs. materialized.** A `source-entry` installs a catalog OFFER;
 *    nothing is crawled. A curated document, space, eval pack, recipe, or tag
 *    IS materialized. A bundle never creates a grant, publishes a channel, or
 *    connects an integration — it produces raw material and the chain strip
 *    leads the operator onward.
 *  - **Membership is never divergence.** Local documents inside a bundle curated
 *    set, and local sources inside a bundle space, are expected. They are
 *    untouched by sweeps and never removed by bundle removal.
 */
import { and, eq, inArray } from "drizzle-orm";

import { db } from "@/lib/db/client";
import {
  catalogEntry,
  collection,
  dataSource,
  evalSet,
  recipe,
  sourceDocument,
  tagVocabulary,
} from "@/lib/db/schema";
import { loadCollectionBySlug, createCollection } from "@/lib/providers/collections";
import { createCuratedDataSourceForCollection } from "@/lib/data-sources/data-sources";
import { importCuratedBundle, serializeOkfDoc } from "@/lib/curated/okf";
import { bundlePathForConceptId } from "@/lib/curated/concept-id";
import { loadCuratedDocs } from "@/lib/data-sources/documents";
import { createEvalSet, getEvalSet, listQuestions, upsertQuestion } from "@/lib/eval/store";
import { upsertVocabulary } from "@/lib/tag-vocabulary";
import { invalidateRecipeCache } from "@/lib/recipes/store";
import { addResourceTags } from "@/lib/resource-tags";
import { slugify } from "@/lib/text/slug";
import type { BundleResourceKind, BundleTargetType } from "./types";
import { TARGET_TYPE_FOR_KIND } from "./types";
import { canonicalizeResource, type ResourceCanonical } from "./fingerprint";

/** Everything a handler needs that isn't in the resource itself. */
export type ApplyContext = {
  bundleId: string;
  bundleKey: string;
  /** Resolve `parent`'s landed target id — a `curated-doc` needs its set's. */
  targetIdFor(resourceKey: string): string | null;
  /** The OKF file body for a payload-backed resource. */
  readPayload(path: string): Promise<string>;
};

/** Where a resource landed, plus the canonical actually written. */
export type ApplyResult = {
  targetType: BundleTargetType;
  targetId: string;
  canonical: ResourceCanonical;
};

export type ResourceContent = {
  /** Inline `data` from the manifest, already parsed. */
  data?: unknown;
  /** Path under `payloads/`, when the kind is file-backed. */
  payload?: string;
  /** The resource key of the container this belongs to (`curated-doc`). */
  parent?: string;
};

function obj(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

const text = (v: unknown): string => (typeof v === "string" ? v : "");

/**
 * The content a resource declares, normalized to the object the canonicalizer
 * and the applier both take. For a payload-backed kind this reads the file.
 */
export async function resolveDeclaredContent(
  kind: BundleResourceKind,
  content: ResourceContent,
  ctx: Pick<ApplyContext, "readPayload">,
): Promise<Record<string, unknown>> {
  if (kind === "curated-doc") {
    const inline = obj(content.data);
    // A STAGED manifest already carries the file inline (see `inflateManifest`),
    // so review and adoption need no archive on disk.
    if (typeof inline.content === "string") return inline;
    if (!content.payload) throw new Error("a curated-doc resource must carry a payload path");
    return { ...inline, content: await ctx.readPayload(content.payload) };
  }
  return obj(content.data);
}

// ---------------------------------------------------------------------------
// Apply
// ---------------------------------------------------------------------------

/**
 * Write one resource. Idempotent: applying the same content twice is a no-op on
 * the row. Returns the landed target plus the canonical to record as the BASE
 * leg of the next three-way comparison.
 */
export async function applyResource(
  kind: BundleResourceKind,
  declared: Record<string, unknown>,
  ctx: ApplyContext,
  resource: { key: string; title: string },
): Promise<ApplyResult> {
  const canonical = canonicalizeResource(kind, declared);
  const targetType = TARGET_TYPE_FOR_KIND[kind];

  switch (kind) {
    case "recipe": {
      const id = text(declared.id) || slugify(text(declared.command), resource.key);
      const position = typeof declared.position === "number" ? declared.position : 1000;
      const values = {
        id,
        position,
        command: text(canonical.command),
        title: text(canonical.title),
        body: text(canonical.body),
        requiresTools: canonical.requiresTools as string[],
        deletedAt: null,
        source: "bundle" as const,
        bundleId: ctx.bundleId,
        updatedAt: new Date(),
      };
      await db.insert(recipe).values(values).onConflictDoUpdate({ target: recipe.id, set: values });
      invalidateRecipeCache();
      return { targetType, targetId: id, canonical };
    }

    case "source-entry": {
      // An OFFERING: the row appears in the källkatalog picker. Nothing is
      // crawled — installing the source stays the operator's deliberate act.
      const id = text(declared.id) || resource.key;
      const position = typeof declared.position === "number" ? declared.position : 1000;
      const values = {
        id,
        kind: canonical.kind as "feed" | "crawl" | "dataset",
        position,
        provider: text(canonical.provider),
        label: text(canonical.label),
        description: text(canonical.description),
        sectors: canonical.sectors as never,
        authority: (canonical.authority ?? null) as never,
        feedUrl: canonical.feedUrl as string | null,
        seedUrl: canonical.seedUrl as string | null,
        crawlType: (canonical.crawlType ?? null) as never,
        depth: canonical.depth as number | null,
        crawlScope: (canonical.crawlScope ?? null) as never,
        providerId: (canonical.providerId ?? null) as never,
        // Claiming a builtin id is a pure ownership transfer: the catalog was
        // never operator-editable, so there is nothing to conflict with.
        source: "bundle" as const,
        bundleId: ctx.bundleId,
        updatedAt: new Date(),
      };
      await db
        .insert(catalogEntry)
        .values(values)
        .onConflictDoUpdate({ target: catalogEntry.id, set: values });
      return { targetType, targetId: id, canonical };
    }

    case "tag-vocab": {
      const key = text(canonical.key) || slugify(text(canonical.label), resource.key);
      await upsertVocabulary([
        {
          key,
          label: text(canonical.label),
          description: (canonical.description as string | null) ?? null,
          facet: (canonical.facet ?? null) as never,
          status: "approved",
          source: "operator",
        },
      ]);
      const [row] = await db
        .select({ id: tagVocabulary.id })
        .from(tagVocabulary)
        .where(eq(tagVocabulary.key, key))
        .limit(1);
      return { targetType, targetId: row?.id ?? key, canonical };
    }

    case "space-blueprint": {
      const slug = text(canonical.slug);
      const existing = await loadCollectionBySlug(slug);
      // Minted with the deployment-default embedding model, like every
      // operator-created space.
      const target =
        existing ??
        (await createCollection({
          slug,
          name: text(canonical.name),
          audienceDescription: (canonical.audienceDescription as string | null) ?? undefined,
          exampleQuestions: canonical.exampleQuestions as string[],
        }));
      if (existing) {
        await db
          .update(collection)
          .set({
            name: text(canonical.name),
            audienceDescription: (canonical.audienceDescription as string | null) ?? null,
            exampleQuestions: canonical.exampleQuestions as string[],
          })
          .where(eq(collection.id, existing.id));
      }
      await stampBundleTag("collection", target.id, ctx.bundleKey);
      return { targetType, targetId: target.id, canonical };
    }

    case "curated-set": {
      const collectionSlug = text(canonical.collectionSlug);
      const col = await loadCollectionBySlug(collectionSlug);
      if (!col) {
        throw new Error(
          `curated set "${resource.key}" targets knowledge space "${collectionSlug}", which does not exist — include a space-blueprint for it`,
        );
      }
      const name = text(canonical.name);
      const [existing] = await db
        .select({ id: dataSource.id })
        .from(dataSource)
        .where(
          and(
            eq(dataSource.collectionId, col.id),
            eq(dataSource.kind, "curated"),
            eq(dataSource.name, name),
          ),
        )
        .limit(1);
      const id =
        existing?.id ?? (await createCuratedDataSourceForCollection(collectionSlug, { name })).id;
      await stampBundleTag("data_source", id, ctx.bundleKey);
      return { targetType, targetId: id, canonical };
    }

    case "curated-doc": {
      // Written by the batch path below (one OKF import per set), because a
      // per-document import would re-sweep the set on every document.
      throw new Error("curated-doc resources are applied per set via applyCuratedDocs");
    }

    case "eval-pack": {
      const collectionSlug = text(declared.collectionSlug);
      const col = collectionSlug ? await loadCollectionBySlug(collectionSlug) : null;
      if (!col) {
        throw new Error(
          `eval pack "${resource.key}" targets knowledge space "${collectionSlug}", which does not exist`,
        );
      }
      const existingId = text(ctx.targetIdFor(resource.key));
      const setId =
        existingId && (await getEvalSet(existingId))
          ? existingId
          : (
              await createEvalSet({
                collectionIds: [col.id],
                name: text(canonical.name),
                description: (canonical.description as string | null) ?? null,
                matchGrain: "document",
              })
            ).id;

      // Expected sources stay SYMBOLIC (`curated:<conceptId>`, `url:<href>`) and
      // are resolved to real ids at read time, so a pack installed before its
      // content still scores once the content arrives.
      const existingQuestions = new Map(
        (await listQuestions(setId)).map((q) => [q.query, q.id] as const),
      );
      for (const q of canonical.questions as {
        prompt: string;
        expectedAnswer: string | null;
        expectedSources: string[];
      }[]) {
        await upsertQuestion({
          id: existingQuestions.get(q.prompt) ?? null,
          evalSetId: setId,
          query: q.prompt,
          expectedSourceIds: [],
          expectedSources: q.expectedSources.map((ref) => ({ id: ref, label: ref })),
          referenceAnswer: q.expectedAnswer,
        });
      }
      return { targetType, targetId: setId, canonical };
    }
  }
}

/**
 * Apply every owned document of one curated set in a single OKF import, with the
 * sweep SCOPED to the ids this bundle owns. Documents the operator added to the
 * same set are membership and survive untouched.
 */
export async function applyCuratedDocs(
  dataSourceId: string,
  docs: { conceptId: string; content: string }[],
): Promise<Map<string, string>> {
  // Reuse the OKF importer verbatim rather than reimplementing upsert +
  // link reconcile: it is the same contract the operator's own import uses.
  const JSZip = (await import("jszip")).default;
  const zip = new JSZip();
  for (const doc of docs) zip.file(bundlePathForConceptId(doc.conceptId), doc.content);
  const bytes = await zip.generateAsync({ type: "uint8array" });

  const result = await importCuratedBundle(dataSourceId, bytes, {
    sweepScope: docs.map((d) => d.conceptId),
  });
  return new Map(result.upserted.map((u) => [u.conceptId, u.id] as const));
}

/** Visible provenance next to the invisible `bundle_resource` row. */
async function stampBundleTag(
  resourceType: "collection" | "data_source",
  resourceId: string,
  bundleKey: string,
): Promise<void> {
  await addResourceTags([
    {
      resourceType,
      resourceId,
      key: `bundle:${bundleKey}`,
      label: bundleKey,
      kind: "system",
    },
  ]);
}

// ---------------------------------------------------------------------------
// Read back (the LOCAL leg of the three-way comparison)
// ---------------------------------------------------------------------------

/**
 * Recompute a landed resource's canonical from the database. `null` means the
 * row is gone — the operator deleted it, which the engine respects as
 * `restorable` rather than reinstalling behind their back.
 */
export async function readLocalCanonical(
  kind: BundleResourceKind,
  targetId: string,
): Promise<ResourceCanonical | null> {
  switch (kind) {
    case "recipe": {
      const [row] = await db.select().from(recipe).where(eq(recipe.id, targetId)).limit(1);
      if (!row || row.deletedAt) return null;
      return canonicalizeResource(kind, row);
    }
    case "source-entry": {
      const [row] = await db
        .select()
        .from(catalogEntry)
        .where(eq(catalogEntry.id, targetId))
        .limit(1);
      return row ? canonicalizeResource(kind, row) : null;
    }
    case "tag-vocab": {
      const [row] = await db
        .select()
        .from(tagVocabulary)
        .where(eq(tagVocabulary.id, targetId))
        .limit(1);
      return row ? canonicalizeResource(kind, row) : null;
    }
    case "space-blueprint": {
      const [row] = await db.select().from(collection).where(eq(collection.id, targetId)).limit(1);
      return row ? canonicalizeResource(kind, row) : null;
    }
    case "curated-set": {
      const [row] = await db
        .select({ id: dataSource.id, name: dataSource.name, collectionId: dataSource.collectionId })
        .from(dataSource)
        .where(eq(dataSource.id, targetId))
        .limit(1);
      if (!row) return null;
      const [col] = await db
        .select({ slug: collection.slug })
        .from(collection)
        .where(eq(collection.id, row.collectionId))
        .limit(1);
      return canonicalizeResource(kind, { name: row.name, collectionSlug: col?.slug ?? "" });
    }
    case "curated-doc": {
      const [row] = await db
        .select({
          dataSourceId: sourceDocument.dataSourceId,
          externalId: sourceDocument.externalId,
        })
        .from(sourceDocument)
        .where(eq(sourceDocument.id, targetId))
        .limit(1);
      if (!row) return null;
      // Serialize through the SAME writer export uses, so a doc that only
      // round-tripped through Ladan never reads as edited.
      const docs = await loadCuratedDocs(row.dataSourceId);
      const doc = docs.find((d) => d.conceptId === row.externalId);
      return doc ? canonicalizeResource(kind, { content: serializeOkfDoc(doc) }) : null;
    }
    case "eval-pack": {
      const set = await getEvalSet(targetId);
      if (!set) return null;
      const questions = await listQuestions(targetId);
      return canonicalizeResource(kind, {
        name: set.name,
        description: set.description,
        questions: questions.map((q) => ({
          prompt: q.query,
          expectedAnswer: q.referenceAnswer,
          expectedSources: (q.expectedSources ?? []).map((s) => s.id),
        })),
      });
    }
  }
}

/**
 * Delete a landed resource — the pristine half of bundle removal. Containers
 * with local content are NEVER deleted here; the caller decides that, and the
 * default is to keep.
 */
export async function deleteResource(kind: BundleResourceKind, targetId: string): Promise<void> {
  switch (kind) {
    case "recipe":
      await db.delete(recipe).where(eq(recipe.id, targetId));
      invalidateRecipeCache();
      return;
    case "source-entry":
      await db.delete(catalogEntry).where(eq(catalogEntry.id, targetId));
      return;
    case "tag-vocab":
      await db.delete(tagVocabulary).where(eq(tagVocabulary.id, targetId));
      return;
    case "curated-doc":
      await db.delete(sourceDocument).where(eq(sourceDocument.id, targetId));
      return;
    case "eval-pack":
      await db.delete(evalSet).where(eq(evalSet.id, targetId));
      return;
    case "curated-set":
    case "space-blueprint":
      // Containers. Removal is preview-first and decided by the caller: a
      // container holding local content is kept, with only bundle-owned members
      // removed.
      return;
  }
}

/** Whether a container still holds content the bundle does not own. */
export async function containerHasLocalContent(
  kind: "curated-set" | "space-blueprint",
  targetId: string,
  ownedIds: string[],
): Promise<boolean> {
  if (kind === "curated-set") {
    const rows = await db
      .select({ id: sourceDocument.id })
      .from(sourceDocument)
      .where(eq(sourceDocument.dataSourceId, targetId));
    return rows.some((r) => !ownedIds.includes(r.id));
  }
  const rows = await db
    .select({ id: dataSource.id })
    .from(dataSource)
    .where(and(eq(dataSource.collectionId, targetId), inArray(dataSource.kind, ["curated"])));
  return rows.some((r) => !ownedIds.includes(r.id));
}
