/**
 * Shared types for the municipal-service detection script.
 *
 * The script is a discovery tool, not a runtime crawler: it probes a list of
 * URLs per municipality, runs each detector against the response, and
 * produces a report. New "specialized crawler" candidates fall out of:
 *   - Per-detector hit counts (how many munis run X?).
 *   - The meta-detector's fingerprint clusters (which unknown signatures
 *     repeat across many munis?).
 *
 * Detectors are intentionally cheap — given an already-fetched probe, they
 * inspect headers + HTML and return either null (no match) or evidence.
 * Heavy lifting (fetching, retry, concurrency) lives in the runner.
 */
import type { Municipality } from "../../src/lib/crawler/open-eplatform/municipalities";

/**
 * The result of fetching one candidate URL. `html` is the response body when
 * the response was 2xx HTML; for non-HTML / failure responses it is the empty
 * string and `error` carries the reason. Detectors should still get a chance
 * to look at the status + headers even on failure (some platforms only
 * reveal themselves through redirects or 4xx error pages).
 */
export type Probe = {
  requestedUrl: string;
  finalUrl: string | null;
  status: number | null;
  headers: Record<string, string>;
  contentType: string | null;
  html: string;
  error: string | null;
};

export type DetectionEvidence = {
  /** "high" = unambiguous fingerprint (e.g. `meta[generator]` literal); "low" = circumstantial. */
  confidence: "high" | "low";
  /** Human-readable bullet points the report renders for a reviewer. */
  evidence: string[];
  /** Free-form structured data the detector wants to surface (e.g. extracted IDs). */
  metadata?: Record<string, unknown>;
};

export type DetectionHit = DetectionEvidence & {
  detectorId: string;
  detectorName: string;
  probeUrl: string;
};

/**
 * A detector. `candidateUrls` returns the URLs the runner should probe on
 * behalf of this detector — most detectors only ask for the main site root,
 * but eplatform asks for a list of `sjalvservice.*` / `e-tjanster.*`
 * subdomains. The runner deduplicates the union across all detectors so
 * each unique URL is fetched once.
 */
export type Detector = {
  id: string;
  name: string;
  /** One-line description shown in the report header. */
  description: string;
  candidateUrls(muni: Municipality): string[];
  /** Return null when the probe doesn't look like this platform. */
  detect(probe: Probe): DetectionEvidence | null;
};

/**
 * What the runner accumulates per (muni, probeUrl). A page can match many
 * detectors at once (e.g. a Sitevision-rendered page that also iframes
 * Infracontrol), so `matches` is a list, not a single value.
 */
export type ProbeRecord = {
  municipalityName: string;
  probe: Probe;
  matches: DetectionHit[];
  fingerprints: Fingerprint[];
};

/**
 * A meta-detector "fingerprint" — one observable feature of a page that
 * might indicate a shared platform. Cheap to extract, regardless of whether
 * any specific detector matched. We group on `key` to find features that
 * repeat across many unmatched munis (= new platform candidate).
 *
 * Examples:
 *   { kind: "meta-generator", key: "WordPress 6.4" }
 *   { kind: "script-host",    key: "cdn.cookiebot.com" }
 *   { kind: "header",         key: "x-powered-by: ASP.NET" }
 *   { kind: "iframe-host",    key: "web.netpublicator.com" }
 */
export type Fingerprint = {
  kind:
    | "meta-generator"
    | "meta-application-name"
    | "header"
    | "script-host"
    | "stylesheet-host"
    | "iframe-host"
    | "outbound-link-host"
    | "html-comment"
    | "class-prefix"
    | "url-path-pattern"
    | "cookie-name";
  key: string;
  /** Optional sample evidence (e.g. the full attribute value). */
  sample?: string;
};
