/**
 * Recruitment ATS detector — one detector covers the family (Varbi, ReachMee,
 * Visma Recruit, Offentliga Jobb) because the discovery pattern is identical:
 * the muni's "lediga jobb" page links out to a vendor-hosted job board.
 *
 * We report which vendor(s) we saw in `metadata.vendors`, so the report's
 * roll-up can split them per platform when the data is in.
 */
import * as cheerio from "cheerio";
import type { Detector } from "./types";

const VENDORS: { id: string; hosts: string[] }[] = [
  { id: "varbi", hosts: ["varbi.com"] },
  { id: "reachmee", hosts: ["reachmee.com", "mynetworkglobal.com"] },
  { id: "visma-recruit", hosts: ["vismarecruit.se", "visma.recruit.com"] },
  { id: "offentligajobb", hosts: ["offentligajobb.se"] },
  { id: "teamtailor", hosts: ["teamtailor.com"] },
  { id: "easycruit", hosts: ["easycruit.com"] },
];

const detector: Detector = {
  id: "ats-recruitment",
  name: "Recruitment ATS (Varbi / ReachMee / Visma / Offentliga Jobb)",
  description: "Job-listing platforms linked from the muni's careers page.",
  candidateUrls(muni) {
    if (!muni.domain) return [];
    // Munis usually link to the ATS from a `/lediga-jobb` or `/jobb` page,
    // but we don't know the exact slug. The main site root is enough — the
    // vendor link tends to be in the global nav or footer.
    return [`https://www.${muni.domain}`];
  },
  detect(probe) {
    if (!probe.html) return null;
    const $ = cheerio.load(probe.html);
    const matched = new Map<string, number>();
    $("a[href], iframe[src]").each((_, el) => {
      const url = ($(el).attr("href") ?? $(el).attr("src") ?? "").toLowerCase();
      for (const v of VENDORS) {
        if (v.hosts.some((h) => url.includes(h))) {
          matched.set(v.id, (matched.get(v.id) ?? 0) + 1);
        }
      }
    });
    if (matched.size === 0) return null;
    const evidence = [...matched.entries()].map(([id, n]) => `${id}: ${n} link(s)`);
    return {
      confidence: "high",
      evidence,
      metadata: { vendors: [...matched.keys()] },
    };
  },
};

export default detector;
