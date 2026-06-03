/**
 * Project the `published_at` / `modified_at` signals out of the
 * enricher-built `source_document.metadata` jsonb. Surfaced to MCP clients via
 * `_meta["ladan.publishedAt"]` / `"ladan.modifiedAt"` on each
 * `search_knowledge` resource block — gives the LLM a real publish/modify
 * date instead of having to guess from `ladan.crawledAt` (which is "when
 * Ladan fetched", not "when the page changed").
 *
 * Resolution order is highest-confidence first: explicit `article:*`
 * meta tags > schema.org JSON-LD > Dublin Core. We DO NOT pull from
 * URL slugs (some Sitevision news URLs embed the date, but it's a slug
 * convention, not metadata) — keeps the contract honest.
 *
 * Date strings are returned verbatim — the page emits e.g. "2024-06-13"
 * for Dublin Core and ISO-8601 with timezone for `article:*` / JSON-LD.
 * Both shapes are unambiguous date-leaning; the LLM handles the format
 * difference fine. We don't normalise.
 */

import { FEED_PROVIDER } from "@/lib/crawler/feed/types";

export type PageDates = {
  publishedAt: string | null;
  modifiedAt: string | null;
};

const EMPTY: PageDates = { publishedAt: null, modifiedAt: null };

export function extractPageDates(metadata: unknown): PageDates {
  if (!metadata || typeof metadata !== "object") return EMPTY;
  const m = metadata as Record<string, unknown>;

  // Feed entries carry the publish/updated dates from the feed itself
  // (top-level `published`/`updated`, normalized to ISO at parse). These are
  // authoritative — prefer them over any HTML enricher signal.
  if (m.provider === FEED_PROVIDER) {
    const published = stringField(m, "published");
    return {
      publishedAt: published,
      modifiedAt: stringField(m, "updated") ?? published,
    };
  }

  const article = asObject(m.article);
  const jsonLdArticle = asObject(asObject(m.jsonLd)?.article);
  const dcterms = asObject(m.dcterms);

  const publishedAt =
    stringField(article, "publishedAt") ?? stringField(jsonLdArticle, "publishedAt") ?? null;

  const modifiedAt =
    stringField(article, "modifiedAt") ??
    stringField(jsonLdArticle, "modifiedAt") ??
    stringField(dcterms, "modified") ??
    null;

  return { publishedAt, modifiedAt };
}

/**
 * The single sortable/filterable content date written to
 * `source_document.effective_date` at ingest. Prefers the freshest content
 * signal the enricher extracted (`modifiedAt`, then `publishedAt`) so the
 * temporal `search_knowledge` filter and the recent-changes feed rank by when
 * the *content* changed, not when Ladan happened to fetch it. Falls back to
 * `fetchedAt` (crawls), then `updatedAt`, then now — so the column is never
 * null on a fresh write. `modifiedAt` is preferred over `publishedAt` because
 * it has wider coverage (Dublin Core `dcterms:modified` only feeds the modified
 * slot) and is always ≥ the publish date.
 */
export function computeEffectiveDate(
  metadata: unknown,
  fallback: { fetchedAt?: Date | null; updatedAt?: Date | null },
): Date {
  return (
    contentDateFromMetadata(metadata) ?? fallback.fetchedAt ?? fallback.updatedAt ?? new Date()
  );
}

/**
 * The explicit content date the enricher extracted, or null when the page
 * carries no date signal. Use this (not `computeEffectiveDate`) on the
 * unchanged-content refresh path: there, a null must LEAVE `effective_date`
 * alone rather than fall back to the fetch time — otherwise every refresh
 * sweep would bump an unmodified page's date to "now" and it would look
 * perpetually fresh.
 */
export function contentDateFromMetadata(metadata: unknown): Date | null {
  const { modifiedAt, publishedAt } = extractPageDates(metadata);
  return parseLooseDate(modifiedAt) ?? parseLooseDate(publishedAt);
}

/**
 * Parse the verbatim date strings the enricher stores — ISO-8601 with timezone
 * (`article:*` / JSON-LD) or bare `YYYY-MM-DD` (Dublin Core). Both go through
 * `Date` cleanly; anything unparseable returns null so the caller falls back.
 */
function parseLooseDate(value: string | null): Date | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function asObject(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
}

function stringField(obj: Record<string, unknown> | undefined, key: string): string | null {
  if (!obj) return null;
  const v = obj[key];
  return typeof v === "string" && v.trim().length > 0 ? v : null;
}
