/**
 * Sitevision — the dominant Swedish public-sector CMS. Fingerprints fall in
 * three layers, scored most-to-least specific:
 *
 *   1. `<meta name="generator" content="Sitevision …">` — unambiguous.
 *   2. URL paths in the form `/4.<digits>.html` (`/4` is the conventional
 *      Sitevision content root) or asset paths under `/sitevision/`.
 *   3. CSS class prefixes (`sv-text-portlet`, `sv-image-portlet`, …) — when
 *      we see >= 3 distinct portlet classes the page is almost certainly
 *      Sitevision-rendered.
 *
 * Layer (1) → high confidence. Layers (2)+(3) without (1) → low confidence
 * (Sitevision admin themes can strip the meta tag).
 */
import * as cheerio from "cheerio";
import type { Detector } from "./types";

const detector: Detector = {
  id: "sitevision",
  name: "Sitevision CMS",
  description: "Dominant municipal main-site CMS — structured portlets per page.",
  candidateUrls(muni) {
    if (!muni.domain) return [];
    // Most munis serve the public site on `www.<domain>`. Probe the apex too
    // because a chunk of munis redirect apex → www and the redirect lands on
    // a different vhost (= different headers worth recording).
    return [`https://www.${muni.domain}`, `https://${muni.domain}`];
  },
  detect(probe) {
    if (!probe.html) return null;
    const $ = cheerio.load(probe.html);

    const evidence: string[] = [];
    let high = false;

    const gen = ($('meta[name="generator"]').attr("content") ?? "").toLowerCase();
    if (gen.includes("sitevision")) {
      high = true;
      evidence.push(`meta[generator]=${gen}`);
    }

    const finalUrl = probe.finalUrl ?? probe.requestedUrl;
    try {
      const path = new URL(finalUrl).pathname;
      if (/^\/\d+\.\d+(\.\d+)*(\.html)?$/i.test(path) || /^\/4(\.\d+){1,}/.test(path)) {
        evidence.push(`path matches Sitevision content-id pattern: ${path}`);
        if (!high) high = true; // numeric content ids are very characteristic
      }
    } catch {
      /* ignore */
    }

    const portletClasses = new Set<string>();
    $("[class]").each((_, el) => {
      const classes = ($(el).attr("class") ?? "").split(/\s+/);
      for (const c of classes) {
        if (/^sv-[a-z0-9-]+-portlet$/i.test(c)) portletClasses.add(c);
      }
    });
    if (portletClasses.size > 0) {
      evidence.push(
        `${portletClasses.size} distinct sv-*-portlet classes (e.g. ${[...portletClasses].slice(0, 3).join(", ")})`,
      );
      if (portletClasses.size >= 3) high = true;
    }

    if ($('script[src*="/sitevision/"], link[href*="/sitevision/"]').length > 0) {
      evidence.push("asset path /sitevision/ in script or stylesheet src");
      high = true;
    }

    const xPowered = (probe.headers["x-powered-by"] ?? "").toLowerCase();
    if (xPowered.includes("sitevision")) {
      evidence.push(`x-powered-by: ${xPowered}`);
      high = true;
    }

    if (evidence.length === 0) return null;
    return { confidence: high ? "high" : "low", evidence };
  },
};

export default detector;
