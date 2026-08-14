/**
 * Per-kind canonicalizers — THE load-bearing piece of the three-way update
 * engine, and the one thing that must never fork.
 *
 * The engine compares three legs per resource: **base** (the snapshot recorded
 * at the last apply), **upstream** (the digest in the incoming manifest), and
 * **local** (recomputed from the DB right now). Those only compare if the
 * publisher's build, our apply, and our drift check all reduce content the same
 * way — so there is exactly ONE function per kind, used by all three. This is
 * the lesson already encoded in `grants/provision-fingerprint.ts`: the value you
 * STORE and the value you COMPARE come from the same helper, or they drift apart
 * by construction.
 *
 * Canonicals are deliberately narrow. They contain only what a bundle OWNS, so
 * membership never reads as divergence: a space's canonical carries the
 * collection's own fields, never its member sources; a curated set's carries the
 * container, never its document list.
 */
import { createHash } from "node:crypto";

import { canonicalJson } from "./manifest";
import type { BundleResourceKind } from "./types";

/** The canonical form of one owned resource. Shape is per kind; all are JSON. */
export type ResourceCanonical = Record<string, unknown>;

/** sha256 (hex) of a canonical — the value stored as base and compared as local. */
export function hashCanonical(canonical: ResourceCanonical): string {
  return createHash("sha256").update(canonicalJson(canonical)).digest("hex");
}

const sortedStrings = (v: unknown): string[] =>
  Array.isArray(v) ? [...v.map((x) => String(x))].sort() : [];

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const strOrNull = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const numOrNull = (v: unknown): number | null => (typeof v === "number" ? v : null);

function pick(source: unknown): Record<string, unknown> {
  return source && typeof source === "object" ? (source as Record<string, unknown>) : {};
}

/**
 * Reduce a resource's content — whether it came from a manifest's `data`, from a
 * payload file, or from the live DB — to the canonical the digest is taken over.
 *
 * Every caller MUST route through here. A kind's canonical omits ids, positions,
 * timestamps, and anything else that is placement rather than content.
 */
export function canonicalizeResource(
  kind: BundleResourceKind,
  content: unknown,
): ResourceCanonical {
  const c = pick(content);
  switch (kind) {
    case "recipe":
      return {
        command: str(c.command),
        title: str(c.title),
        body: str(c.body),
        requiresTools: sortedStrings(c.requiresTools),
      };

    case "source-entry":
      // Ordering (`position`) and the row id are placement, not content: a
      // catalog entry that only moved in the picker is not an update.
      return {
        kind: str(c.kind),
        provider: str(c.provider),
        label: str(c.label),
        description: str(c.description),
        sectors: sortedStrings(c.sectors),
        authority: strOrNull(c.authority),
        feedUrl: strOrNull(c.feedUrl),
        seedUrl: strOrNull(c.seedUrl),
        crawlType: strOrNull(c.crawlType),
        depth: numOrNull(c.depth),
        crawlScope: strOrNull(c.crawlScope),
        providerId: strOrNull(c.providerId),
      };

    case "tag-vocab":
      return {
        key: str(c.key),
        label: str(c.label),
        description: strOrNull(c.description),
        facet: strOrNull(c.facet),
      };

    case "curated-doc":
      // The verbatim OKF file — frontmatter and body together, exactly as the
      // bundle shipped it and exactly as export would write it back. Anything
      // finer would make a reordered frontmatter key read as an edit.
      return { content: str(c.content) };

    case "curated-set":
      // The container only. Its documents are separately owned `curated-doc`
      // resources, so adding a LOCAL document to a bundle set is membership, not
      // divergence, and never shows up here.
      return {
        name: str(c.name),
        collectionSlug: str(c.collectionSlug),
      };

    case "space-blueprint":
      // The collection's OWN fields. Member sources are membership — local
      // uploads and locally added sources inside a bundle space are expected.
      return {
        slug: str(c.slug),
        name: str(c.name),
        audienceDescription: strOrNull(c.audienceDescription),
        exampleQuestions: Array.isArray(c.exampleQuestions)
          ? c.exampleQuestions.map((q) => String(q))
          : [],
        tags: sortedStrings(c.tags),
      };

    case "eval-pack":
      return {
        name: str(c.name),
        description: strOrNull(c.description),
        questions: Array.isArray(c.questions)
          ? c.questions.map((q) => {
              const question = pick(q);
              return {
                prompt: str(question.prompt),
                expectedAnswer: strOrNull(question.expectedAnswer),
                // Symbolic refs (`curated:<key>`, `url:<href>`) — resolved to
                // real ids at apply and RE-resolved as content arrives, so the
                // canonical keeps the symbol, never the resolved id.
                expectedSources: sortedStrings(question.expectedSources),
              };
            })
          : [],
      };
  }
}

/** Canonicalize + hash in one step — what apply stores and the check recomputes. */
export function fingerprintResource(kind: BundleResourceKind, content: unknown): string {
  return hashCanonical(canonicalizeResource(kind, content));
}
