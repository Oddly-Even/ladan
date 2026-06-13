/**
 * API framework classification from DCAT metadata, with an optional live probe.
 *
 * Motivation comes from surveying real data services on dataportal.se (June
 * 2026, ~330 standalone `dcat:DataService` entries sampled). The findings shape
 * this module:
 *
 *   - **It is not an OpenAPI world.** OpenAPI/Swagger is a tiny minority. The
 *     bulk is geospatial OGC (WMS / WFS / OGC API / INSPIRE Atom) and Esri
 *     ArcGIS REST, with a meaningful tail of statistics APIs (**PxWeb** — SCB,
 *     CSN, and many agencies) and bespoke JSON REST (Riksdagen, PTS, Kolada).
 *   - **`dcat:endpointDescription` is almost always empty**, so you cannot rely
 *     on a machine description being linked. The usable signals are the endpoint
 *     URL shape and the `dct:conformsTo` protocol codes (Sweden's geodata.se
 *     codelist tags WMS/WFS/Atom explicitly:
 *     `…/protokoll.xml#HTTP:OGC:WMS`).
 *   - **To be sure, you must fetch.** A `service.px` URL, a `…?f=json`, a
 *     swagger doc — the body settles it. But fetching is best-effort: an
 *     operator deployment's egress policy may block the host (observed: several
 *     hosts return private-IP/blocked), so the probe MUST degrade to the
 *     metadata-only verdict instead of failing.
 *
 * So classification is two passes: `classifyFromMetadata` (static, deterministic,
 * always available) and `probeFramework` (optionally sharpens it by fetching).
 * The result also flags whether the framework is **tabular** — i.e. something an
 * ingest adapter could turn into a queryable dataset — which is what the
 * adapter layer (`./adapter-detect.ts`) keys off. Geospatial map/feature
 * services and download feeds are detected but flagged non-tabular.
 */

export type ApiFramework =
  | "kolada" // RKA municipal/regional KPIs (bespoke REST/JSON) — tabular
  | "pxweb" // PxWeb statistics API (SCB, CSN, agencies) — tabular
  | "rest_json" // generic JSON REST — tabular with a mapper
  | "openapi" // OpenAPI/Swagger-described REST — tabular depending on op
  | "ogc_wms" // OGC Web Map Service — raster maps, non-tabular
  | "ogc_wfs" // OGC Web Feature Service — vector features, non-tabular
  | "ogc_api" // OGC API (Features/Maps/Tiles) — non-tabular
  | "arcgis" // Esri ArcGIS REST services — non-tabular
  | "atom" // INSPIRE Atom / download feed — file links, non-tabular
  | "soap"; // legacy SOAP/WSDL — non-tabular

/** The DCAT facts a classifier reads. All optional — an entry carries a subset. */
export type FrameworkSignals = {
  /** dcat:endpointURL + dcat:accessURL values. */
  endpointUrls?: string[];
  /** dcat:endpointDescription IRIs (rare, but authoritative when present). */
  endpointDescriptions?: string[];
  /** dct:conformsTo IRIs — protocol codes and spec links. */
  conformsTo?: string[];
  /** dct:format / dcat:mediaType tokens. */
  formats?: string[];
};

export type Confidence = "high" | "medium" | "low";

export type FrameworkMatch = {
  framework: ApiFramework;
  confidence: Confidence;
  /** Can an ingest adapter turn this into a queryable tabular dataset? */
  tabular: boolean;
  /** One-line, operator-facing rationale. */
  reason: string;
  /** Best endpoint to drive an adapter or probe. */
  endpoint?: string;
  /** Provisioning hints (base URL, spec URL, px table path, ...). */
  hints: Record<string, string>;
};

/** Which frameworks an ingest adapter could plausibly make a dataset from. */
const TABULAR: ReadonlySet<ApiFramework> = new Set<ApiFramework>([
  "kolada",
  "pxweb",
  "rest_json",
  "openapi",
]);

export function frameworkIsTabular(framework: ApiFramework): boolean {
  return TABULAR.has(framework);
}

function allUrls(s: FrameworkSignals): string[] {
  return [...(s.endpointUrls ?? []), ...(s.endpointDescriptions ?? [])];
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function hostMatches(host: string, suffix: string): boolean {
  return host === suffix || host.endsWith(`.${suffix}`);
}

// --- conformsTo protocol codes (Sweden's geodata.se codelist) ---------------
// e.g. https://resources.geodata.se/codelist/metadata/protokoll.xml#HTTP:OGC:WMS
const PROTOCOL_CODE_RE = /protokoll\.xml#(.+)$/i;

function frameworkFromProtocolCode(code: string): ApiFramework | null {
  const c = code.toUpperCase();
  if (c.includes("OGC:WMS")) return "ogc_wms";
  if (c.includes("OGC:WFS")) return "ogc_wfs";
  if (c.includes("OGC:API")) return "ogc_api";
  if (c.includes("NEDLADDNING:ATOM") || c.includes("ATOM")) return "atom";
  return null;
}

// --- URL-shape matchers, ordered by specificity -----------------------------
type UrlRule = {
  framework: ApiFramework;
  test: (url: string, host: string) => boolean;
  hint?: (url: string) => Record<string, string>;
};

const URL_RULES: readonly UrlRule[] = [
  { framework: "kolada", test: (_u, h) => hostMatches(h, "kolada.se") },
  {
    // PxWeb: `/PXWeb/api/v1/…/TABLE.px` (CSN, agencies) or SCB's `/doris/…/ssd/`.
    framework: "pxweb",
    test: (u) =>
      /\/pxweb\/api\/v\d/i.test(u) || /\/doris\/.*\/ssd\//i.test(u) || /\.px(\?|$)/i.test(u),
    hint: (u) => ({ tablePath: u }),
  },
  {
    framework: "openapi",
    test: (u) => /swagger|openapi|\/v\d\/api-docs/i.test(u),
    hint: (u) => ({ specUrl: u }),
  },
  { framework: "arcgis", test: (u) => /\/arcgis\/rest\/services\//i.test(u) },
  {
    // GeoServer or explicit OGC query params, or Trafikverket's MapService .axd.
    framework: "ogc_wms",
    test: (u) => /service=wms/i.test(u) || /\bwms\.axd\b/i.test(u),
  },
  { framework: "ogc_wfs", test: (u) => /service=wfs/i.test(u) || /\bwfs\.axd\b/i.test(u) },
  {
    // GeoServer base without a service= param — capabilities decide; default WMS.
    framework: "ogc_wms",
    test: (u) => /\/geoserver\//i.test(u) || /request=getcapabilities/i.test(u),
  },
  { framework: "soap", test: (u) => /[?&]wsdl(=|$)/i.test(u) },
  {
    // Bespoke JSON REST — the weakest URL signal, so it is last.
    framework: "rest_json",
    test: (u) => /utformat=json|format=json|[?&]f=json|\.json(\?|$)|\/api\/|\/v\d\//i.test(u),
  },
];

function confidenceFor(framework: ApiFramework, viaProtocolCode: boolean): Confidence {
  if (viaProtocolCode) return "high";
  if (framework === "kolada" || framework === "pxweb") return "high";
  if (framework === "rest_json") return "low";
  return "medium";
}

function reasonFor(framework: ApiFramework, via: string): string {
  return `endpoint classified as ${framework} (${via})`;
}

/**
 * Static classification from DCAT metadata only — deterministic and always
 * available. Protocol codes (when present) win, then URL shape. Returns null
 * when nothing recognisable is present.
 */
export function classifyFromMetadata(s: FrameworkSignals): FrameworkMatch | null {
  // 1. Explicit protocol codes on conformsTo — the strongest signal.
  for (const c of s.conformsTo ?? []) {
    const code = PROTOCOL_CODE_RE.exec(c)?.[1];
    const fw = code ? frameworkFromProtocolCode(code) : null;
    if (fw) {
      return {
        framework: fw,
        confidence: "high",
        tabular: frameworkIsTabular(fw),
        reason: reasonFor(fw, `conformsTo code ${code}`),
        endpoint: s.endpointUrls?.[0],
        hints: {},
      };
    }
    if (/openapi|swagger/i.test(c)) {
      return {
        framework: "openapi",
        confidence: "medium",
        tabular: true,
        reason: reasonFor("openapi", "conformsTo names an OpenAPI/Swagger spec"),
        endpoint: s.endpointUrls?.[0],
        hints: { specUrl: c },
      };
    }
  }

  // 2. URL shape — first matching rule wins (rules are specificity-ordered).
  for (const url of allUrls(s)) {
    const host = hostOf(url);
    if (host === null) continue;
    for (const rule of URL_RULES) {
      if (rule.test(url, host)) {
        return {
          framework: rule.framework,
          confidence: confidenceFor(rule.framework, false),
          tabular: frameworkIsTabular(rule.framework),
          reason: reasonFor(rule.framework, "endpoint URL shape"),
          endpoint: url,
          hints: rule.hint?.(url) ?? {},
        };
      }
    }
  }

  return null;
}

// --- Live probe -------------------------------------------------------------

/**
 * Classify a fetched response body. Body markers are decisive where the URL is
 * ambiguous: a `.px` GET returns `{title, variables:[{code,…}]}`; an OpenAPI doc
 * has `"openapi"`/`"swagger"`; OGC capabilities are `<WMS_Capabilities>` etc.
 * Returns null when the body is uninformative.
 */
export function classifyFromBody(
  contentType: string,
  body: string,
): { framework: ApiFramework; confidence: Confidence } | null {
  const ct = contentType.toLowerCase();
  const head = body.slice(0, 2000);
  if (/"variables"\s*:\s*\[/.test(head) && /"(code|values)"\s*:/.test(head)) {
    return { framework: "pxweb", confidence: "high" };
  }
  if (/"openapi"\s*:|"swagger"\s*:/.test(head)) {
    return { framework: "openapi", confidence: "high" };
  }
  if (/<(\w+:)?(WMS_Capabilities|WMT_MS_Capabilities)/i.test(head)) {
    return { framework: "ogc_wms", confidence: "high" };
  }
  if (/<(\w+:)?WFS_Capabilities/i.test(head)) {
    return { framework: "ogc_wfs", confidence: "high" };
  }
  if (/<(\w+:)?(feed)\b/i.test(head) && /atom/i.test(head)) {
    return { framework: "atom", confidence: "high" };
  }
  if (/<(\w+:)?(definitions|wsdl)/i.test(head)) {
    return { framework: "soap", confidence: "high" };
  }
  if (ct.includes("json") || /^\s*[[{]/.test(head)) {
    return { framework: "rest_json", confidence: "medium" };
  }
  return null;
}

export type ProbeOptions = {
  timeoutMs?: number;
  /** Injected for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch;
};

const PROBE_TIMEOUT_MS = 8_000;
const PROBE_BODY_CAP = 8_192;

/**
 * Two-pass classification: start from metadata, then fetch the endpoint to
 * sharpen or override. The probe is best-effort by design — on any fetch
 * failure (egress policy, timeout, 4xx/5xx) it returns the metadata verdict
 * unchanged rather than throwing, because an operator deployment may not be
 * able to reach the host at all.
 *
 * A body classification beats the metadata one only when it is more confident
 * (the body is ground truth, but a blocked/garbage response must not downgrade
 * a clean URL match). Kolada/pxweb URL matches are already high-confidence, so
 * the probe mostly confirms them and resolves the ambiguous middle (a bare
 * `/api/` JSON endpoint, a GeoServer base that is really WFS).
 */
export async function probeFramework(
  s: FrameworkSignals,
  opts: ProbeOptions = {},
): Promise<FrameworkMatch | null> {
  const fromMeta = classifyFromMetadata(s);
  const url = fromMeta?.endpoint ?? s.endpointUrls?.[0];
  if (!url) return fromMeta;

  const doFetch = opts.fetchImpl ?? fetch;
  try {
    const res = await doFetch(url, {
      signal: AbortSignal.timeout(opts.timeoutMs ?? PROBE_TIMEOUT_MS),
      headers: { accept: "application/json, application/xml;q=0.8, */*;q=0.5" },
    });
    if (!res.ok) return fromMeta;
    const body = (await res.text()).slice(0, PROBE_BODY_CAP);
    const fromBody = classifyFromBody(res.headers.get("content-type") ?? "", body);
    if (!fromBody) return fromMeta;

    const rank: Record<Confidence, number> = { low: 0, medium: 1, high: 2 };
    if (fromMeta && rank[fromMeta.confidence] >= rank[fromBody.confidence]) {
      return fromMeta;
    }
    return {
      framework: fromBody.framework,
      confidence: fromBody.confidence,
      tabular: frameworkIsTabular(fromBody.framework),
      reason: reasonFor(fromBody.framework, "live probe of the endpoint body"),
      endpoint: url,
      hints: fromMeta?.hints ?? {},
    };
  } catch {
    // Egress blocked / timeout / DNS — fall back to the metadata verdict.
    return fromMeta;
  }
}
