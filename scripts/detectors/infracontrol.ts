/**
 * Infracontrol Online detector. The form is an iframe hosted by
 * `infracontrol.com`; munis embed it either directly or behind a
 * `felanmalan.<domain>` / `tycktill.<domain>` host.
 */
import * as cheerio from "cheerio";
import type { Detector } from "./types";

const detector: Detector = {
  id: "infracontrol",
  name: "Infracontrol Online (felanmälan)",
  description: "Citizen fault-reporting platform — SPA, generic crawler misses it.",
  candidateUrls(muni) {
    if (!muni.domain) return [];
    return [
      `https://felanmalan.${muni.domain}`,
      `https://felanmalan2.${muni.domain}`,
      `https://tycktill.${muni.domain}`,
      `https://tyck-till.${muni.domain}`,
    ];
  },
  detect(probe) {
    const evidence: string[] = [];
    const finalUrl = (probe.finalUrl ?? probe.requestedUrl).toLowerCase();
    if (finalUrl.includes("infracontrol")) {
      evidence.push(`final URL contains infracontrol (${probe.finalUrl})`);
    }
    if (probe.html) {
      const $ = cheerio.load(probe.html);
      let hits = 0;
      $("a[href], iframe[src], script[src], link[href]").each((_, el) => {
        const url = ($(el).attr("href") ?? $(el).attr("src") ?? "").toLowerCase();
        if (url.includes("infracontrol")) hits++;
      });
      if (hits > 0) evidence.push(`${hits} reference(s) to infracontrol in markup`);
    }
    if (evidence.length === 0) return null;
    return { confidence: "high", evidence };
  },
};

export default detector;
