/**
 * Script-side wrapper for the Meetings+ / OpenGov runtime detector.
 * Same deep-path strategy as the netpublicator wrapper — these vendors
 * are linked from the muni's political-info landing page rather than
 * the homepage.
 */
import runtime from "../../src/lib/crawler/detectors/meetings-plus";
import type { ScriptDetector } from "./types";

const detector: ScriptDetector = {
  ...runtime,
  candidateUrls(muni) {
    if (!muni.domain) return [];
    return [
      `https://www.${muni.domain}`,
      `https://meetings.${muni.domain}`,
      `https://opengov.${muni.domain}`,
      `https://www.${muni.domain}/politik`,
      `https://www.${muni.domain}/kommun-och-politik`,
      `https://www.${muni.domain}/moten-och-protokoll`,
      `https://www.${muni.domain}/kommun-och-politik/moten-och-protokoll`,
    ];
  },
};

export default detector;
