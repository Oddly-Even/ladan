/**
 * Facility booking detector — Interbook GO (ApN), Bokningar.se and friends.
 * Same outbound-link pattern as the recruitment ATS detector.
 */
import * as cheerio from "cheerio";
import type { Detector } from "./types";

const VENDORS: { id: string; hosts: string[] }[] = [
  { id: "interbook-go", hosts: ["interbookgo.se", "ibgo.se", "fri.nu"] },
  { id: "bokningar", hosts: ["bokningar.se"] },
  { id: "rbok", hosts: ["rbok.se"] },
];

const detector: Detector = {
  id: "facility-booking",
  name: "Facility booking (Interbook GO / Bokningar.se / RBOK)",
  description: "Sport-hall and meeting-room booking platforms.",
  candidateUrls(muni) {
    if (!muni.domain) return [];
    return [
      `https://www.${muni.domain}`,
      `https://boka.${muni.domain}`,
      `https://bokning.${muni.domain}`,
    ];
  },
  detect(probe) {
    if (!probe.html && !(probe.finalUrl ?? "").length) return null;
    const matched = new Map<string, number>();
    const finalUrl = (probe.finalUrl ?? probe.requestedUrl).toLowerCase();
    for (const v of VENDORS) {
      for (const h of v.hosts)
        if (finalUrl.includes(h)) matched.set(v.id, (matched.get(v.id) ?? 0) + 1);
    }
    if (probe.html) {
      const $ = cheerio.load(probe.html);
      $("a[href], iframe[src]").each((_, el) => {
        const url = ($(el).attr("href") ?? $(el).attr("src") ?? "").toLowerCase();
        for (const v of VENDORS) {
          if (v.hosts.some((h) => url.includes(h))) {
            matched.set(v.id, (matched.get(v.id) ?? 0) + 1);
          }
        }
      });
    }
    if (matched.size === 0) return null;
    return {
      confidence: "high",
      evidence: [...matched.entries()].map(([id, n]) => `${id}: ${n} link(s)`),
      metadata: { vendors: [...matched.keys()] },
    };
  },
};

export default detector;
