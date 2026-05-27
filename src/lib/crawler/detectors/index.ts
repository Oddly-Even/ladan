/**
 * Detector registry + runner. Called from `crawl-runner.ts`
 * `requestHandler` on every successfully fetched page so the platforms
 * a page touches get recorded in `page_platform` (see
 * `src/lib/indexer/persistence.ts`).
 *
 * The runner:
 *   - Iterates every registered detector (order is irrelevant — a page
 *     can match many at once; multi-match is the norm, not the
 *     exception).
 *   - Swallows individual detector exceptions so a malformed page
 *     can't sink the others. Logged via the caller's pino instance
 *     when one fires.
 *   - Caps matches per page at `MAX_MATCHES` — a page that somehow
 *     trips every detector is suspicious and we don't want to spam
 *     the table.
 *
 * Adding a new detector: drop a `.ts` next to this one that
 * default-exports a `Detector`, then add it to `DETECTORS`. Order
 * inside the array doesn't matter — the per-page write set is keyed
 * by `(page_id, detector_id)`.
 */
import type { Logger } from "pino";
import openEplatform from "./open-eplatform";
import sitevision from "./sitevision";
import episerver from "./episerver";
import netpublicator from "./netpublicator";
import meetingsPlus from "./meetings-plus";
import infracontrol from "./infracontrol";
import jobPlatforms from "./job-platforms";
import library from "./library";
import booking from "./booking";
import type { Detector, DetectorInput, DetectorMatch } from "./types";

export type { Detector, DetectorInput, DetectorMatch } from "./types";

export const DETECTORS: Detector[] = [
  openEplatform,
  sitevision,
  episerver,
  netpublicator,
  meetingsPlus,
  infracontrol,
  jobPlatforms,
  library,
  booking,
];

const MAX_MATCHES = 20;

export function runDetectors(input: DetectorInput, log?: Logger): DetectorMatch[] {
  const out: DetectorMatch[] = [];
  for (const detector of DETECTORS) {
    if (out.length >= MAX_MATCHES) break;
    let match: ReturnType<Detector["detect"]>;
    try {
      match = detector.detect(input);
    } catch (err) {
      log?.warn(
        { detector: detector.id, url: input.url, err: err instanceof Error ? err.message : err },
        "detector threw — skipping",
      );
      continue;
    }
    if (!match) continue;
    out.push({
      detectorId: detector.id,
      detectorName: detector.name,
      confidence: match.confidence,
      evidence: match.evidence,
      ...(match.metadata ? { metadata: match.metadata } : {}),
    });
  }
  return out;
}
