/**
 * Deterministic life-phase resolution for Morgonbriefen. Data rules only —
 * the LLM never chooses the mode, so the choice is unit-testable and an
 * operator can always predict which brief they'll get:
 *
 *   01 empty      — nothing exists yet: the brief IS the onboarding.
 *   02 building   — the chain is incomplete, or the first indexing still runs.
 *                   `receipt` = åtkomst just completed the chain while the
 *                   indexer is still working ("Klart — ställ en testfråga").
 *   03 untracked  — content flows but the query-tracking opt-in is off, so
 *                   the brief is blind to what people ask.
 *   04 operating  — full drift. `calm` = nothing broken, nothing weak,
 *                   nothing open: the brief shrinks to three sentences and
 *                   ZERO actions (a feature, not a bug).
 */
import type { BriefFacts, BriefMode } from "./types";

export function resolveBriefMode(f: BriefFacts): BriefMode {
  if (f.chain.sources.count === 0 && f.chain.spaces.count === 0) return { kind: "empty" };
  const indexing = f.indexing?.active ?? false;
  if (f.chain.firstBroken !== null || indexing) {
    return { kind: "building", receipt: f.chain.firstBroken === null && indexing };
  }
  if (!f.trackingEnabled) return { kind: "untracked" };
  return { kind: "operating", calm: isCalmDay(f) };
}

/**
 * Calm = nothing broken, nothing weak, nothing open — and no service waiting
 * on an operator. RBAC-hidden facets (null) count as calm — the brief never
 * asks you to act on what you can't see.
 */
export function isCalmDay(f: BriefFacts): boolean {
  return (
    (f.services?.counts.attention ?? 0) === 0 &&
    (f.queues?.failed ?? 0) === 0 &&
    (f.queues?.delayed ?? 0) === 0 &&
    (f.providerFaults ?? 0) === 0 &&
    (f.caps?.exceeded ?? 0) === 0 &&
    f.sourceFailures === 0 &&
    (f.queries?.weak.length ?? 0) === 0 &&
    (f.gaps?.length ?? 0) === 0
  );
}
