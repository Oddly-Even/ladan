/**
 * Adapter detection — does a built-in ingest adapter exist for the API behind a
 * DCAT distribution's metadata?
 *
 * This sits on top of `./api-framework.ts`, which answers the harder question
 * ("what framework is this API?") from metadata plus an optional live probe.
 * Here we map a detected framework to the dataset-provider layer
 * (`./providers/`): some frameworks already have an adapter that pulls real data
 * into a queryable dataset (Kolada today), some are a clear next adapter (PxWeb
 * — the dominant Swedish statistics API), some need a per-source mapping
 * (generic JSON REST / OpenAPI), and the geospatial majority (WMS/WFS/ArcGIS/
 * Atom) are out of scope for tabular datasets.
 *
 * The split from `api-framework` matters: framework detection is general and
 * reusable (a UI badge, a probe tool, future adapters); this file encodes the
 * product decision of what Ladan can actually ingest, and is the single place
 * that grows as adapters land.
 */
import {
  classifyFromMetadata,
  frameworkIsTabular,
  probeFramework,
  type ApiFramework,
  type FrameworkMatch,
  type FrameworkSignals,
  type ProbeOptions,
} from "./api-framework";

/** Re-exported so callers can pass DCAT facts without importing both modules. */
export type { FrameworkSignals } from "./api-framework";

/** How an operator can act on a detected framework. */
export type AdapterAvailability =
  | "available" // a built-in adapter pulls this today
  | "planned" // a known adapter shape, not yet implemented
  | "needs_mapping" // ingestable, but needs a per-source field mapping
  | "unsupported"; // detected, but not a tabular-dataset source (geo, etc.)

/** Maps each framework to its current ingest story. */
const ADAPTER_BY_FRAMEWORK: Record<
  ApiFramework,
  { adapterId: string | null; availability: AdapterAvailability }
> = {
  kolada: { adapterId: "kolada", availability: "available" },
  pxweb: { adapterId: "pxweb", availability: "available" },
  openapi: { adapterId: null, availability: "needs_mapping" },
  rest_json: { adapterId: null, availability: "needs_mapping" },
  ogc_wms: { adapterId: null, availability: "unsupported" },
  ogc_wfs: { adapterId: null, availability: "unsupported" },
  ogc_api: { adapterId: null, availability: "unsupported" },
  arcgis: { adapterId: null, availability: "unsupported" },
  atom: { adapterId: null, availability: "unsupported" },
  soap: { adapterId: null, availability: "unsupported" },
};

export type AdapterMatch = {
  framework: ApiFramework;
  /** Built-in provider id when one exists (`kolada`), else null. */
  adapterId: string | null;
  availability: AdapterAvailability;
  confidence: FrameworkMatch["confidence"];
  /** True when this framework can become a queryable tabular dataset. */
  tabular: boolean;
  reason: string;
  endpoint?: string;
  hints: Record<string, string>;
};

function toAdapterMatch(fw: FrameworkMatch): AdapterMatch {
  const map = ADAPTER_BY_FRAMEWORK[fw.framework];
  return {
    framework: fw.framework,
    adapterId: map.adapterId,
    availability: map.availability,
    confidence: fw.confidence,
    tabular: frameworkIsTabular(fw.framework),
    reason: fw.reason,
    endpoint: fw.endpoint,
    hints: fw.hints,
  };
}

/**
 * Detect an adapter from DCAT metadata only (no network). Returns null when no
 * API framework is recognised — the distribution is likely a plain file the
 * existing file ingest already handles.
 */
export function detectAdapter(signals: FrameworkSignals): AdapterMatch | null {
  const fw = classifyFromMetadata(signals);
  return fw ? toAdapterMatch(fw) : null;
}

/**
 * Detect an adapter, sharpening the framework guess with a best-effort live
 * probe of the endpoint. Falls back to the metadata verdict when the host is
 * unreachable (egress policy, timeout). Use this when a fetch is acceptable
 * (operator configuration time), not on the serving path.
 */
export async function detectAdapterProbed(
  signals: FrameworkSignals,
  opts: ProbeOptions = {},
): Promise<AdapterMatch | null> {
  const fw = await probeFramework(signals, opts);
  return fw ? toAdapterMatch(fw) : null;
}
