/**
 * Shared mapping between the `PageType` ceiling (the partition used by the
 * Tier-2 derived embedding tables) and the `source_document.kind` values it
 * covers. Promoted out of `tools/list-recent-changes.ts` so the metadata-listing
 * tools (`list_recent_changes`, `browse_documents`, `get_document`) all agree on
 * the correspondence.
 *
 * Keep in sync with `desiredRowsForTuple` in
 * `src/lib/reconcile/reconcile-tuple.ts` — the reconcile worker uses the same
 * grouping (`file` spans crawled files + manual uploads; `document` is push).
 */
import type { PageType } from "@/lib/db/chunk-embedding-tables";

export type SourceDocumentKind =
  | "e_service"
  | "web_page"
  | "file"
  | "manual_upload"
  | "push"
  | "feed_entry"
  | "curated";

/**
 * Page-type literals accepted by the operator config ceiling and the per-call
 * `types` filter on the metadata-listing tools. Mirrors `PAGE_TYPES` from
 * `chunk-embedding-tables` as a Zod-friendly tuple.
 */
export const PAGE_TYPE_VALUES = [
  "e_service",
  "web_page",
  "file",
  "document",
  "feed_entry",
  "curated",
] as const satisfies readonly PageType[];

/** Map a set of `PageType`s to the `source_document.kind` values they cover. */
export function kindsForTypes(types: PageType[]): SourceDocumentKind[] {
  const kinds = new Set<SourceDocumentKind>();
  for (const t of types) {
    if (t === "e_service") kinds.add("e_service");
    else if (t === "web_page") kinds.add("web_page");
    else if (t === "feed_entry") kinds.add("feed_entry");
    else if (t === "curated") kinds.add("curated");
    else if (t === "file") {
      kinds.add("file");
      kinds.add("manual_upload");
    } else kinds.add("push");
  }
  return [...kinds];
}

/** Reverse of `kindsForTypes` — the `PageType` a stored document kind maps to. */
export function pageTypeForKind(kind: SourceDocumentKind): PageType {
  switch (kind) {
    case "e_service":
      return "e_service";
    case "web_page":
      return "web_page";
    case "file":
    case "manual_upload":
      return "file";
    case "push":
      return "document";
    case "feed_entry":
      return "feed_entry";
    case "curated":
      return "curated";
  }
}
