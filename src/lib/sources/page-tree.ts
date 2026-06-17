/**
 * Virtual filesystem over crawled documents: each http(s) `external_id` maps to
 * a path of percent-decoded segments rooted at the host, and web pages get a
 * `.md` extension (`https://www.foo.com/bar/baz` → `www.foo.com/bar/baz.md`).
 * The browse route compares decoded paths instead of reconstructing URLs, so
 * percent-encoded names round-trip exactly through links built by `browseHref`.
 *
 * Lives in its own db-free module (like `data-sources/folder-tree.ts`) so the
 * mapping is unit-testable without the `db` client.
 */

export type BrowseDocKind =
  | "e_service"
  | "web_page"
  | "file"
  | "feed_entry"
  | "curated"
  | "manual_upload"
  | "push";

export type BrowseDoc = {
  id: string;
  externalId: string;
  kind: BrowseDocKind;
  title: string | null;
  /** `metadata.provider` — discriminates e.g. DCAT datasets within `feed_entry`. */
  provider: string | null;
  /** Owning data source's slug — required to place curated/push docs in the tree. */
  sourceSlug: string | null;
  /** `source_document.path` — the folder hierarchy for push docs (null otherwise). */
  path: string[] | null;
  fetchedAt: Date | null;
  modifiedAt: Date | null;
};

export type BrowseFolder = { type: "folder"; name: string; itemCount: number };
export type BrowseFile = { type: "file"; name: string; doc: BrowseDoc };

export type BrowseListing = { folders: BrowseFolder[]; files: BrowseFile[] };

/**
 * Decoded fs paths keyed by their `\x1f`-joined segments (the repo's
 * established unreachable separator). Duplicate URLs (http/https, trailing
 * slash, same URL in two data sources) collapse to one entry; the freshest
 * `fetchedAt` wins.
 */
export type BrowseIndex = Map<string, { path: string[]; doc: BrowseDoc }>;

const SEP = "\x1f";

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * Map a document to its virtual path, or `null` when `external_id` is not an
 * http(s) URL (push/manual_upload docs are out of scope). Query strings and
 * fragments stay inside the last segment — crawled URLs don't carry them.
 */
export function fsPathOf(doc: Pick<BrowseDoc, "externalId" | "kind">): string[] | null {
  const match = /^https?:\/\/(.+)$/i.exec(doc.externalId);
  if (!match) return null;
  const segments = match[1]!.replace(/\/+$/, "").split("/").map(decodeSegment);
  segments[0] = segments[0]!.toLowerCase();
  if (segments[0] === "") return null;
  const isWebPage = doc.kind !== "file";
  if (segments.length === 1) {
    // Host root: a page needs a file name under the host folder.
    segments.push(isWebPage ? "index.md" : "index");
  } else if (isWebPage) {
    segments[segments.length - 1] += ".md";
  }
  return segments;
}

/**
 * Collection-relative virtual path for a curated (OKF) document. Curated
 * `external_id`s are bundle concept ids (not http URLs), so `fsPathOf` can't map
 * them. The source slug is part of the path because a collection may hold
 * several curated sources that share concept ids:
 *   `curated/<source-slug>/<concept-id>.md`.
 * Used by both the DCAT catalog (which prefixes the collection slug) and the
 * DCAT changelog (which stores the path collection-relative).
 */
export function curatedDcatPath(sourceSlug: string, conceptId: string): string[] {
  const segments = conceptId.split("/").map(decodeSegment);
  segments[segments.length - 1] += ".md";
  return ["curated", sourceSlug, ...segments];
}

/** Drop path separators (incl. the index's `\x1f` sentinel) from a free-text name. */
function sanitizeSegment(name: string): string {
  const trimmed = name.replace(/[/\\\x1f]+/g, "-").trim();
  return trimmed || "untitled";
}

/**
 * Collection-relative virtual path for an uploaded file (`manual_upload`). These
 * have no http(s) `external_id` and no folder path, so they hang flat under one
 * reserved top-level segment keyed by their file name: `files/<file-name>`.
 */
export function filesPath(name: string): string[] {
  return ["files", sanitizeSegment(name)];
}

/**
 * Collection-relative virtual path for a pushed document. Push docs carry a
 * `path[]` folder hierarchy and a title, scoped under the owning source so two
 * push sources sharing a path can't collide: `push/<source-slug>/<…path>/<title>`.
 */
export function pushPath(sourceSlug: string, path: string[], title: string): string[] {
  return ["push", sourceSlug, ...path.map(sanitizeSegment), sanitizeSegment(title)];
}

/** Map a document to its virtual path, or `null` when it can't be placed. */
function pathForDoc(doc: BrowseDoc): string[] | null {
  switch (doc.kind) {
    case "curated":
      // Curated concept ids aren't http(s)-keyed; place them source-scoped (same
      // mapping the DCAT files surface uses).
      return doc.sourceSlug ? curatedDcatPath(doc.sourceSlug, doc.externalId) : null;
    case "manual_upload":
      return filesPath(doc.title ?? doc.externalId);
    case "push":
      return doc.sourceSlug
        ? pushPath(doc.sourceSlug, doc.path ?? [], doc.title ?? doc.externalId)
        : null;
    default:
      return fsPathOf(doc);
  }
}

/** Append a short id fragment to the leaf, preserving any extension. */
function disambiguateLeaf(path: string[], id: string): string[] {
  const leaf = path[path.length - 1]!;
  const dot = leaf.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [leaf.slice(0, dot), leaf.slice(dot)] : [leaf, ""];
  return [...path.slice(0, -1), `${stem} (${id.slice(0, 8)})${ext}`];
}

export function buildBrowseIndex(docs: BrowseDoc[]): BrowseIndex {
  const index: BrowseIndex = new Map();
  for (const doc of docs) {
    let path = pathForDoc(doc);
    if (!path) continue;
    let key = path.join(SEP);
    // Uploaded files / push docs share a flat-by-name namespace, so two distinct
    // docs can map to the same leaf — keep both by suffixing the leaf with a
    // short id fragment. http/curated paths keep URL/concept dedup (same path =
    // same logical doc; freshest `fetchedAt` wins).
    const clash = index.get(key);
    if (clash && clash.doc.id !== doc.id && (doc.kind === "manual_upload" || doc.kind === "push")) {
      path = disambiguateLeaf(path, doc.id);
      key = path.join(SEP);
    }
    const existing = index.get(key);
    if (!existing || (doc.fetchedAt?.getTime() ?? 0) > (existing.doc.fetchedAt?.getTime() ?? 0)) {
      index.set(key, { path, doc });
    }
  }
  return index;
}

/**
 * Entries directly inside `dirPath`. Folder `itemCount` is the number of
 * distinct virtual paths underneath (matches what dedup makes visible, which
 * can be lower than the raw doc count). Returns `null` when a non-root
 * directory has no entries — virtual directories only exist via descendants.
 */
export function listDirectory(index: BrowseIndex, dirPath: string[]): BrowseListing | null {
  const folderCounts = new Map<string, number>();
  const files: BrowseFile[] = [];
  for (const { path, doc } of index.values()) {
    if (path.length <= dirPath.length) continue;
    if (!dirPath.every((segment, i) => path[i] === segment)) continue;
    const name = path[dirPath.length]!;
    if (path.length === dirPath.length + 1) {
      files.push({ type: "file", name, doc });
    } else {
      folderCounts.set(name, (folderCounts.get(name) ?? 0) + 1);
    }
  }
  if (dirPath.length > 0 && folderCounts.size === 0 && files.length === 0) return null;
  const folders: BrowseFolder[] = [...folderCounts]
    .map(([name, itemCount]) => ({ type: "folder" as const, name, itemCount }))
    .sort((a, b) => a.name.localeCompare(b.name, "sv"));
  files.sort((a, b) => a.name.localeCompare(b.name, "sv"));
  return { folders, files };
}

export function resolveFile(index: BrowseIndex, path: string[]): BrowseDoc | null {
  return index.get(path.join(SEP))?.doc ?? null;
}

export function browseHref(slug: string, segments: string[]): string {
  const tail = segments.map(encodeURIComponent).join("/");
  return `/collections/${slug}/browse${tail ? `/${tail}` : ""}`;
}
