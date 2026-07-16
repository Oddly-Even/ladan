/**
 * LLM enrichment for mode 04 — the suggest→hydrate discipline (space-setup
 * precedent): the generation schema is deliberately permissive, and NOTHING
 * the model wrote is trusted until `hydrateBriefEnrichment` re-resolves it
 * against the facts snapshot. Refs the model didn't get, numbers the facts
 * don't contain, or an empty headline all fail hydration — the templated
 * brief stands and no hallucinated routing can ever ship.
 */
import { z } from "zod";
import type { BriefEnrichment, BriefSegment } from "./types";
import type { BriefFactsSnapshot } from "./signature";

/**
 * What the model may return: a headline as text/ref pieces plus optional
 * one-sentence paragraph lead-ins. Refs name facts by the ids the prompt
 * handed out (`space:<slug>`, `q:<id>`, `gap:<id>`, `queue:delayed`).
 */
export const BriefEnrichmentSchema = z.object({
  headline: z
    .array(
      z.union([
        z.object({ text: z.string().min(1).max(160) }),
        z.object({ ref: z.string().min(1).max(120) }),
      ]),
    )
    .min(1)
    .max(8),
  p1Lead: z.string().max(220).optional(),
  p2Lead: z.string().max(220).optional(),
});

export type RawBriefEnrichment = z.infer<typeof BriefEnrichmentSchema>;

export type BriefRef = { label: string; href: string | null };

/**
 * The referenceable facts, keyed by the stable ids the prompt exposes. Every
 * hydrated link's href comes from THIS map — never from model text.
 */
export function buildBriefRefs(snapshot: BriefFactsSnapshot): Map<string, BriefRef> {
  const refs = new Map<string, BriefRef>();
  if (snapshot.spaceSlug && snapshot.spaceName) {
    refs.set(`space:${snapshot.spaceSlug}`, {
      label: snapshot.spaceName,
      href: `/collections/${snapshot.spaceSlug}`,
    });
  }
  refs.set("queries:total", {
    label: String(snapshot.queryTotal),
    href: "/insights/queries",
  });
  for (const w of snapshot.weakQueries) {
    refs.set(`q:${w.id}`, {
      label: `”${w.text}”`,
      href: `/insights/queries?q=${encodeURIComponent(w.text)}`,
    });
  }
  for (const g of snapshot.gaps) {
    refs.set(`gap:${g.id}`, { label: g.theme, href: `/insights?insight=${g.id}` });
  }
  if (snapshot.queuesDelayed + snapshot.queuesFailed > 0) {
    refs.set("queue:jobs", {
      label: String(snapshot.queuesDelayed + snapshot.queuesFailed),
      href: "/systemstatus",
    });
  }
  return refs;
}

/**
 * Validate model output against the snapshot. Returns null when the output
 * can't be trusted (the caller keeps the template):
 *  - unknown refs are DROPPED (not guessed at);
 *  - a headline with no surviving segments fails;
 *  - any number in the text that the snapshot doesn't contain fails
 *    (invented counts are the classic hallucination).
 */
export function hydrateBriefEnrichment(
  raw: RawBriefEnrichment,
  snapshot: BriefFactsSnapshot,
): BriefEnrichment | null {
  const refs = buildBriefRefs(snapshot);
  const knownNumbers = snapshotNumbers(snapshot);

  const headline: BriefSegment[] = [];
  for (const piece of raw.headline) {
    if ("ref" in piece) {
      const ref = refs.get(piece.ref);
      if (!ref) continue; // unknown ref — dropped, never invented
      headline.push(
        ref.href
          ? { kind: "link", text: ref.label, href: ref.href }
          : { kind: "strong", text: ref.label },
      );
    } else {
      if (!numbersAreKnown(piece.text, knownNumbers)) return null;
      headline.push({ kind: "text", text: piece.text });
    }
  }
  if (headline.filter((s) => s.text.trim().length > 0).length === 0) return null;

  const p1Lead = raw.p1Lead?.trim();
  const p2Lead = raw.p2Lead?.trim();
  if (p1Lead && !numbersAreKnown(p1Lead, knownNumbers)) return null;
  if (p2Lead && !numbersAreKnown(p2Lead, knownNumbers)) return null;

  return {
    headline,
    ...(p1Lead ? { p1Lead } : {}),
    ...(p2Lead ? { p2Lead } : {}),
  };
}

/** Every number the model may legitimately mention. */
function snapshotNumbers(s: BriefFactsSnapshot): Set<number> {
  const c = s.serviceCounts;
  const nums = new Set<number>([
    s.queryTotal,
    s.queuesFailed,
    s.queuesDelayed,
    s.queuesFailed + s.queuesDelayed,
    s.providerFaults,
    s.capsExceeded,
    s.queryWindowDays,
    s.weakQueries.length,
    s.gaps.length,
    c.draft,
    c.building,
    c.updating,
    c.ready,
    c.attention,
    c.draft + c.building + c.updating,
    c.draft + c.building + c.updating + c.ready + c.attention,
  ]);
  return nums;
}

/**
 * Reject digit-bearing claims the facts can't back. Only bare integers are
 * checked — ordinals/words ("tre") can't be verified and are the model's
 * prose responsibility; the traceability guarantee rides on refs + this
 * digit check.
 */
function numbersAreKnown(text: string, known: Set<number>): boolean {
  const matches = text.match(/\d+/g) ?? [];
  return matches.every((m) => known.has(Number(m)));
}
