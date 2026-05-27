/**
 * Open ePlatform (Nordic Peak) detector. Re-uses the runtime probe so the
 * report's verdict matches what the crawler would actually accept.
 *
 * Candidate URLs come from the SKL registry's `verifiedPortals` first, then
 * the four most-common subdomain prefixes — the same order as the
 * `update-swedish-municipalities.ts` probe.
 */
import { probePortal } from "../../src/lib/crawler/open-eplatform/parser";
import type { Detector } from "./types";

const SUBDOMAINS = ["sjalvservice", "e-tjanster", "minasidor", "etjanster"];

const detector: Detector = {
  id: "open-eplatform",
  name: "Open ePlatform (Nordic Peak)",
  description: "Self-service portal — already wired to a specialized crawler.",
  candidateUrls(muni) {
    if (muni.verifiedPortals.length > 0) return muni.verifiedPortals;
    if (!muni.domain) return [];
    return SUBDOMAINS.map((s) => `https://${s}.${muni.domain}`);
  },
  detect(probe) {
    if (!probe.html) return null;
    const { isOpenEplatform, detectedHints } = probePortal(probe.html);
    if (!isOpenEplatform) return null;
    return {
      confidence: "high",
      evidence: [
        "matched probePortal() — `section[id^=flowtype_]` and/or meta hint",
        ...(detectedHints.length ? [`meta hints: ${detectedHints.slice(0, 2).join(" | ")}`] : []),
      ],
    };
  },
};

export default detector;
