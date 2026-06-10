/**
 * OpenTelemetry SDK bootstrap.
 *
 * Imported by:
 *   - `instrumentation.ts` (Next.js auto-loads this on server start)
 *   - `src/workers/*.ts` (line-1 import so worker processes share the same
 *     instrumentation graph)
 *
 * Behavior:
 *   - When `OTEL_ENABLED !== "true"`, `register()` is a no-op. The
 *     `@opentelemetry/api` package falls back to its noop tracer, so any
 *     `trace.getActiveSpan()` / `tracer.startActiveSpan` call sites that
 *     are already wired in the codebase (Phase 1's `recordLlmUsage` reads
 *     the active span; AI SDK's `experimental_telemetry` emits spans into
 *     the global tracer provider) silently produce nothing. Zero overhead.
 *   - When enabled, registers a `NodeSDK` with:
 *       - HTTP/Undici/IORedis/Pino + co. via auto-instrumentations
 *         (fs + dns disabled to avoid span noise)
 *       - OTLP/HTTP exporters for traces / metrics / logs
 *       - Resource attributes: service.name, deployment.environment
 *
 * BullMQ:
 *   - We deliberately do not depend on a BullMQ-specific OTel
 *     instrumentation (the community one is unmaintained). Workers still
 *     get HTTP + ioredis + Pino spans via auto-instrumentations.
 *     Producer→worker trace propagation can be added later as a thin
 *     manual wrapper if dashboards demand it.
 */
import { diag, DiagConsoleLogger, DiagLogLevel } from "@opentelemetry/api";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { getNodeAutoInstrumentations } from "@opentelemetry/auto-instrumentations-node";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http";
import { OTLPLogExporter } from "@opentelemetry/exporter-logs-otlp-http";
import { PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import { BatchLogRecordProcessor } from "@opentelemetry/sdk-logs";
import {
  BatchSpanProcessor,
  ParentBasedSampler,
  type ReadableSpan,
  type SpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { resourceFromAttributes } from "@opentelemetry/resources";
import {
  ATTR_SERVICE_NAME,
  ATTR_DEPLOYMENT_ENVIRONMENT_NAME,
} from "@opentelemetry/semantic-conventions/incubating";
import { LangfuseSpanProcessor, isDefaultExportSpan } from "@langfuse/otel";
import { redactAuditParams } from "../audit/redact";
import { NoisePathSampler } from "./noise-sampler";
import { SelfIngestSpanFilterProcessor, SuppressedContextLogFilterProcessor } from "./processors";

let sdk: NodeSDK | null = null;

export function register(): void {
  if (sdk) return;
  if (process.env.OTEL_ENABLED !== "true") return;

  const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT ?? "http://localhost:4318";
  const headers = parseHeaders(process.env.OTEL_EXPORTER_OTLP_HEADERS);
  const serviceName = process.env.OTEL_SERVICE_NAME ?? "ladan";
  const environment = process.env.OTEL_DEPLOYMENT_ENVIRONMENT ?? "production";

  if (process.env.OTEL_DEBUG === "true") {
    diag.setLogger(new DiagConsoleLogger(), DiagLogLevel.DEBUG);
  }

  // Plane-2 observability (Langfuse). Isolated to this file: all instrumentation
  // elsewhere stays vendor-neutral OTel. When Langfuse keys are present, LLM traces
  // stream to Langfuse (its processor masks input/output/metadata client-side via
  // `redactAuditParams`, so PII never reaches ClickHouse). A generic OTLP endpoint
  // (e.g. Jaeger / Grafana Tempo) can run alongside it for full-fidelity ops traces
  // — see the additive span-processor wiring below. Metrics/logs always use OTLP.
  const langfuse = buildLangfuseProcessor(environment);

  // Trace export is additive across two planes that want different fidelity:
  //   - Langfuse (plane 2, LLM ops): a *filtered* view — the processor's own
  //     `shouldExportSpan` drops framework/HTTP noise so LLM traces read clean.
  //   - Generic OTLP (Jaeger / Grafana Tempo, plane 1, general ops): the *full*
  //     stream, untouched, so ops dashboards keep every framework/middleware span.
  // When Langfuse is the only configured target we skip the OTLP trace exporter
  // unless an endpoint was set explicitly, so local dev doesn't retry against the
  // default localhost:4318 with nothing listening. Metrics/logs always use OTLP.
  const exportFullTracesToOtlp = !langfuse || Boolean(process.env.OTEL_EXPORTER_OTLP_ENDPOINT);
  const spanProcessors: SpanProcessor[] = [];
  if (langfuse) spanProcessors.push(langfuse);
  if (exportFullTracesToOtlp) {
    // Scrubbed: HTTP auto-instrumentation records full request URLs, and some
    // of ours carry capabilities in query params (asset-URL `sig` HMACs are
    // durable fetch authority). Anyone with trace-backend access must not be
    // able to harvest them.
    spanProcessors.push(
      new UrlQuerySecretScrubProcessor(
        new BatchSpanProcessor(new OTLPTraceExporter({ url: `${endpoint}/v1/traces`, headers })),
      ),
    );
  }
  // Recursion guard for the built-in telemetry store (see src/lib/otel/
  // processors.ts): when the endpoint is this deployment's own /api/otlp,
  // the ingest requests' server/framework spans must never be exported —
  // each batch would mint the next. Wrapping every processor keeps the
  // guard backend-agnostic (and the spans are pure self-noise regardless
  // of where they'd land).
  const guardedSpanProcessors = spanProcessors.map((p) => new SelfIngestSpanFilterProcessor(p));

  sdk = new NodeSDK({
    resource: resourceFromAttributes({
      [ATTR_SERVICE_NAME]: serviceName,
      [ATTR_DEPLOYMENT_ENVIRONMENT_NAME]: environment,
    }),
    // Head sampling: health probes (Docker HEALTHCHECK + kamal-proxy hit
    // /api/healthz every ~15s) and static-asset requests would otherwise be
    // the bulk of the trace stream. ParentBased propagates the root decision
    // so the whole noise trace is dropped, children included.
    sampler: new ParentBasedSampler({ root: new NoisePathSampler() }),
    spanProcessors: guardedSpanProcessors,
    metricReader: new PeriodicExportingMetricReader({
      exporter: new OTLPMetricExporter({ url: `${endpoint}/v1/metrics`, headers }),
    }),
    logRecordProcessors: [
      // The suppressed-context filter is the log half of the ingest recursion
      // guard: pino lines emitted while handling an OTLP ingest request carry
      // the handler's suppressTracing flag and are dropped from export.
      new SuppressedContextLogFilterProcessor(
        new BatchLogRecordProcessor(new OTLPLogExporter({ url: `${endpoint}/v1/logs`, headers })),
      ),
    ],
    instrumentations: [
      getNodeAutoInstrumentations({
        "@opentelemetry/instrumentation-fs": { enabled: false },
        "@opentelemetry/instrumentation-dns": { enabled: false },
        "@opentelemetry/instrumentation-net": { enabled: false },
        // BullMQ workers poll Redis with blocking commands in a loop; without
        // a parent each poll becomes its own single-span trace and floods the
        // trace list. Redis spans inside real traces are unaffected.
        "@opentelemetry/instrumentation-ioredis": { requireParentSpan: true },
        // Log export is wired directly into the logger (the multistream bridge
        // in src/lib/otel/pino-otel-stream.ts) because this instrumentation's
        // loader hook never fires for ESM imports under Bun. Keep only the
        // trace-context injection into stdout lines; sending here too would
        // duplicate every record where the hook DOES fire.
        "@opentelemetry/instrumentation-pino": { disableLogSending: true },
      }),
    ],
  });

  sdk.start();

  const shutdownOnExit = (signal: string) => {
    void shutdown().finally(() => {
      process.kill(process.pid, signal);
    });
  };

  process.once("SIGTERM", () => shutdownOnExit("SIGTERM"));
  process.once("SIGINT", () => shutdownOnExit("SIGINT"));
}

export async function shutdown(): Promise<void> {
  if (!sdk) return;
  try {
    await sdk.shutdown();
  } catch {
    // ignore — already shutting down
  }
  sdk = null;
}

// Query params whose values are credentials/capabilities. `sig` is the
// asset-URL HMAC (non-expiring fetch authority); the rest are belt-and-braces
// for future surfaces.
const SECRET_QUERY_PARAMS = /([?&](?:sig|token|key|secret|bearer)=)[^&\s]*/gi;
const URL_ATTRIBUTE_KEYS = ["url.full", "url.query", "http.url", "http.target"] as const;

/**
 * Wraps the full-fidelity OTLP processor and scrubs secret-bearing query
 * params off URL span attributes before export. Mutation happens in `onEnd`
 * (after instrumentation set the attributes, before the batcher serializes).
 */
class UrlQuerySecretScrubProcessor implements SpanProcessor {
  constructor(private readonly inner: SpanProcessor) {}
  onStart(...args: Parameters<SpanProcessor["onStart"]>): void {
    this.inner.onStart(...args);
  }
  onEnd(span: ReadableSpan): void {
    // ReadableSpan types attributes as readonly; at runtime it's the live
    // attribute bag, which is exactly where the scrub has to happen.
    const attrs = span.attributes as Record<string, unknown>;
    for (const key of URL_ATTRIBUTE_KEYS) {
      const value = attrs[key];
      if (typeof value === "string" && value.includes("=")) {
        attrs[key] = value.replace(SECRET_QUERY_PARAMS, "$1<redacted>");
      }
    }
    this.inner.onEnd(span);
  }
  shutdown(): Promise<void> {
    return this.inner.shutdown();
  }
  forceFlush(): Promise<void> {
    return this.inner.forceFlush();
  }
}

/**
 * Build the Langfuse span processor when keys are configured, else null.
 *
 * Gated on the Langfuse credentials being present so non-Langfuse deployments
 * fall back to the generic OTLP trace exporter untouched. The `mask` hook runs
 * every exported input/output/metadata field through the same redactor the audit
 * log uses — client-side scrubbing, so personnummer / emails / secrets never
 * reach Langfuse/ClickHouse (no need for the EE server-side masking feature).
 */
function buildLangfuseProcessor(environment: string): LangfuseSpanProcessor | null {
  const publicKey = process.env.LANGFUSE_PUBLIC_KEY;
  const secretKey = process.env.LANGFUSE_SECRET_KEY;
  const baseUrl = process.env.LANGFUSE_BASEURL ?? process.env.LANGFUSE_BASE_URL;
  if (!publicKey || !secretKey || !baseUrl) return null;

  const redactEmails = process.env.AUDIT_REDACT_EMAILS !== "false";
  return new LangfuseSpanProcessor({
    publicKey,
    secretKey,
    baseUrl,
    environment,
    mask: ({ data }) => redactAuditParams(data, { redactEmails }),
    // Langfuse-only filtering (the generic OTLP/Grafana plane still gets these spans):
    //   1. Drop Next.js framework spans (middleware, route resolution, "start
    //      response", etc.) — pure request plumbing that buries the LLM pipeline in
    //      every trace. Identified by the `next.js` instrumentation scope.
    //   2. Otherwise keep the default LLM/GenAI scopes AND any Ladan span carrying a
    //      `langfuse.*` attribute (the MCP request/tool spans + the search span);
    //      the default filter alone would drop our manually-instrumented spans.
    shouldExportSpan: ({ otelSpan }) => {
      if (otelSpan.instrumentationScope.name === "next.js") return false;
      return (
        isDefaultExportSpan(otelSpan) ||
        Object.keys(otelSpan.attributes).some((k) => k.startsWith("langfuse."))
      );
    },
  });
}

function parseHeaders(raw: string | undefined): Record<string, string> | undefined {
  if (!raw) return undefined;
  const out: Record<string, string> = {};
  for (const pair of raw.split(",")) {
    const eq = pair.indexOf("=");
    if (eq <= 0) continue;
    const key = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    if (key) out[key] = value;
  }
  return Object.keys(out).length ? out : undefined;
}
