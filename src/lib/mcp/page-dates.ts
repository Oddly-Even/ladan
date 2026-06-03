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
