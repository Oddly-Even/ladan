/**
 * Meetings+ / OpenGov detector. The vendor's public portals are typically
 * hosted on `opengov.<something>.se` or `meetings.<muni>.se`, and the
 * embedded viewer references `opengov.cloudapp.net` for older deployments.
 *
 * Same approach as the Netpublicator detector — scan the main site for
 * outbound links to the vendor hosts plus probe a couple of conventional
 * subdomains.
 */
import * as cheerio from "cheerio";
import type { Detector } from "./types";

const VENDOR_HOSTS = [
  "opengov.cloudapp.net",
  "opengov.se",
  "meetingsplus.se",
  "ciceronmeetingplus",
];

const detector: Detector = {
  id: "meetings-plus",
  name: "Meetings+ / OpenGov / Ciceron Meeting Plus",
  description: "Alternative council meeting portal vendor family.",
  candidateUrls(muni) {
    if (!muni.domain) return [];
    // Subdomain candidates plus the same deep-path guesses the
    // netpublicator detector uses — meeting portals tend to be linked
    // from the "Politik" landing page, not the muni homepage. Runner
    // dedupes overlapping URLs across detectors.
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
  detect(probe) {
    const evidence: string[] = [];
    const finalUrl = (probe.finalUrl ?? probe.requestedUrl).toLowerCase();
    for (const host of VENDOR_HOSTS) {
      if (finalUrl.includes(host)) evidence.push(`final URL contains ${host}`);
    }

    if (probe.html) {
      const $ = cheerio.load(probe.html);
      const hostHits = new Map<string, number>();
      $("a[href], iframe[src]").each((_, el) => {
        const url = ($(el).attr("href") ?? $(el).attr("src") ?? "").toLowerCase();
        for (const host of VENDOR_HOSTS) {
          if (url.includes(host)) hostHits.set(host, (hostHits.get(host) ?? 0) + 1);
        }
      });
      for (const [host, n] of hostHits) {
        evidence.push(`${n} link(s) to ${host}`);
      }
    }

    if (evidence.length === 0) return null;
    return { confidence: "high", evidence };
  },
};

export default detector;
