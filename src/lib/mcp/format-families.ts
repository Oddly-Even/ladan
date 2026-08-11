/**
 * LLM-friendly document-format families for the `filters.formats` search axis.
 * Callers say `["pdf"]`, never raw MIME strings — the family maps to the
 * concrete `source_document.mime_type` values at the SQL layer. The lists are
 * internal constants (safe to interpolate as SQL literals) and deliberately
 * cover only types the ingest paths actually write.
 */
export const FORMAT_FAMILIES = {
  pdf: ["application/pdf"],
  word: [
    "application/msword",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ],
  excel: [
    "application/vnd.ms-excel",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "text/csv",
  ],
  powerpoint: [
    "application/vnd.ms-powerpoint",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ],
  html: ["text/html", "application/xhtml+xml"],
  markdown: ["text/markdown"],
  text: ["text/plain"],
} as const;

export type FormatFamily = keyof typeof FORMAT_FAMILIES;

export const FORMAT_FAMILY_VALUES = Object.keys(FORMAT_FAMILIES) as [
  FormatFamily,
  ...FormatFamily[],
];

/** Distinct MIME types matching any of the requested families. */
export function mimeTypesForFormats(formats: readonly FormatFamily[]): string[] {
  const out = new Set<string>();
  for (const f of formats) for (const mime of FORMAT_FAMILIES[f]) out.add(mime);
  return [...out];
}
