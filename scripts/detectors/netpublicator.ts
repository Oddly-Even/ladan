/**
 * Netpublicator detector. The Netpublicator portal itself is hosted on
 * `web.netpublicator.com` — most munis link to it from a "möten och
 * protokoll" / "föredragningslistor" page rather than running it on their
 * own subdomain. So we look for:
 *
 *   - Outbound links / iframes to `*.netpublicator.com`.
 *   - Local subdomains that redirect there (`moten.<domain>`, etc.).
 *
 * Confidence is "high" whenever a netpublicator host appears in either the
 * page HTML or the redirect chain.
 */
import * as cheerio from "cheerio";
import type { Detector } from "./types";

const detector: Detector = {
  id: "netpublicator",
  name: "Netpublicator (council meetings)",
  description: "Public agenda + protocol portal for KS/KF/nämnd meetings.",
  candidateUrls(muni) {
    if (!muni.domain) return [];
    // Hit the main site (where the "möten och protokoll" link usually lives)
    // and a couple of conventional subdomains that often redirect to
    // Netpublicator. The runner dedupes against other detectors' candidates,
    // so listing the main domain again is free.
    return [
      `https://www.${muni.domain}`,
      `https://moten.${muni.domain}`,
      `https://protokoll.${muni.domain}`,
    ];
  },
  detect(probe) {
    const evidence: string[] = [];

    const finalUrl = (probe.finalUrl ?? probe.requestedUrl).toLowerCase();
    if (finalUrl.includes("netpublicator.com")) {
      evidence.push(`final URL on netpublicator.com (${probe.finalUrl})`);
    }

    if (probe.html) {
      const $ = cheerio.load(probe.html);
      let linkHits = 0;
      $("a[href], iframe[src]").each((_, el) => {
        const url = ($(el).attr("href") ?? $(el).attr("src") ?? "").toLowerCase();
        if (url.includes("netpublicator.com")) linkHits++;
      });
      if (linkHits > 0) {
        evidence.push(`${linkHits} link(s) or iframe(s) to netpublicator.com`);
      }
    }

    if (evidence.length === 0) return null;
    return { confidence: "high", evidence };
  },
};

export default detector;
