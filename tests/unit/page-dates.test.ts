/**
 * Unit coverage for the page-date projection helpers. Pure functions — no DB.
 * `computeEffectiveDate` / `contentDateFromMetadata` back the temporal
 * `search_knowledge` filter (`source_document.effective_date`), so the
 * resolution order and the "no signal → null" contract are load-bearing.
 */
import { describe, expect, it } from "vitest";
import {
  computeEffectiveDate,
  contentDateFromMetadata,
  extractPageDates,
} from "@/lib/mcp/page-dates";

describe("extractPageDates", () => {
  it("resolves modified highest-confidence first: article > json-ld > dublin core", () => {
    expect(
      extractPageDates({
        article: { modifiedAt: "2026-03-01T00:00:00Z" },
        jsonLd: { article: { modifiedAt: "2026-02-01T00:00:00Z" } },
        dcterms: { modified: "2026-01-01" },
      }).modifiedAt,
    ).toBe("2026-03-01T00:00:00Z");
  });

  it("returns nulls for non-object or date-less metadata", () => {
    expect(extractPageDates(null)).toEqual({ publishedAt: null, modifiedAt: null });
    expect(extractPageDates({ keywords: ["x"] })).toEqual({ publishedAt: null, modifiedAt: null });
  });
});

describe("contentDateFromMetadata", () => {
  it("prefers modifiedAt over publishedAt and parses both ISO date and date-time", () => {
    expect(
      contentDateFromMetadata({
        article: { publishedAt: "2026-01-01T00:00:00Z", modifiedAt: "2026-02-02T00:00:00Z" },
      }),
    ).toEqual(new Date("2026-02-02T00:00:00Z"));
    // Bare Dublin Core date (no time) still parses.
    expect(contentDateFromMetadata({ dcterms: { modified: "2026-06-13" } })).toEqual(
      new Date("2026-06-13"),
    );
  });

  it("returns null when there is no parseable date signal", () => {
    expect(contentDateFromMetadata({ article: { modifiedAt: "not-a-date" } })).toBeNull();
    expect(contentDateFromMetadata(undefined)).toBeNull();
  });
});

describe("computeEffectiveDate", () => {
  it("uses the metadata content date when present", () => {
    const fetchedAt = new Date("2026-12-31T00:00:00Z");
    expect(
      computeEffectiveDate({ article: { modifiedAt: "2026-02-02T00:00:00Z" } }, { fetchedAt }),
    ).toEqual(new Date("2026-02-02T00:00:00Z"));
  });

  it("falls back to fetchedAt, then updatedAt, when metadata carries no date", () => {
    const fetchedAt = new Date("2026-05-05T00:00:00Z");
    const updatedAt = new Date("2026-06-06T00:00:00Z");
    expect(computeEffectiveDate({ legacy: {} }, { fetchedAt, updatedAt })).toEqual(fetchedAt);
    expect(computeEffectiveDate(null, { updatedAt })).toEqual(updatedAt);
  });
});
