/**
 * EpiServer / Optimizely (the rebrand) detector. Fingerprints:
 *
 *   - `meta[generator]` literal "EPiServer" / "Optimizely".
 *   - The `/EPiServer/` or `/util/login.aspx` admin paths (visible as link or
 *     script srcs on the public site).
 *   - `.aspx` extensions on the final URL (weak — many ASP.NET sites).
 *   - `X-Powered-By: ASP.NET` + `X-AspNet-Version` (also weak alone).
 *
 * High confidence requires either the meta tag OR an EpiServer-specific
 * path/cookie; ASP.NET alone is reported at low confidence.
 */
import * as cheerio from "cheerio";
import type { Detector } from "./types";

const detector: Detector = {
  id: "episerver",
  name: "EpiServer / Optimizely",
  description: "Second-most-common municipal CMS — ASP.NET based.",
  candidateUrls(muni) {
    if (!muni.domain) return [];
    return [`https://www.${muni.domain}`];
  },
  detect(probe) {
    if (!probe.html && !probe.headers["x-powered-by"]) return null;
    const evidence: string[] = [];
    let high = false;

    if (probe.html) {
      const $ = cheerio.load(probe.html);
      const gen = ($('meta[name="generator"]').attr("content") ?? "").toLowerCase();
      if (gen.includes("episerver") || gen.includes("optimizely")) {
        high = true;
        evidence.push(`meta[generator]=${gen}`);
      }

      const epiPath = $(
        'script[src*="/EPiServer"], a[href*="/EPiServer"], link[href*="/EPiServer"]',
      );
      if (epiPath.length > 0) {
        high = true;
        evidence.push(`found ${epiPath.length} reference(s) to /EPiServer/`);
      }
      if ($('a[href*="/util/login.aspx"]').length > 0) {
        evidence.push("link to /util/login.aspx (EpiServer-conventional admin path)");
        high = true;
      }
    }

    const xPowered = (probe.headers["x-powered-by"] ?? "").toLowerCase();
    if (xPowered.includes("asp.net")) {
      evidence.push(`x-powered-by: ${xPowered}`);
      // Not a high signal on its own — but combined with anything above it is.
    }
    if (xPowered.includes("episerver") || xPowered.includes("optimizely")) {
      high = true;
      evidence.push(`x-powered-by: ${xPowered}`);
    }

    const setCookie = (probe.headers["set-cookie"] ?? "").toLowerCase();
    if (setCookie.includes("epi") || setCookie.includes(".aspxauth")) {
      evidence.push("Epi/.AspxAuth cookie set");
      high = true;
    }

    if (evidence.length === 0) return null;
    return { confidence: high ? "high" : "low", evidence };
  },
};

export default detector;
