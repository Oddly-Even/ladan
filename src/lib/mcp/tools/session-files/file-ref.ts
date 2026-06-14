/**
 * Composite file-id format for file-workbench tools.
 *
 * Wire shape: `{slug}#{uuid}` — e.g. `employees.docx#a1b2c3d4-...` or
 * `stod-for-opentelemetry-loggning.md#420da566-...`. The slug half is a
 * normalized, ASCII-only, lower-case rendering of the filename:
 * diacritics stripped via NFKD, whitespace + non-`[a-z0-9_.-]` chars
 * collapsed to `-`, length-capped at ~80 chars while preserving the file
 * extension where possible.
 *
 * Why composite: bare UUIDs are opaque in chat-UI tool-call traces — a user
 * who uploaded three files can't tell which file_id the LLM picked for `qa`.
 * Encoding a recognizable slug into the identifier makes the call args
 * legible without requiring client-side mapping or LLM cooperation beyond
 * faithful string echo.
 *
 * Why slug (not raw filename): raw filenames break copy-paste (spaces,
 * non-ASCII chars) and inflate length. Slugifying gets us a stable
 * ASCII-only handle that still resembles the original filename. The
 * untouched name lives on `uploaded_file.name` and surfaces separately in
 * tool responses for human display.
 *
 * Why this specific shape:
 *   - Literal `#` immediately before a UUID-shaped suffix is unambiguous —
 *     the slug normalization strips any `#` from the name half so there's
 *     no ambiguity in parsing.
 *   - The UUID stays unguessable (122 bits); id-guessing attacks remain
 *     infeasible even given the filename hint.
 *   - The slug is integrity-checked server-side against
 *     `slugifyName(uploaded_file.name)`. Mismatch → reject.
 */
import { z } from "zod";

export type FileRef = { uuid: string; name: string };

/**
 * The UUID must be at the very end, preceded by a literal `#`. Anchored on
 * `$` so we don't match UUIDs in the middle of a longer string.
 */
const COMPOSITE_RE = /^(.+)#([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

const SLUG_MAX = 80;

export class FileRefParseError extends Error {
  constructor(raw: string) {
    super(
      `file_id must be the composite '{slug}#{uuid}' returned by ingest_urls / list_files (got: '${raw.slice(0, 80)}${raw.length > 80 ? "…" : ""}')`,
    );
    this.name = "FileRefParseError";
  }
}

/**
 * Lowercase + ASCII + dash-collapsed rendering of a filename. Idempotent:
 * `slugifyName(slugifyName(x)) === slugifyName(x)`. Preserves the last
 * `.`-delimited extension when possible so `.md` / `.docx` / `.pdf`
 * remain visible.
 */
export function slugifyName(name: string): string {
  const normalized = name
    .normalize("NFKD")
    // strip combining marks (gives å→a, ö→o, é→e, etc.)
    .replace(/[\u0300-\u036f]/g, "");

  const lastDot = normalized.lastIndexOf(".");
  const hasExt = lastDot > 0 && lastDot < normalized.length - 1;
  const base = hasExt ? normalized.slice(0, lastDot) : normalized;
  const ext = hasExt ? normalized.slice(lastDot + 1) : "";

  const slugify = (s: string): string =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9_.-]+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^[-.]+|[-.]+$/g, "");

  const slugBase = slugify(base);
  const slugExt = slugify(ext);

  if (slugBase.length === 0 && slugExt.length === 0) return "file";

  const dot = slugExt.length > 0 ? "." : "";
  const reserved = slugExt.length + dot.length;
  const allowedBase = Math.max(0, SLUG_MAX - reserved);
  const truncatedBase = slugBase.slice(0, allowedBase);

  const out = `${truncatedBase}${dot}${slugExt}`;
  return out.length > 0 ? out : "file";
}

export function parseFileRef(raw: string): FileRef {
  const match = COMPOSITE_RE.exec(raw);
  if (!match) throw new FileRefParseError(raw);
  return { name: match[1]!, uuid: match[2]!.toLowerCase() };
}

/** Non-throwing variant: returns the parsed ref, or null when `raw` isn't a composite. */
export function tryParseFileRef(raw: string): FileRef | null {
  const match = COMPOSITE_RE.exec(raw);
  return match ? { name: match[1]!, uuid: match[2]!.toLowerCase() } : null;
}

export function buildFileRef(uuid: string, name: string): string {
  return `${slugifyName(name)}#${uuid}`;
}

/**
 * Normalize a filename for equality comparison. Goes through the same
 * slugify pipeline as `buildFileRef` so the integrity check is symmetric:
 * the composite the LLM presents is compared slug-vs-slug against the
 * stored filename, surviving NFC/NFD roundtrips, case shifts, and any
 * LLM-side filename whitespace/punctuation tweaks.
 */
export function normalizeName(s: string): string {
  return slugifyName(s);
}

/**
 * Build a file_id schema whose validation message names the right discovery tool
 * for the surface. Session-file tools point at `ingest_urls / list_files`;
 * collection-dataset tools point at `list_datasets` — so a model that guessed a
 * bare filename is steered to the tool that actually returns a valid composite,
 * not the wrong family.
 */
export function fileRefSchema(source: string) {
  return z.string().refine((s) => COMPOSITE_RE.test(s), {
    message: `file_id must be the composite '{slug}#{uuid}' returned by ${source}`,
  });
}

/** Session-file file_id (workbench, audio): discovered via ingest_urls / list_files. */
export const FileRefSchema = fileRefSchema("ingest_urls / list_files");
