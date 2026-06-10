/**
 * Script-side detector registry. Each entry pairs a runtime detector
 * (from kravla's `DETECTORS`) with a `candidateUrls(muni)`
 * function — discovery-only concern that doesn't apply on a live crawl.
 *
 * Adding a new platform:
 *   1. Write the runtime detector in the kravla repo and register it in its
 *      `DETECTORS` array (then bump the package here).
 *   2. Write the script wrapper here (`scripts/detectors/<id>.ts`) — usually
 *      just `{ ...runtimeDetector("<id>"), candidateUrls: muni => [...] }`.
 *   3. Add it to the array below.
 */
import type { ScriptDetector } from "./types";
import openEplatform from "./open-eplatform";
import sitevision from "./sitevision";
import episerver from "./episerver";
import netpublicator from "./netpublicator";
import infracontrol from "./infracontrol";
import jobPlatforms from "./job-platforms";
import library from "./library";

export const detectors: ScriptDetector[] = [
  openEplatform,
  sitevision,
  episerver,
  netpublicator,
  infracontrol,
  jobPlatforms,
  library,
];

export const detectorIds = new Set(detectors.map((d) => d.id));
