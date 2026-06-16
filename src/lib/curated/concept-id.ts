/**
 * OKF concept-id rules. A "concept id" is a curated document's bundle path with
 * the `.md` suffix removed (`services/permits/building.md` → `services/permits/building`).
 * It is the document's identity: it becomes `source_document.external_id`, its
 * directory segments become `source_document.path[]`, and it is the target of
 * internal OKF links.
 *
 * These rules are STRICTER than the generic push `path[]` segment validation
 * because a concept id doubles as a filesystem path inside an exported/imported
 * bundle. We therefore also guard against path traversal (zip-slip), reserved
 * OKF filenames, and the `.md` suffix that callers sometimes include by mistake.
 *
 * Source: Open Knowledge Format v0.1 (`GoogleCloudPlatform/knowledge-catalog/okf/SPEC.md`).
 */

/** Reserved OKF filenames (without extension) — not valid as concept leaves. */
export const RESERVED_LEAVES: ReadonlySet<string> = new Set(["index", "log"]);

/** Upper bound on a concept id length — a generous filesystem-path ceiling. */
export const MAX_CONCEPT_ID_LENGTH = 1024;

export type ConceptIdParts = {
  /** All path segments, root-first, including the leaf. */
  segments: string[];
  /** The last segment — the filename stem, used as the title fallback. */
  leaf: string;
  /** The ancestor folder chain (segments without the leaf) → `source_document.path[]`. */
  dir: string[];
};

/**
 * Validate an OKF concept id and split it into parts. Throws an Error with an
 * operator-readable message on any violation; returns the parts on success.
 */
export function validateConceptId(raw: string): ConceptIdParts {
  if (typeof raw !== "string" || raw.length === 0) {
    throw new Error("concept id must be a non-empty string");
  }
  if (raw.length > MAX_CONCEPT_ID_LENGTH) {
    throw new Error(`concept id exceeds ${MAX_CONCEPT_ID_LENGTH} characters`);
  }
  if (raw.includes("\\")) {
    throw new Error("concept id must use forward slashes, not backslashes");
  }
  if (/[\x00-\x1f]/.test(raw)) {
    throw new Error("concept id must not contain control characters");
  }
  if (raw.startsWith("/")) {
    throw new Error("concept id must be bundle-relative (no leading slash)");
  }
  if (/\.md$/i.test(raw)) {
    throw new Error("concept id must not include the .md suffix");
  }
  const segments = raw.split("/");
  for (const seg of segments) {
    if (seg === "") {
      throw new Error("concept id must not contain empty path segments or a trailing slash");
    }
    if (seg === "." || seg === "..") {
      throw new Error("concept id must not contain '.' or '..' path segments");
    }
  }
  const leaf = segments[segments.length - 1]!;
  if (RESERVED_LEAVES.has(leaf.toLowerCase())) {
    throw new Error(`"${leaf}" is a reserved OKF filename and cannot be a concept id`);
  }
  return { segments, leaf, dir: segments.slice(0, -1) };
}

/** True if `raw` is a valid concept id (non-throwing wrapper). */
export function isValidConceptId(raw: string): boolean {
  try {
    validateConceptId(raw);
    return true;
  } catch {
    return false;
  }
}

/** The bundle file path for a concept id: `<conceptId>.md`. */
export function bundlePathForConceptId(conceptId: string): string {
  return `${conceptId}.md`;
}

/**
 * Derive a concept id from a bundle file path. Strips a single leading `./`,
 * collapses redundant separators, requires a `.md` extension, then validates.
 * Throws for reserved files (`index.md`/`log.md`) — callers should skip those
 * via `isReservedBundleFile` before importing.
 */
export function conceptIdFromBundlePath(path: string): string {
  const cleaned = path.replace(/^\.\//, "").replace(/\/{2,}/g, "/");
  if (!/\.md$/i.test(cleaned)) {
    throw new Error(`bundle file "${path}" is not a .md file`);
  }
  const conceptId = cleaned.replace(/\.md$/i, "");
  validateConceptId(conceptId);
  return conceptId;
}

/** True if a bundle path is a reserved OKF file (`index.md` or `log.md`) at any level. */
export function isReservedBundleFile(path: string): boolean {
  const cleaned = path.replace(/^\.\//, "").replace(/\/{2,}/g, "/");
  const leaf = cleaned.slice(cleaned.lastIndexOf("/") + 1).toLowerCase();
  return leaf === "index.md" || leaf === "log.md";
}
