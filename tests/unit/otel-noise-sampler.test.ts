import { describe, expect, it } from "vitest";

import { ROOT_CONTEXT, SpanKind, type Attributes } from "@opentelemetry/api";
import { SamplingDecision } from "@opentelemetry/sdk-trace-base";

import { NoisePathSampler } from "@/lib/otel/noise-sampler";

function decisionFor(spanName: string, attributes: Attributes = {}): SamplingDecision {
  return new NoisePathSampler().shouldSample(
    ROOT_CONTEXT,
    "0af7651916cd43dd8448eb211c80319c",
    spanName,
    SpanKind.SERVER,
    attributes,
    [],
  ).decision;
}

describe("NoisePathSampler", () => {
  it.each(["url.path", "http.target", "http.route"])("drops health probes via %s", (key) => {
    expect(decisionFor("GET", { [key]: "/api/healthz" })).toBe(SamplingDecision.NOT_RECORD);
  });

  it("drops static-asset and readiness requests", () => {
    expect(decisionFor("GET", { "url.path": "/api/readyz" })).toBe(SamplingDecision.NOT_RECORD);
    expect(decisionFor("GET", { "http.target": "/_next/static/chunks/app.js" })).toBe(
      SamplingDecision.NOT_RECORD,
    );
    expect(decisionFor("GET", { "url.path": "/favicon.ico" })).toBe(SamplingDecision.NOT_RECORD);
  });

  it("drops Next.js-named roots that carry the path in the span name only", () => {
    expect(decisionFor("GET /api/healthz")).toBe(SamplingDecision.NOT_RECORD);
  });

  it("keeps real requests", () => {
    expect(decisionFor("GET", { "url.path": "/api/collections" })).toBe(
      SamplingDecision.RECORD_AND_SAMPLED,
    );
    expect(decisionFor("GET /sv/collections")).toBe(SamplingDecision.RECORD_AND_SAMPLED);
    expect(decisionFor("knowledge.retrieval")).toBe(SamplingDecision.RECORD_AND_SAMPLED);
    // health path as a query value must not match
    expect(decisionFor("GET", { "http.target": "/api/search?next=/api/healthz" })).toBe(
      SamplingDecision.RECORD_AND_SAMPLED,
    );
  });
});
