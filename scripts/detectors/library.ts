/**
 * Public library platform detector. Most Swedish municipal libraries run
 * one of:
 *   - Axiell Arena / Quria       — hosts under `*.axiell.com`, `arena.*`
 *   - Bibblix (children's)       — hosts under `bibblix.se`
 *   - Book-it / Iguana / Sierra  — vendor-specific subdomains
 *
 * We look for outbound links from the muni's main site to a `bibliotek.*`
 * subdomain on its own domain or to any of these vendor hosts.
 */
import * as cheerio from "cheerio";
import type { Detector } from "./types";

const VENDOR_FRAGMENTS = ["axiell.com", "arena-arena", "bibblix.se", "biblioteket.se", "bibsam"];

const detector: Detector = {
  id: "library-catalog",
  name: "Public library catalog (Axiell / Quria / Bibblix)",
  description: "Library catalog software linked from the muni main site.",
  candidateUrls(muni) {
    if (!muni.domain) return [];
    return [
      `https://www.${muni.domain}`,
      `https://bibliotek.${muni.domain}`,
      `https://biblioteket.${muni.domain}`,
    ];
  },
  detect(probe) {
    const evidence: string[] = [];
    const finalUrl = (probe.finalUrl ?? probe.requestedUrl).toLowerCase();
    for (const f of VENDOR_FRAGMENTS) {
      if (finalUrl.includes(f)) evidence.push(`final URL contains ${f}`);
    }
    if (probe.html) {
      const $ = cheerio.load(probe.html);
      const hits = new Map<string, number>();
      // Also check script + stylesheet srcs — Axiell-fronted catalogs serve
      // a thin HTML shell from the muni's `bibliotek.*` host but pull all
      // their JS/CSS from `*.axiell.com`. Outbound links alone miss them.
      $("a[href], iframe[src], script[src], link[href]").each((_, el) => {
        const url = ($(el).attr("href") ?? $(el).attr("src") ?? "").toLowerCase();
        for (const f of VENDOR_FRAGMENTS) {
          if (url.includes(f)) hits.set(f, (hits.get(f) ?? 0) + 1);
        }
      });
      for (const [f, n] of hits) evidence.push(`${n} markup reference(s) containing ${f}`);
    }
    if (evidence.length === 0) return null;
    return { confidence: "high", evidence };
  },
};

export default detector;
