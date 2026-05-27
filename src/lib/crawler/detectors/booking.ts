/**
 * Facility booking detector — Interbook GO (ApN), Bokningar.se, RBOK.
 * Same outbound-link pattern as the recruitment ATS detector.
 */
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
  detect({ $, url, finalUrl }) {
    const matched = new Map<string, number>();
    const effectiveUrl = (finalUrl ?? url).toLowerCase();
    for (const v of VENDORS) {
      for (const h of v.hosts)
        if (effectiveUrl.includes(h)) matched.set(v.id, (matched.get(v.id) ?? 0) + 1);
    }
    $("a[href], iframe[src]").each((_, el) => {
      const u = ($(el).attr("href") ?? $(el).attr("src") ?? "").toLowerCase();
      for (const v of VENDORS) {
        if (v.hosts.some((h) => u.includes(h))) {
          matched.set(v.id, (matched.get(v.id) ?? 0) + 1);
        }
      }
    });
    if (matched.size === 0) return null;
    return {
      confidence: "high",
      evidence: [...matched.entries()].map(([id, n]) => `${id}: ${n} link(s)`),
      metadata: { vendors: [...matched.keys()] },
    };
  },
};

export default detector;
