/**
 * Slugify a human name into a URL/identifier-safe slug: NFKD-fold accents,
 * lowercase, collapse non-alphanumerics to single hyphens, trim leading/trailing
 * hyphens, cap at 80 chars. Returns `fallback` when the input slugifies to empty
 * (e.g. an all-emoji name). Matches the `CollectionSlugSchema` shape in
 * `src/lib/schemas/collection.ts`.
 */
export function slugify(name: string, fallback = ""): string {
  const slug = name
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return slug || fallback;
}
