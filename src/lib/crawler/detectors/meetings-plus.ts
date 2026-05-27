/**
 * Meetings+ / OpenGov / Ciceron Meeting Plus detector. Similar pattern
 * to Netpublicator — the vendor's frontend is on a distinct host the
 * muni links to from its political-info page.
 */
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
  detect({ $, url, finalUrl }) {
    const evidence: string[] = [];
    const effectiveUrl = (finalUrl ?? url).toLowerCase();
    for (const host of VENDOR_HOSTS) {
      if (effectiveUrl.includes(host)) evidence.push(`final URL contains ${host}`);
    }

    const hostHits = new Map<string, number>();
    $("a[href], iframe[src]").each((_, el) => {
      const u = ($(el).attr("href") ?? $(el).attr("src") ?? "").toLowerCase();
      for (const host of VENDOR_HOSTS) {
        if (u.includes(host)) hostHits.set(host, (hostHits.get(host) ?? 0) + 1);
      }
    });
    for (const [host, n] of hostHits) evidence.push(`${n} link(s) to ${host}`);

    if (evidence.length === 0) return null;
    return { confidence: "high", evidence };
  },
};

export default detector;
