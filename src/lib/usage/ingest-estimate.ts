/**
 * Pre-ingest cost estimation — the "price tag before the corpus build" that
 * lets an operator see what indexing a source will roughly cost BEFORE they
 * commit, instead of discovering it on the /costs page afterwards.
 *
 * Two bases, in preference order:
 *
 *  1. **History** — this deployment's own `usage_event` ledger. Crawl pages
 *     are priced from `crawl-embed`/`crawl-file-embed` cost summed over the
 *     runs' `crawl_run.pages_count`; uploads from per-file
 *     `file-ingest-embed` cost against `uploaded_file.size_bytes`, grouped by
 *     mime. The baseline reflects the actual models, chunking, and content
 *     mix this deployment runs — no price sheet duplicated.
 *  2. **Heuristic** — with too little history, projected tokens (per-mime
 *     text-yield ranges, or a tokens-per-page band for crawls) are priced
 *     forward against the target collection's embedding models via their
 *     operator-entered `input_price_per_million`.
 *
 * Either way the answer is a RANGE, never a point — content variance is real
 * and the honest move is to say so. With no priced path at all (unpriced
 * models AND no priced history) `cost` is null, never a guess: the UI shows
 * the projected text volume and a "set a price" hint instead.
 *
 * Number math (not the ledger's bigint) is deliberate: these are estimates
 * rendered to two decimals, not billing rows.
 */
import { and, eq, gte, inArray, isNotNull, isNull } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  collection,
  collectionEmbeddingModel,
  crawlRun,
  embeddingModel,
  uploadedFile,
  usageEvent,
} from "@/lib/db/schema";
import { TABULAR_MIME_TYPES } from "@/lib/files/tabular";
import { listCapStatuses } from "@/lib/usage/cost-caps";

export const INGEST_BASELINE_WINDOW_DAYS = 30;

/** History below these floors is noise, not a baseline. */
const MIN_HISTORY_PAGES = 20;
const MIN_HISTORY_FILES_PER_MIME = 5;

/** Spread applied around a historical average — content variance is real. */
const HISTORY_RANGE = { low: 0.6, high: 1.6 } as const;

/**
 * Heuristic tokens-per-page band for crawled HTML. Municipal pages cluster
 * in the hundreds of tokens; long guidance documents run to a few thousand.
 */
const CRAWL_TOKENS_PER_PAGE = { low: 250, high: 2500 } as const;

/**
 * Heuristic tokens-per-byte bands by mime — how much embeddable text a byte
 * of the container typically yields (chars/byte × ~¼ token/char). PDF bytes
 * are mostly layout (and scanned PDFs yield ~0); docx is zipped XML; plain
 * text is nearly all text.
 */
const TOKENS_PER_BYTE: Record<string, { low: number; high: number }> = {
  "application/pdf": { low: 0.002, high: 0.03 },
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": {
    low: 0.02,
    high: 0.12,
  },
  "text/markdown": { low: 0.15, high: 0.3 },
  "text/plain": { low: 0.15, high: 0.3 },
};

export type TokenRange = { low: number; high: number };
export type CostRange = { low: number; high: number; currency: string };

export type CapWarning = {
  scope: "embedding" | "total";
  /** Cap amount minus trailing-30d spend; ≤ 0 when the cap is already hit. */
  remaining: number;
  currency: string;
};

export type IngestEstimate = {
  basis: "history" | "heuristic";
  /** Pages (crawl) or files (upload) behind the history baseline; 0 for heuristic. */
  samples: number;
  windowDays: number;
  tokens: TokenRange;
  cost: CostRange | null;
  /** Models in the pricing set without operator-entered pricing. */
  unpricedModels: number;
  capWarning: CapWarning | null;
};

export type CrawlIngestEstimateInput = {
  /** In-scope page count from the probe (sitemap count, else sample discovery). */
  pages: number;
  collectionSlug?: string | null;
};

export type FileMeta = { mime: string; sizeBytes: number };

export type FileTypeEstimate = {
  mime: string;
  files: number;
  bytes: number;
  /** csv/xlsx — ingested as queryable datasets, not chunked/embedded. */
  tabular: boolean;
  basis: "history" | "heuristic" | "tabular";
  samples: number;
  tokens: TokenRange | null;
  cost: CostRange | null;
};

export type FileIngestEstimate = {
  perType: FileTypeEstimate[];
  totalFiles: number;
  totalBytes: number;
  tokens: TokenRange;
  cost: CostRange | null;
  windowDays: number;
  unpricedModels: number;
  capWarning: CapWarning | null;
};

// ---------------------------------------------------------------------------
// Crawl
// ---------------------------------------------------------------------------

export async function estimateCrawlIngest(
  input: CrawlIngestEstimateInput,
): Promise<IngestEstimate> {
  const pages = clampCount(input.pages, 1_000_000);
  const [history, pricing] = await Promise.all([
    crawlHistoryBaseline(),
    loadPricingSet(input.collectionSlug ?? null),
  ]);

  let estimate: Omit<IngestEstimate, "capWarning">;
  if (history && history.pages >= MIN_HISTORY_PAGES) {
    estimate = {
      basis: "history",
      samples: history.pages,
      windowDays: INGEST_BASELINE_WINDOW_DAYS,
      tokens: spread(history.tokensPerPage * pages),
      cost:
        history.costPerPage !== null
          ? costRange(history.costPerPage * pages, history.currency!)
          : priceTokens(spread(history.tokensPerPage * pages), pricing),
      unpricedModels: pricing.unpriced,
    };
  } else {
    const tokens = {
      low: Math.round(pages * CRAWL_TOKENS_PER_PAGE.low),
      high: Math.round(pages * CRAWL_TOKENS_PER_PAGE.high),
    };
    estimate = {
      basis: "heuristic",
      samples: 0,
      windowDays: INGEST_BASELINE_WINDOW_DAYS,
      tokens,
      cost: priceTokens(tokens, pricing),
      unpricedModels: pricing.unpriced,
    };
  }

  return { ...estimate, capWarning: await capWarningFor(estimate.cost) };
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

export async function estimateFileIngest(
  files: FileMeta[],
  collectionSlug?: string | null,
): Promise<FileIngestEstimate> {
  const [history, pricing] = await Promise.all([
    fileHistoryBaseline(),
    loadPricingSet(collectionSlug ?? null),
  ]);

  const byMime = new Map<string, { files: number; bytes: number }>();
  for (const f of files) {
    const entry = byMime.get(f.mime) ?? { files: 0, bytes: 0 };
    entry.files += 1;
    entry.bytes += clampCount(f.sizeBytes, Number.MAX_SAFE_INTEGER);
    byMime.set(f.mime, entry);
  }

  const perType: FileTypeEstimate[] = [...byMime.entries()].map(([mime, agg]) => {
    if (TABULAR_MIME_TYPES.includes(mime)) {
      return {
        mime,
        files: agg.files,
        bytes: agg.bytes,
        tabular: true,
        basis: "tabular",
        samples: 0,
        tokens: null,
        cost: null,
      };
    }
    const mimeHistory = history.get(mime);
    if (mimeHistory && mimeHistory.files >= MIN_HISTORY_FILES_PER_MIME) {
      const tokens = spread(mimeHistory.tokensPerByte * agg.bytes);
      return {
        mime,
        files: agg.files,
        bytes: agg.bytes,
        tabular: false,
        basis: "history",
        samples: mimeHistory.files,
        tokens,
        cost:
          mimeHistory.costPerByte !== null
            ? costRange(mimeHistory.costPerByte * agg.bytes, mimeHistory.currency!)
            : priceTokens(tokens, pricing),
      };
    }
    const band = TOKENS_PER_BYTE[mime] ?? { low: 0.02, high: 0.2 };
    const tokens = {
      low: Math.round(agg.bytes * band.low),
      high: Math.round(agg.bytes * band.high),
    };
    return {
      mime,
      files: agg.files,
      bytes: agg.bytes,
      tabular: false,
      basis: "heuristic",
      samples: 0,
      tokens,
      cost: priceTokens(tokens, pricing),
    };
  });

  const embeddable = perType.filter((t) => t.tokens !== null);
  const tokens = {
    low: embeddable.reduce((acc, t) => acc + t.tokens!.low, 0),
    high: embeddable.reduce((acc, t) => acc + t.tokens!.high, 0),
  };
  const priced = perType.filter((t) => t.cost !== null);
  const currencies = new Set(priced.map((t) => t.cost!.currency));
  // Never sum across currencies — mixed baselines yield a null total while
  // the per-type rows keep their own numbers.
  const cost =
    priced.length > 0 && currencies.size === 1
      ? {
          low: round2ceil(priced.reduce((acc, t) => acc + t.cost!.low, 0)),
          high: round2ceil(priced.reduce((acc, t) => acc + t.cost!.high, 0)),
          currency: [...currencies][0]!,
        }
      : null;

  return {
    perType,
    totalFiles: files.length,
    totalBytes: perType.reduce((acc, t) => acc + t.bytes, 0),
    tokens,
    cost,
    windowDays: INGEST_BASELINE_WINDOW_DAYS,
    unpricedModels: pricing.unpriced,
    capWarning: await capWarningFor(cost),
  };
}

// ---------------------------------------------------------------------------
// Recorded actuals (Service builder review row)
// ---------------------------------------------------------------------------

/** Indexing (capex) phases — derived from the feature slicing, not re-listed. */
const INDEXING_PHASES = [
  "crawl-embed",
  "crawl-file-embed",
  "migrate-embed",
  "file-ingest-embed",
  "file-ingest-transcribe",
  "push-ingest-embed",
] as const;

export type RecordedIndexingCost = Array<{ currency: string; amount: number }>;

/**
 * All-time recorded indexing spend attributed to the given collections — the
 * "what did this corpus actually cost to build" figure. One entry per
 * currency (never summed across); empty when nothing priced has run.
 */
export async function recordedIndexingCost(collectionIds: string[]): Promise<RecordedIndexingCost> {
  if (collectionIds.length === 0) return [];
  const rows = await db
    .select({
      currency: usageEvent.costCurrency,
      total: usageEvent.costTotal,
    })
    .from(usageEvent)
    .where(
      and(
        inArray(usageEvent.callPhase, [...INDEXING_PHASES]),
        inArray(usageEvent.collectionId, collectionIds),
        isNotNull(usageEvent.costTotal),
        isNull(usageEvent.error),
      ),
    );
  const byCurrency = new Map<string, number>();
  for (const row of rows) {
    if (row.currency === null || row.total === null) continue;
    byCurrency.set(row.currency, (byCurrency.get(row.currency) ?? 0) + Number(row.total));
  }
  return [...byCurrency.entries()].map(([currency, amount]) => ({ currency, amount }));
}

// ---------------------------------------------------------------------------
// Baselines
// ---------------------------------------------------------------------------

type CrawlBaseline = {
  pages: number;
  tokensPerPage: number;
  costPerPage: number | null;
  currency: string | null;
};

/**
 * Deployment-wide cost/tokens per crawled page over the window: ledger spend
 * on the crawl phases divided by `pages_count` summed over the runs those
 * events belong to. Linked-file embeds amortize into the per-page figure —
 * history reflects what crawls actually cost here, files included.
 */
async function crawlHistoryBaseline(): Promise<CrawlBaseline | null> {
  const since = windowStart();
  const events = await db
    .select({
      crawlRunId: usageEvent.crawlRunId,
      currency: usageEvent.costCurrency,
      total: usageEvent.costTotal,
      inputTokens: usageEvent.inputTokens,
    })
    .from(usageEvent)
    .where(
      and(
        inArray(usageEvent.callPhase, ["crawl-embed", "crawl-file-embed"]),
        gte(usageEvent.ts, since),
        isNotNull(usageEvent.crawlRunId),
        isNull(usageEvent.error),
      ),
    );
  if (events.length === 0) return null;

  const runIds = [...new Set(events.map((e) => e.crawlRunId!))];
  const runs = await db
    .select({ id: crawlRun.id, pages: crawlRun.pagesCount })
    .from(crawlRun)
    .where(inArray(crawlRun.id, runIds));
  const pages = runs.reduce((acc, r) => acc + r.pages, 0);
  if (pages === 0) return null;

  const tokens = events.reduce((acc, e) => acc + e.inputTokens, 0);
  // Dominant priced currency wins; cost stays null when nothing is priced.
  const costByCurrency = new Map<string, number>();
  for (const e of events) {
    if (e.currency === null || e.total === null) continue;
    costByCurrency.set(e.currency, (costByCurrency.get(e.currency) ?? 0) + Number(e.total));
  }
  const dominant = [...costByCurrency.entries()].sort((a, b) => b[1] - a[1])[0] ?? null;

  return {
    pages,
    tokensPerPage: tokens / pages,
    costPerPage: dominant ? dominant[1] / pages : null,
    currency: dominant ? dominant[0] : null,
  };
}

type FileBaseline = {
  files: number;
  tokensPerByte: number;
  costPerByte: number | null;
  currency: string | null;
};

/**
 * Per-mime cost/tokens per byte from `file-ingest-embed` events joined to
 * their uploaded files. Aggregated per file first so multi-batch embeds of
 * one file count its bytes once.
 */
async function fileHistoryBaseline(): Promise<Map<string, FileBaseline>> {
  const since = windowStart();
  const rows = await db
    .select({
      fileId: usageEvent.uploadedFileId,
      mime: uploadedFile.mimeType,
      sizeBytes: uploadedFile.sizeBytes,
      currency: usageEvent.costCurrency,
      total: usageEvent.costTotal,
      inputTokens: usageEvent.inputTokens,
    })
    .from(usageEvent)
    .innerJoin(uploadedFile, eq(uploadedFile.id, usageEvent.uploadedFileId))
    .where(
      and(
        eq(usageEvent.callPhase, "file-ingest-embed"),
        gte(usageEvent.ts, since),
        isNull(usageEvent.error),
      ),
    );

  type PerFile = {
    mime: string;
    bytes: number;
    tokens: number;
    cost: number;
    currency: string | null;
  };
  const perFile = new Map<string, PerFile>();
  for (const row of rows) {
    if (row.fileId === null) continue;
    const entry = perFile.get(row.fileId) ?? {
      mime: row.mime,
      bytes: row.sizeBytes,
      tokens: 0,
      cost: 0,
      currency: null,
    };
    entry.tokens += row.inputTokens;
    if (row.currency !== null && row.total !== null) {
      entry.cost += Number(row.total);
      entry.currency = row.currency;
    }
    perFile.set(row.fileId, entry);
  }

  type MimeAgg = {
    files: number;
    bytes: number;
    tokens: number;
    costByCurrency: Map<string, { cost: number; bytes: number }>;
  };
  const byMime = new Map<string, MimeAgg>();
  for (const file of perFile.values()) {
    if (file.bytes <= 0) continue;
    const agg = byMime.get(file.mime) ?? {
      files: 0,
      bytes: 0,
      tokens: 0,
      costByCurrency: new Map(),
    };
    agg.files += 1;
    agg.bytes += file.bytes;
    agg.tokens += file.tokens;
    if (file.currency !== null) {
      const c = agg.costByCurrency.get(file.currency) ?? { cost: 0, bytes: 0 };
      c.cost += file.cost;
      c.bytes += file.bytes;
      agg.costByCurrency.set(file.currency, c);
    }
    byMime.set(file.mime, agg);
  }

  const result = new Map<string, FileBaseline>();
  for (const [mime, agg] of byMime) {
    const dominant =
      [...agg.costByCurrency.entries()].sort((a, b) => b[1].cost - a[1].cost)[0] ?? null;
    result.set(mime, {
      files: agg.files,
      tokensPerByte: agg.tokens / agg.bytes,
      costPerByte: dominant ? dominant[1].cost / dominant[1].bytes : null,
      currency: dominant ? dominant[0] : null,
    });
  }
  return result;
}

// ---------------------------------------------------------------------------
// Pricing set + cap headroom
// ---------------------------------------------------------------------------

type PricingSet = {
  /** Sum of input prices per million across priced models — ingest embeds once per model. */
  priced: Array<{ inputPerMillion: number; currency: string }>;
  unpriced: number;
};

/**
 * The embedding models a new source in this collection would be embedded
 * for: the collection's `active`/`building` links, or — with no collection
 * decided yet — the deployment's default model.
 */
async function loadPricingSet(collectionSlug: string | null): Promise<PricingSet> {
  let models: Array<{ pricingCurrency: string | null; inputPricePerMillion: string | null }>;
  if (collectionSlug) {
    models = await db
      .select({
        pricingCurrency: embeddingModel.pricingCurrency,
        inputPricePerMillion: embeddingModel.inputPricePerMillion,
      })
      .from(collectionEmbeddingModel)
      .innerJoin(collection, eq(collection.id, collectionEmbeddingModel.collectionId))
      .innerJoin(embeddingModel, eq(embeddingModel.id, collectionEmbeddingModel.embeddingModelId))
      .where(
        and(
          eq(collection.slug, collectionSlug),
          inArray(collectionEmbeddingModel.role, ["active", "building"]),
        ),
      );
  } else {
    models = await db
      .select({
        pricingCurrency: embeddingModel.pricingCurrency,
        inputPricePerMillion: embeddingModel.inputPricePerMillion,
      })
      .from(embeddingModel)
      .where(eq(embeddingModel.isDefault, true));
  }
  const priced = models
    .filter((m) => m.pricingCurrency !== null && m.inputPricePerMillion !== null)
    .map((m) => ({
      inputPerMillion: Number(m.inputPricePerMillion),
      currency: m.pricingCurrency!,
    }));
  return { priced, unpriced: models.length - priced.length };
}

/**
 * Price a token range forward against the pricing set. Multi-model
 * collections embed every chunk once per model, so priced models sum —
 * unless they disagree on currency, in which case the answer is null
 * (never summed across currencies).
 */
function priceTokens(tokens: TokenRange, pricing: PricingSet): CostRange | null {
  if (pricing.priced.length === 0) return null;
  const currencies = new Set(pricing.priced.map((p) => p.currency));
  if (currencies.size > 1) return null;
  const perMillion = pricing.priced.reduce((acc, p) => acc + p.inputPerMillion, 0);
  return {
    low: round2floor((tokens.low / 1_000_000) * perMillion),
    high: round2ceil((tokens.high / 1_000_000) * perMillion),
    currency: [...currencies][0]!,
  };
}

/**
 * Flag when the estimate's high end eats into what's left under the
 * `embedding` or `total` cap (rolling 30 days, same currency). Informational
 * only — enforcement stays in `assertCostCapAllows` at spend time.
 */
async function capWarningFor(cost: CostRange | null): Promise<CapWarning | null> {
  if (cost === null || cost.high <= 0) return null;
  const statuses = await listCapStatuses();
  for (const scope of ["embedding", "total"] as const) {
    const cap = statuses.find((s) => s.scope === scope && s.currency === cost.currency);
    if (!cap) continue;
    const remaining = cap.amount - cap.spend;
    if (cost.high >= remaining) {
      return { scope, remaining: Math.max(0, round2floor(remaining)), currency: cap.currency };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function windowStart(): Date {
  return new Date(Date.now() - INGEST_BASELINE_WINDOW_DAYS * 24 * 60 * 60 * 1000);
}

function clampCount(n: number, max: number): number {
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(Math.floor(n), max);
}

function spread(center: number): TokenRange {
  return {
    low: Math.round(center * HISTORY_RANGE.low),
    high: Math.round(center * HISTORY_RANGE.high),
  };
}

/** History-basis cost range: the spread applied without token rounding. */
function costRange(center: number, currency: string): CostRange {
  return {
    low: round2floor(center * HISTORY_RANGE.low),
    high: round2ceil(center * HISTORY_RANGE.high),
    currency,
  };
}

/**
 * Floor/ceil at cents so a range never rounds into a false point estimate.
 * The epsilon absorbs binary-float drift (0.2 × 1.6 = 0.32000000000000006
 * must ceil to 0.32, not 0.33).
 */
function round2floor(v: number): number {
  return Math.floor(v * 100 + 1e-9) / 100;
}
function round2ceil(v: number): number {
  return Math.ceil(v * 100 - 1e-9) / 100;
}
