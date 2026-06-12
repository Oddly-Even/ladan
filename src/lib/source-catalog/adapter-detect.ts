/**
 * Adapter detection from DCAT metadata.
 *
 * Ladan's DCAT consumer (`src/lib/dcat/consumer/`) harvests *metadata* — what
 * datasets exist, who publishes them, where their distributions live. It does
 * not fetch the data itself, and for an API-backed dataset (Kolada, SCB, an
 * OpenAPI service) the bytes behind the metadata are not a flat file you can
 * download: you have to speak the upstream API. That API-specific knowledge is
 * exactly what the built-in adapters (`./providers/`) encode.
 *
 * This module is the seam between the two: given the access/download URLs,
 * formats, and spec links DCAT already exposes on a distribution, decide
 * whether a known adapter can fetch the real data, and surface the hints
 * (base URL, spec URL) needed to provision it. It is pure, deterministic, and
 * side-effect-free — a detector, not a fetcher — so it is cheap to run over
 * every hit in a `search_dataportal` result and trivial to unit test.
 *
 * Detection is ordered by specificity: a known host (Kolada, SCB) is a
 * high-confidence match; a generic OpenAPI spec is medium; a bare JSON endpoint
 * is a low-confidence fallback an operator must confirm. New adapters extend
 * `MATCHERS` — the registry is the single place that knows "this metadata means
 * that API".
 */

/** The DCAT facts a detector reads. All optional — a distribution carries a subset. */
export type DcatAdapterSignals = {
  /** dcat:accessURL / dcat:endpointURL values (landing or API endpoints). */
  accessUrls?: string[];
  /** dcat:downloadURL values (direct file links). */
  downloadUrls?: string[];
  /** dct:format / dcat:mediaType tokens, e.g. "application/json", "CSV". */
  formats?: string[];
  /** dct:conformsTo IRIs — spec links (OpenAPI / Swagger / API descriptions). */
  conformsTo?: string[];
  /** dcat:endpointDescription IRIs — often the OpenAPI document URL itself. */
  endpointDescriptions?: string[];
};

export type AdapterId = "kolada" | "scb" | "openapi" | "rest_json";

export type AdapterMatch = {
  adapterId: AdapterId;
  /** high = known host; medium = declared spec; low = inferred, confirm first. */
  confidence: "high" | "medium" | "low";
  /** One-line, operator-facing rationale. */
  reason: string;
  /** Provisioning hints (base URL, spec URL, ...) for turning this into a source. */
  hints: Record<string, string>;
};

function allUrls(s: DcatAdapterSignals): string[] {
  return [
    ...(s.accessUrls ?? []),
    ...(s.downloadUrls ?? []),
    ...(s.endpointDescriptions ?? []),
    ...(s.conformsTo ?? []),
  ];
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** Host suffix test: "api.kolada.se" and "kolada.se" both match "kolada.se". */
function hostMatches(host: string, suffix: string): boolean {
  return host === suffix || host.endsWith(`.${suffix}`);
}

/** Normalize a format/media-type token for loose matching ("CSV" → "csv"). */
function fmt(token: string): string {
  return token.trim().toLowerCase();
}

type Matcher = (s: DcatAdapterSignals) => AdapterMatch | null;

const matchKolada: Matcher = (s) => {
  const url = allUrls(s).find((u) => {
    const h = hostOf(u);
    return h !== null && hostMatches(h, "kolada.se");
  });
  if (!url) return null;
  const u = new URL(url);
  // Kolada v2 is 410 Gone; pin v3 unless the URL already carries a version.
  const version = /\/v\d+/.exec(u.pathname)?.[0] ?? "/v3";
  return {
    adapterId: "kolada",
    confidence: "high",
    reason: `distribution points at the Kolada API (${u.hostname})`,
    hints: { baseUrl: `${u.protocol}//${u.host}${version}` },
  };
};

const matchScb: Matcher = (s) => {
  const url = allUrls(s).find((u) => {
    const h = hostOf(u);
    return h !== null && hostMatches(h, "scb.se");
  });
  if (!url) return null;
  return {
    adapterId: "scb",
    confidence: "high",
    reason: `distribution points at the SCB statistics API (${hostOf(url)})`,
    hints: { tableUrl: url },
  };
};

const OPENAPI_SPEC_RE = /openapi|swagger/i;
const OPENAPI_DOC_RE = /(openapi|swagger)(\.json|\.ya?ml)?(\?|#|$)/i;

const matchOpenApi: Matcher = (s) => {
  const specSignals = [...(s.conformsTo ?? []), ...(s.endpointDescriptions ?? [])];
  const fromSpec = specSignals.find((u) => OPENAPI_SPEC_RE.test(u));
  const fromFormat = (s.formats ?? []).some((f) => OPENAPI_SPEC_RE.test(fmt(f)));
  const fromUrl = allUrls(s).find((u) => OPENAPI_DOC_RE.test(u));
  const specUrl = fromSpec ?? fromUrl;
  if (!specUrl && !fromFormat) return null;
  const hints: Record<string, string> = {};
  if (specUrl) hints.specUrl = specUrl;
  return {
    adapterId: "openapi",
    confidence: "medium",
    reason: "distribution declares an OpenAPI/Swagger description",
    hints,
  };
};

const JSON_FORMAT_RE = /json/i;

const matchRestJson: Matcher = (s) => {
  // A live endpoint serving JSON, with no downloadable file — the weakest
  // signal, so it is the last matcher and always low confidence.
  const endpoint = (s.accessUrls ?? []).find((u) => hostOf(u) !== null);
  if (!endpoint) return null;
  const jsonish =
    (s.formats ?? []).some((f) => JSON_FORMAT_RE.test(fmt(f))) || JSON_FORMAT_RE.test(endpoint);
  if (!jsonish) return null;
  if ((s.downloadUrls ?? []).length > 0) return null;
  return {
    adapterId: "rest_json",
    confidence: "low",
    reason: "JSON endpoint with no direct file download — a generic REST pull may apply",
    hints: { endpointUrl: endpoint },
  };
};

/** Ordered by specificity: first match wins. */
const MATCHERS: readonly Matcher[] = [matchKolada, matchScb, matchOpenApi, matchRestJson];

/**
 * Detect which built-in adapter (if any) can fetch the real data behind a DCAT
 * distribution's metadata. Returns the most specific match, or null when none
 * applies (the distribution is a plain file the existing ingest already
 * handles, or an API Ladan has no adapter for yet).
 */
export function detectAdapter(signals: DcatAdapterSignals): AdapterMatch | null {
  for (const matcher of MATCHERS) {
    const match = matcher(signals);
    if (match) return match;
  }
  return null;
}
