import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  collection,
  collectionSource,
  crawlSource,
  dataSource,
  embeddingModel,
  sourceDocument,
} from "@/lib/db/schema";
import { getActiveConfigRegistry } from "@/lib/config-engine/active-registry";
import { normalizeForLookup, compareScopes, type ScopeRelationship } from "./normalize-url";
import type { ScopeCheckResponse, SourceMatch } from "@/lib/schemas/scope-check";

export async function scopeCheckForUrl(input: {
  url: string;
  collectionSlug?: string;
}): Promise<ScopeCheckResponse> {
  const normalized = normalizeForLookup(input.url);

  if (!normalized) {
    return {
      input: { url: input.url, normalized: null },
      targetModel: null,
      sameModel: { pagesUnderPrefix: 0, exact: null, ancestor: null, descendants: [] },
      otherModels: { pagesUnderPrefix: 0, matches: [] },
    };
  }

  // Display names + crawl settings come from the active document; the row
  // supplies the operational pin (embedding_model_id) and is the fallback.
  const registry = await getActiveConfigRegistry();
  const modelDisplayName = (modelId: string, fallback: string): string =>
    (registry.activeVersion ? registry.embeddingModels.byId.get(modelId)?.name : undefined) ??
    fallback;

  // Look up target collection + its embedding model
  let targetModel: { id: string; name: string } | null = null;
  let targetCollectionId: string | null = null;
  let targetEmbeddingModelId: string | null = null;

  if (input.collectionSlug) {
    const [target] = await db
      .select({
        id: collection.id,
        embeddingModelId: collection.embeddingModelId,
        modelName: embeddingModel.name,
      })
      .from(collection)
      .innerJoin(embeddingModel, eq(embeddingModel.id, collection.embeddingModelId))
      .where(eq(collection.slug, input.collectionSlug))
      .limit(1);

    if (target) {
      targetModel = {
        id: target.embeddingModelId,
        name: modelDisplayName(target.embeddingModelId, target.modelName),
      };
      targetCollectionId = target.id;
      targetEmbeddingModelId = target.embeddingModelId;
    }
  }

  // Find candidate sources by hostname. We normalize both sides at compare time.
  // Use ILIKE on the hostname portion to find candidates sharing the same host.
  const hostnamePattern = `%://${normalized.hostname}/%`;
  const hostnamePatternRoot = `%://${normalized.hostname}`;

  const candidates = await db
    .select({
      id: crawlSource.id,
      url: crawlSource.url,
      crawlType: crawlSource.crawlType,
      depth: crawlSource.depth,
      crawlScope: crawlSource.crawlScope,
      refreshIntervalMinutes: crawlSource.refreshIntervalMinutes,
    })
    .from(crawlSource)
    .where(
      sql`(${crawlSource.url} ilike ${hostnamePattern} OR ${crawlSource.url} ilike ${hostnamePatternRoot})`,
    );

  // For each candidate, determine scope relationship and embedding model alignment
  type CandidateWithMeta = {
    id: string;
    url: string;
    crawlType: "crawl" | "sitemap" | "open_eplatform" | "feed";
    depth: number;
    crawlScope: "depth_limited" | "path_prefix";
    refreshIntervalMinutes: number;
    relationship: Exclude<ScopeRelationship, "disjoint">;
    linkedHere: boolean;
    embeddingModelId: string | null;
    embeddingModelName: string | null;
    isOrphan: boolean;
  };

  const related: CandidateWithMeta[] = [];

  const overlayCrawl = (c: (typeof candidates)[number]) => {
    const e = registry.activeVersion ? registry.crawlSources.byId.get(c.id) : undefined;
    return {
      crawlType: e?.crawlType ?? c.crawlType,
      depth: e?.depth ?? c.depth,
      crawlScope: e?.crawlScope ?? c.crawlScope,
      refreshIntervalMinutes: e?.refreshIntervalMinutes ?? c.refreshIntervalMinutes,
    };
  };

  for (const c of candidates) {
    const rel = compareScopes(input.url, c.url);
    if (rel === "disjoint") continue;

    // Find what embedding model(s) this source is linked to
    const links = await db
      .select({
        collectionId: collectionSource.collectionId,
        embeddingModelId: collection.embeddingModelId,
        embeddingModelName: embeddingModel.name,
      })
      .from(collectionSource)
      .innerJoin(collection, eq(collection.id, collectionSource.collectionId))
      .innerJoin(embeddingModel, eq(embeddingModel.id, collection.embeddingModelId))
      .where(eq(collectionSource.crawlSourceId, c.id));

    const isOrphan = links.length === 0;
    const linkedHere = targetCollectionId
      ? links.some((l) => l.collectionId === targetCollectionId)
      : false;

    if (isOrphan) {
      related.push({
        ...c,
        ...overlayCrawl(c),
        relationship: rel,
        linkedHere,
        embeddingModelId: null,
        embeddingModelName: null,
        isOrphan: true,
      });
    } else {
      // A source may be linked to multiple collections with potentially
      // different models. Group by model — pick the first one for display.
      const uniqueModels = new Map<string, string>();
      for (const l of links) {
        uniqueModels.set(
          l.embeddingModelId,
          modelDisplayName(l.embeddingModelId, l.embeddingModelName),
        );
      }
      for (const [modelId, modelName] of uniqueModels) {
        related.push({
          ...c,
          ...overlayCrawl(c),
          relationship: rel,
          linkedHere,
          embeddingModelId: modelId,
          embeddingModelName: modelName,
          isOrphan: false,
        });
      }
    }
  }

  // Count pages for each source
  const sourceIds = [...new Set(related.map((r) => r.id))];
  const pageCountBySource = new Map<string, number>();
  if (sourceIds.length > 0) {
    const counts = await db
      .select({
        sourceId: dataSource.crawlSourceId,
        count: sql<number>`count(*)::int`,
      })
      .from(sourceDocument)
      .innerJoin(dataSource, eq(dataSource.id, sourceDocument.dataSourceId))
      .where(inArray(dataSource.crawlSourceId, sourceIds))
      .groupBy(dataSource.crawlSourceId);
    for (const row of counts) {
      if (row.sourceId) pageCountBySource.set(row.sourceId, row.count);
    }
  }

  // Count pages under the URL prefix (global)
  const normalizedBase = `${normalized.origin}${normalized.pathname}`;
  const [prefixCount] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(sourceDocument)
    .where(
      sql`(${sourceDocument.externalId} = ${normalizedBase} OR ${sourceDocument.externalId} LIKE ${normalizedBase + "/%"})`,
    );

  // Also try with www. prefix and http:// for broader matching
  const wwwBase = `https://www.${normalized.hostname}${normalized.pathname}`;
  const httpBase = `http://${normalized.hostname}${normalized.pathname}`;
  const httpWwwBase = `http://www.${normalized.hostname}${normalized.pathname}`;

  const [extraPrefixCount] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(sourceDocument)
    .where(
      sql`(
        ${sourceDocument.externalId} = ${wwwBase} OR ${sourceDocument.externalId} LIKE ${wwwBase + "/%"} OR
        ${sourceDocument.externalId} = ${httpBase} OR ${sourceDocument.externalId} LIKE ${httpBase + "/%"} OR
        ${sourceDocument.externalId} = ${httpWwwBase} OR ${sourceDocument.externalId} LIKE ${httpWwwBase + "/%"}
      )`,
    );

  const totalPagesUnderPrefix = (prefixCount?.count ?? 0) + (extraPrefixCount?.count ?? 0);

  // Split into sameModel vs otherModels
  function toMatch(r: CandidateWithMeta): SourceMatch {
    return {
      id: r.id,
      url: r.url,
      crawlType: r.crawlType,
      depth: r.depth,
      crawlScope: r.crawlScope,
      refreshIntervalMinutes: r.refreshIntervalMinutes,
      pagesIndexed: pageCountBySource.get(r.id) ?? 0,
      linkedHere: r.linkedHere,
    };
  }

  const sameModelItems = related.filter(
    (r) => r.isOrphan || !targetEmbeddingModelId || r.embeddingModelId === targetEmbeddingModelId,
  );
  const otherModelItems = related.filter(
    (r) => !r.isOrphan && targetEmbeddingModelId && r.embeddingModelId !== targetEmbeddingModelId,
  );

  // Deduplicate same-model items by source id (a source may appear once per model)
  const seenSame = new Set<string>();
  const dedupedSame = sameModelItems.filter((r) => {
    if (seenSame.has(r.id)) return false;
    seenSame.add(r.id);
    return true;
  });

  const sameModelExact = dedupedSame.find((r) => r.relationship === "exact") ?? null;
  // compareScopes(input, candidate) returns "ancestor" when the INPUT is
  // broader — but the API's `sameModel.ancestor` means "an existing source
  // that covers the input" (candidate is broader). So swap the filters:
  // "descendant" from compareScopes → candidate is the ancestor (covers input)
  // "ancestor" from compareScopes → candidate is a descendant (input covers it)
  const sameModelAncestors = dedupedSame.filter((r) => r.relationship === "descendant");
  const sameModelAncestor =
    sameModelAncestors.sort((a, b) => {
      const la = normalizeForLookup(a.url)?.pathname.length ?? 0;
      const lb = normalizeForLookup(b.url)?.pathname.length ?? 0;
      return lb - la;
    })[0] ?? null;
  const sameModelDescendants = dedupedSame.filter((r) => r.relationship === "ancestor").slice(0, 5);

  // Pages under prefix for same-model sources only
  const sameModelSourceIds = new Set(dedupedSame.map((r) => r.id));
  let sameModelPagesUnderPrefix = 0;
  if (sameModelSourceIds.size > 0) {
    const ids = [...sameModelSourceIds];
    const [count] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(sourceDocument)
      .innerJoin(dataSource, eq(dataSource.id, sourceDocument.dataSourceId))
      .where(
        and(
          inArray(dataSource.crawlSourceId, ids),
          sql`(${sourceDocument.externalId} = ${normalizedBase} OR ${sourceDocument.externalId} LIKE ${normalizedBase + "/%"})`,
        ),
      );
    sameModelPagesUnderPrefix = count?.count ?? 0;
  }

  const otherModelPagesUnderPrefix = totalPagesUnderPrefix - sameModelPagesUnderPrefix;

  return {
    input: { url: input.url, normalized: normalizedBase },
    targetModel,
    sameModel: {
      pagesUnderPrefix: sameModelPagesUnderPrefix,
      exact: sameModelExact ? toMatch(sameModelExact) : null,
      ancestor: sameModelAncestor ? toMatch(sameModelAncestor) : null,
      descendants: sameModelDescendants.map(toMatch),
    },
    otherModels: {
      pagesUnderPrefix: Math.max(0, otherModelPagesUnderPrefix),
      matches: otherModelItems.slice(0, 10).map((r) => ({
        ...toMatch(r),
        relationship:
          r.relationship === "ancestor"
            ? ("descendant" as const)
            : r.relationship === "descendant"
              ? ("ancestor" as const)
              : r.relationship,
        embeddingModelName: r.embeddingModelName ?? "unknown",
      })),
    },
  };
}
