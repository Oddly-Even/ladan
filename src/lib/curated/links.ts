/**
 * OKF internal-link extraction. OKF links are plain GFM markdown links whose
 * target is another concept's bundle file — `[label](/abs/path.md)` (bundle-root
 * absolute, recommended) or `[label](./relative.md)` (relative to the linking
 * doc's directory). This module parses a doc's markdown to a GFM AST and returns
 * the link targets resolved to concept ids, plus the targets that look like
 * internal `.md` links but can't be resolved (escape the bundle root / invalid).
 *
 * Pure (no DB): existence of a resolved concept id in the corpus is checked by
 * the caller (`reconcileCuratedDocRelations` / the editor), which is what
 * distinguishes a "broken" link (resolves syntactically but no such doc) from an
 * "unresolvable" one. Broken links are tolerated everywhere (OKF requirement).
 *
 * Source: Open Knowledge Format v0.1.
 */
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import type { Root, RootContent } from "mdast";

import { isValidConceptId } from "./concept-id";

const processor = unified().use(remarkParse).use(remarkGfm);

export type OkfLinkExtract = {
  /** Unique target concept ids this doc links to (existence not checked here). */
  resolved: string[];
  /** Raw link targets that look like internal `.md` links but don't resolve. */
  unresolvable: string[];
};

/** A link target carries a scheme (http:, mailto:, etc.) or is protocol-relative. */
function isExternal(url: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith("//");
}

/**
 * Resolve a markdown link target to a concept id. Returns the concept id when it
 * resolves to a valid, in-bundle path; returns `{ unresolvable: raw }` when it
 * is an internal `.md` link that escapes the root or is otherwise invalid; and
 * `null` when the target is not an internal `.md` link at all (external, anchor,
 * non-`.md`) and should be ignored.
 */
export function resolveLinkTarget(
  rawUrl: string,
  selfConceptId: string,
): { conceptId: string } | { unresolvable: string } | null {
  const stripped = rawUrl.split("#")[0]!.split("?")[0]!;
  if (!stripped) return null; // pure anchor / query
  if (isExternal(stripped)) return null;
  if (!/\.md$/i.test(stripped)) return null;

  // Relative targets resolve against the linking doc's CONTAINING DIRECTORY, not
  // the concept id itself: from `a/b/c`, `./d.md` is `a/b/d`, not `a/b/c/d`.
  const baseDir = selfConceptId.split("/").slice(0, -1);
  const segments = stripped.startsWith("/")
    ? stripped.slice(1).split("/")
    : [...baseDir, ...stripped.split("/")];

  const out: string[] = [];
  for (const seg of segments) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (out.length === 0) return { unresolvable: rawUrl }; // escapes bundle root
      out.pop();
      continue;
    }
    out.push(seg);
  }
  const conceptId = out.join("/").replace(/\.md$/i, "");
  if (!conceptId || !isValidConceptId(conceptId)) return { unresolvable: rawUrl };
  return { conceptId };
}

function walk(node: Root | RootContent, visit: (url: string) => void): void {
  if (node.type === "link") visit(node.url);
  // `image` nodes carry their own url which is NOT an internal doc link — skip
  // it (do not recurse; images have no link children).
  if (node.type === "image") return;
  if ("children" in node && Array.isArray(node.children)) {
    for (const child of node.children) walk(child as RootContent, visit);
  }
}

/**
 * Rewrite every internal link in `markdown` that resolves to `fromConceptId`
 * (relative to `selfConceptId`) so it targets `toConceptId` as a bundle-root
 * absolute link, preserving any `#fragment`. Targeted string replacement on the
 * exact `](target)` tokens, so prose and formatting are untouched (no AST
 * re-serialization). Returns whether anything changed.
 */
export function rewriteOkfLinks(
  markdown: string,
  selfConceptId: string,
  fromConceptId: string,
  toConceptId: string,
): { changed: boolean; markdown: string } {
  const tree = processor.parse(markdown) as Root;
  const rawTargets = new Set<string>();
  walk(tree, (url) => {
    const r = resolveLinkTarget(url, selfConceptId);
    if (r && "conceptId" in r && r.conceptId === fromConceptId) rawTargets.add(url);
  });
  if (rawTargets.size === 0) return { changed: false, markdown };

  let out = markdown;
  for (const raw of rawTargets) {
    const hash = raw.includes("#") ? raw.slice(raw.indexOf("#")) : "";
    const replacement = `/${toConceptId}.md${hash}`;
    const esc = raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // Match the destination inside `](dest)` / `](dest "title")`, replacing only
    // the destination token (the lookahead keeps the closing paren / title).
    const re = new RegExp(`(\\]\\()${esc}(?=[)\\s])`, "g");
    out = out.replace(re, `$1${replacement}`);
  }
  return { changed: out !== markdown, markdown: out };
}

/**
 * Rewrite every internal OKF link in `markdown` (resolved relative to
 * `selfConceptId`) to an arbitrary href produced by `hrefFor(conceptId)`,
 * preserving any `#fragment`. Used by the read-only browse view to point
 * concept links at their browse URL instead of the bundle-root `.md` path,
 * which has no meaning outside the editor. Same targeted `](dest)` replacement
 * as `rewriteOkfLinks` — prose untouched, no AST re-serialization. External and
 * unresolvable links are left as-is.
 */
export function rewriteOkfLinksToHref(
  markdown: string,
  selfConceptId: string,
  hrefFor: (conceptId: string) => string,
): string {
  const tree = processor.parse(markdown) as Root;
  const replacements = new Map<string, string>();
  walk(tree, (url) => {
    const r = resolveLinkTarget(url, selfConceptId);
    if (!r || !("conceptId" in r)) return;
    const hash = url.includes("#") ? url.slice(url.indexOf("#")) : "";
    replacements.set(url, hrefFor(r.conceptId) + hash);
  });
  if (replacements.size === 0) return markdown;

  let out = markdown;
  for (const [raw, href] of replacements) {
    const esc = raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(\\]\\()${esc}(?=[)\\s])`, "g");
    out = out.replace(re, `$1${href}`);
  }
  return out;
}

export function extractOkfLinks(markdown: string, selfConceptId: string): OkfLinkExtract {
  const tree = processor.parse(markdown) as Root;
  const resolved = new Set<string>();
  const unresolvable = new Set<string>();
  walk(tree, (url) => {
    const r = resolveLinkTarget(url, selfConceptId);
    if (!r) return;
    if ("conceptId" in r) {
      if (r.conceptId !== selfConceptId) resolved.add(r.conceptId);
    } else {
      unresolvable.add(r.unresolvable);
    }
  });
  return { resolved: [...resolved], unresolvable: [...unresolvable] };
}
