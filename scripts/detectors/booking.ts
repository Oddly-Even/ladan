/**
 * Script-side wrapper for the facility-booking runtime detector. Probes
 * the muni main site (booking systems are usually linked from "boka")
 * plus conventional `boka.*` / `bokning.*` subdomains.
 */
import runtime from "../../src/lib/crawler/detectors/booking";
import type { ScriptDetector } from "./types";

const detector: ScriptDetector = {
  ...runtime,
  candidateUrls(muni) {
    if (!muni.domain) return [];
    return [
      `https://www.${muni.domain}`,
      `https://boka.${muni.domain}`,
      `https://bokning.${muni.domain}`,
    ];
  },
};

export default detector;
