/**
 * Facts signature — the cache key half that says "the story changed".
 *
 * Hashes only the mode-04 sentence-bearing subset of the facts: the numbers
 * and object ids the generated headline/lead-ins may mention. Volatile
 * telemetry (indexing progress, timestamps, costs) is deliberately excluded so
 * a quiet instance keeps one signature all day (~1 LLM call/day); any change
 * that would make the cached text lie produces a new signature and the next
 * visit re-enqueues generation.
 */
import { createHash } from "node:crypto";
import type { BriefFacts } from "./types";

/** The subset the enrichment prompt sees — also carried on the job payload. */
export type BriefFactsSnapshot = {
  day: string;
  spaceSlug: string | null;
  spaceName: string | null;
  queuesFailed: number;
  queuesDelayed: number;
  affected: string[];
  providerFaults: number;
  capsExceeded: number;
  queryWindowDays: number;
  queryTotal: number;
  weakQueries: Array<{ id: string; text: string }>;
  gaps: Array<{ id: string; theme: string; suggestedAction: string | null }>;
  /** Aggregate service lifecycle counts; all zeros when the facet is hidden. */
  serviceCounts: {
    draft: number;
    building: number;
    updating: number;
    ready: number;
    attention: number;
  };
};

export function briefFactsSnapshot(f: BriefFacts): BriefFactsSnapshot {
  return {
    day: f.day,
    spaceSlug: f.space?.slug ?? null,
    spaceName: f.space?.name ?? null,
    queuesFailed: f.queues?.failed ?? 0,
    queuesDelayed: f.queues?.delayed ?? 0,
    affected: [...(f.queues?.affected ?? [])].sort(),
    providerFaults: f.providerFaults ?? 0,
    capsExceeded: f.caps?.exceeded ?? 0,
    queryWindowDays: f.queries?.windowDays ?? 0,
    queryTotal: f.queries?.total ?? 0,
    weakQueries: (f.queries?.weak ?? []).map((w) => ({ id: w.id, text: w.text })),
    gaps: (f.gaps ?? []).map((g) => ({
      id: g.id,
      theme: g.theme,
      suggestedAction: g.suggestedAction,
    })),
    serviceCounts: {
      draft: f.services?.counts.draft ?? 0,
      building: f.services?.counts.building ?? 0,
      updating: f.services?.counts.updating ?? 0,
      ready: f.services?.counts.ready ?? 0,
      attention: f.services?.counts.attention ?? 0,
    },
  };
}

export function briefFactsSignature(f: BriefFacts): string {
  return signatureOfSnapshot(briefFactsSnapshot(f));
}

export function signatureOfSnapshot(snapshot: BriefFactsSnapshot): string {
  return createHash("sha256").update(canonicalJson(snapshot)).digest("hex");
}

/** JSON with object keys sorted at every level, so key order can't change the hash. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, sortKeys(v)]),
    );
  }
  return value;
}
