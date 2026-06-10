/**
 * Head sampling that drops whole traces for known-noise endpoints.
 *
 * Health probes dominate an unsampled trace stream: the Docker HEALTHCHECK and
 * kamal-proxy each poll `/api/healthz` every ~15s, so the /observability trace
 * list fills with thousands of identical `GET` traces a day that carry zero
 * signal. Static-asset requests (`/_next/*`, favicon) add more of the same.
 *
 * The drop happens at the sampler so the *entire* trace disappears: the root
 * HTTP server span gets `NOT_RECORD`, and `ParentBasedSampler` (wired in
 * bootstrap.ts) propagates the unsampled flag to every child — no orphan
 * framework spans leak through, on any export plane (OTLP and Langfuse).
 *
 * Only root spans reach this sampler, so a real trace that *calls* one of
 * these paths internally is unaffected.
 */
import type { Attributes, Context, Link, SpanKind } from "@opentelemetry/api";
import { SamplingDecision, type Sampler, type SamplingResult } from "@opentelemetry/sdk-trace-base";

/** Path prefixes whose request traces are never recorded. */
export const NOISE_PATH_PREFIXES = [
  "/api/healthz",
  "/api/readyz",
  "/_next/static",
  "/_next/image",
  "/favicon",
] as const;

// Stable (`url.path`) and legacy (`http.target`) semconv both occur depending
// on instrumentation version; `http.route` covers framework-named roots.
const PATH_ATTRIBUTE_KEYS = ["url.path", "http.target", "http.route"] as const;

function isNoisePath(path: string): boolean {
  return NOISE_PATH_PREFIXES.some((prefix) => path.startsWith(prefix));
}

export class NoisePathSampler implements Sampler {
  shouldSample(
    _context: Context,
    _traceId: string,
    spanName: string,
    _spanKind: SpanKind,
    attributes: Attributes,
    _links: Link[],
  ): SamplingResult {
    for (const key of PATH_ATTRIBUTE_KEYS) {
      const value = attributes[key];
      if (typeof value === "string" && isNoisePath(value)) {
        return { decision: SamplingDecision.NOT_RECORD };
      }
    }
    // Next.js names its root spans "GET /api/healthz" with no path attribute
    // at creation time, so the name is the fallback match.
    const spaceIdx = spanName.indexOf(" ");
    if (spaceIdx > 0 && isNoisePath(spanName.slice(spaceIdx + 1))) {
      return { decision: SamplingDecision.NOT_RECORD };
    }
    return { decision: SamplingDecision.RECORD_AND_SAMPLED };
  }

  toString(): string {
    return "NoisePathSampler";
  }
}
