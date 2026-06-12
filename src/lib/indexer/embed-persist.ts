/**
 * Shared "chunk → embed (Tier-1 cache) → persist source_document" step.
 *
 * Two callers need exactly this sequence and must not drift apart:
 *   1. the live crawl fan-out (`process-run.ts` `embedPageForModel`), once per
 *      (page, linked collection+model), and
 *   2. sub-scope backfill (`crawl-sources.ts` `createSubScopeForCollection`),
 *      which replays a parent crawl's already-fetched pages into a narrower
 *      collection without re-fetching.
 *
 * The embed call only populates the global content-addressed Tier-1 cache;
 * vectors land in the per-collection Tier-2 tables when the reconcile worker
 * runs. So an identical (model, text) is embedded by the API at most once —
 * backfill into a same-model collection costs nothing.
 */
import type { EmbeddingModelV3 } from "@ai-sdk/provider";
import type { DetectorMatch, PageDateSources } from "@oddly-even/kravla";
import { loadConfig } from "@/lib/config";
import { logger } from "@/lib/logger";
import type { embeddingModel } from "@/lib/db/schema";
import type { CallPhase, ProviderKind, UsageAttribution } from "@/lib/usage/types";
import { rowToEmbeddingPricing } from "@/lib/usage/pricing";
import { recordLlmUsage } from "@/lib/usage/recorder";
import { withLlmSpan } from "@/lib/usage/with-llm-span";
import { splitText } from "@/lib/indexer/chunking";
import { embedAllCached } from "@/lib/indexer/embed-cached";
import { persistPage, type PersistResult } from "@/lib/indexer/persistence";
import { maskedTextOrNull, maskPii } from "@/lib/pii/scan";
import { getPiiSafeSet } from "@/lib/pii/safe-list";

const config = loadConfig();
const log = logger.child({ mod: "embed-persist" });

/**
 * Everything about the destination (collection, data_source, embedding model,
 * provider) the embed+persist step needs. Mirrors `process-run`'s
 * `ResolvedModel` so the crawl wrapper passes it straight through.
 */
export type EmbedTarget = {
  collectionId: string;
  dataSourceId: string;
  model: typeof embeddingModel.$inferSelect;
  providerKind: ProviderKind;
  embedder: EmbeddingModelV3;
};

export type EmbedAndPersistInput = {
  page: {
    url: string;
    title: string | null;
    rawText: string;
    contentHash: Buffer;
    etag: string | null;
    lastModified: string | null;
    /** kravla-normalized content dates (full ISO 8601 UTC), straight off `CrawlPage`. */
    publishedAt: string | null;
    modifiedAt: string | null;
    dateSources: PageDateSources | null;
    metadata?: Record<string, unknown> | null;
    detectedPlatforms?: DetectorMatch[];
  };
  /**
   * Short per-field views (e.g. Open ePlatform name+category) embedded
   * alongside `rawText` for better recall on short queries.
   */
  extraChunks?: string[];
  target: EmbedTarget;
  /**
   * Usage-ledger phase + crawlRunId. Backfill reuses `"crawl-embed"` (the
   * content embedded IS crawl content) with no crawlRunId, so its zero-cost
   * cache hits stay attributable to the collection.
   */
  phase: CallPhase;
  crawlRunId?: string;
  abortSignal?: AbortSignal;
  force?: boolean;
};

/**
 * Label to prepend to every chunk so the embedding carries the page's entity
 * context. Prefers the extracted page title; falls back to the URL hostname
 * when extraction returned no title (listing pages, sitemaps).
 */
export function chunkHeaderLabel(title: string | null, url: string): string {
  const trimmed = title?.trim();
  if (trimmed) return trimmed;
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

export async function embedAndPersistPage(input: EmbedAndPersistInput): Promise<PersistResult> {
  const { page, target } = input;
  const chunkHeader = `# ${chunkHeaderLabel(page.title, page.url)}\n\n`;
  if (page.rawText.length > config.CRAWL_LARGE_PAGE_TEXT_WARN_CHARS) {
    log.warn(
      {
        url: page.url,
        chars: page.rawText.length,
        warnChars: config.CRAWL_LARGE_PAGE_TEXT_WARN_CHARS,
      },
      "large page text will be embedded in windows",
    );
  }

  // The masking step of the pipeline (docs/personal-data.md): chunks and
  // embeddings derive from the masked variant, `rawText` persists unmodified,
  // and `maskedText` lands on the row (NULL when masking changed nothing).
  // Because every caller routes through here — live crawl, sub-scope
  // backfill, pii:remask — replaying a page re-masks it under the current
  // PII_MASK_KINDS.
  const safe = await getPiiSafeSet();
  const maskedText = maskedTextOrNull(page.rawText, undefined, safe);
  const splitInputs = [
    maskedText ?? page.rawText,
    ...(input.extraChunks ?? []).map((c) => maskPii(c, undefined, safe)),
  ];
  const chunkLists = await Promise.all(
    splitInputs.map((text) =>
      splitText(text, {
        chunkSize: target.model.chunkSize,
        chunkOverlap: target.model.chunkOverlap,
      }),
    ),
  );
  const chunks = chunkLists.flat().map((c) => chunkHeader + c);

  const attribution: Omit<UsageAttribution, "phase"> = {
    crawlRunId: input.crawlRunId ?? null,
    collectionId: target.collectionId,
  };

  const result = await withLlmSpan(input.phase, async () => {
    const embedResult = await embedAllCached(
      chunks,
      target.embedder,
      { modelKey: target.model.seq, passagePrefix: target.model.passagePrefix },
      input.phase,
      attribution,
      {
        abortSignal: input.abortSignal,
        batchSize: config.CRAWL_EMBED_BATCH_SIZE,
      },
    );
    await recordLlmUsage({
      kind: "embed",
      provider: target.providerKind,
      modelKind: "embedding",
      modelId: target.model.id,
      modelName: target.model.modelName,
      pricing: rowToEmbeddingPricing(target.model),
      tokens: { inputTokens: embedResult.inputTokens },
      latencyMs: embedResult.latencyMs,
      attribution: { phase: input.phase, ...attribution },
    });
    return embedResult;
  });
  // The embed populated Tier-1; vectors land in Tier-2 via reconcile.
  void result;

  return persistPage({
    collectionId: target.collectionId,
    dataSourceId: target.dataSourceId,
    crawlRunId: input.crawlRunId,
    page: {
      url: page.url,
      title: page.title,
      rawText: page.rawText,
      maskedText,
      contentHash: page.contentHash,
      etag: page.etag,
      lastModified: page.lastModified,
      publishedAt: page.publishedAt,
      modifiedAt: page.modifiedAt,
      dateSources: page.dateSources,
      metadata: page.metadata ?? null,
      detectedPlatforms: page.detectedPlatforms ?? [],
    },
    chunks,
    embeddingModelId: target.model.id,
    force: input.force,
  });
}
